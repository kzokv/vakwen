import { createHash } from "node:crypto";
import type { FastifyRequest } from "fastify";
import { createClient } from "redis";
import { Env } from "@vakwen/config";
import { routeError } from "./routeError.js";

export interface QuotaStore {
  take(key: string, limit: number, windowMs: number): Promise<boolean>;
  close?(): Promise<void>;
}

export class LocalQuotaStore implements QuotaStore {
  private nextExpiry = Infinity;
  private readonly buckets = new Map<string, { count: number; until: number }>();

  constructor(private readonly capacity = 4096) {}

  async take(key: string, limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const current = this.buckets.get(key);
    if (current && current.until > now) {
      if (current.count >= limit) return false;
      current.count++;
      return true;
    }
    // All windows for a given store need not be equal. Never evict a live
    // counter just because a new caller arrives.
    if (this.buckets.size >= this.capacity) {
      if (now < this.nextExpiry) return false;
      this.nextExpiry = Infinity;
      for (const [id, bucket] of this.buckets) {
        if (bucket.until <= now) this.buckets.delete(id);
        else this.nextExpiry = Math.min(this.nextExpiry, bucket.until);
      }
      if (this.buckets.size >= this.capacity) return false;
    }
    this.nextExpiry = Math.min(this.nextExpiry, now + windowMs);
    this.buckets.set(key, { count: 1, until: now + windowMs });
    return true;
  }

  reset(key: string) {
    this.buckets.delete(key);
  }
}

// Set expiry atomically with the first increment. Rejected requests cannot
// extend the window or grow the counter beyond its configured maximum.
const takeScript = `
  local count = tonumber(redis.call('GET', KEYS[1]) or '0')
  if count >= tonumber(ARGV[1]) then return 0 end
  if redis.call('INCR', KEYS[1]) == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[2])
  end
  return 1
`;

export function redisQuotaStore(url: string): QuotaStore {
  const client = createClient({
    url, disableOfflineQueue: true, commandsQueueMaxLength: 1024,
    socket: { reconnectStrategy: false, connectTimeout: 1000 },
  });
  // Redis emits socket errors independently of rejected commands.
  client.on("error", () => {});
  let connecting: Promise<unknown> | undefined;
  let connectEventReceived = false;
  client.on("connect", () => { connectEventReceived = true; });
  let retryAt = 0;
  async function close() {
    if (client.isOpen) await client.disconnect();
  }
  function connect() {
    connectEventReceived = false;
    return client.connect().finally(() => { connecting = undefined; });
  }
  return {
    close,
    async take(key, limit, windowMs) {
      if (Date.now() < retryAt) throw new Error("Quota store unavailable");
      let timer: NodeJS.Timeout | undefined;
      try {
        const deadline = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Quota timeout")), 1000);
        });
        if (!client.isReady) {
          connecting ??= connect();
          // A request that timed out waiting for TCP must never submit a late EVAL.
          await Promise.race([connecting, deadline]);
        }
        const result = await Promise.race([
          client.eval(takeScript, {
            keys: [key], arguments: [String(limit), String(windowMs)],
          }),
          deadline,
        ]);
        if (result !== 0 && result !== 1) throw new Error("Unexpected quota response");
        return result === 1;
      } catch (error) {
        retryAt = Date.now() + 1000;
        // node-redis 4 can become ready but closed if disconnected before the
        // TCP connect event. Let its own connectTimeout handle that phase.
        if (!connecting || connectEventReceived) await close();
        throw error;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

type Effect = "read" | "write" | "credential";
const credentialRoutes = new Set([
  "/auth/google/start", "/auth/google/callback", "/auth/demo/start", "/auth/token/refresh",
  "/oauth/token", "/oauth/authorize", "/oauth/redirect", "/oauth/consent/:requestId/approve",
  "/ai/connectors/bearer", "/share-tokens", "/invites", "/admin/users/:id/impersonate", "/admin/mcp/fresh-auth",
]);

const readOnlyPosts = new Set([
  "/fx-transfers/estimate", "/portfolio/transactions/estimate", "/portfolio/dividends/calculations/preview",
]);

export function httpEffect(method: string, route: string): Effect {
  if (credentialRoutes.has(route) && (method === "POST" || route.startsWith("/auth/") || route.startsWith("/oauth/"))) {
    return "credential";
  }
  if (method === "POST" && readOnlyPosts.has(route)) return "read";
  return method === "GET" || method === "HEAD" ? "read" : "write";
}

function quotaKey(req: FastifyRequest, effect: Effect, caller?: string, route = req.routeOptions.url): string {
  // Fastify trustProxy is disabled. Only the socket peer is trusted.
  const identity = caller
    ? ["user", caller]
    : ["peer", req.ip, req.method === "HEAD" ? "GET" : req.method, route];
  const digest = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return `vakwen:quota:v1:${effect}:${digest}`;
}

export class RequestQuota {
  private readonly fallback = new LocalQuotaStore();
  private degraded = false;
  constructor(private readonly store: QuotaStore) {}

  async check(req: FastifyRequest, effect: Effect, caller?: string) {
    const key = quotaKey(req, effect, caller);
    const demo = req.routeOptions.url === "/auth/demo/start";
    const windowMs = demo ? 60_000 : Env.RATE_LIMIT_WINDOW_MS;
    const limit = demo ? 5 : effect === "write" ? Math.min(60, Env.RATE_LIMIT_MAX_MUTATIONS)
      : effect === "read" ? 120 : Env.RATE_LIMIT_MAX_MUTATIONS;
    let allowed: boolean;
    try {
      allowed = await this.store.take(key, limit, windowMs);
      if (this.degraded) req.log.info("request_quota_store_recovered");
      this.degraded = false;
    } catch {
      if (!this.degraded) req.log.warn("request_quota_store_unavailable");
      this.degraded = true;
      if (effect !== "read") throw routeError(503, "rate_limit_unavailable", "Rate limit unavailable");
      allowed = await this.fallback.take(key, limit, windowMs);
    }
    if (!allowed) throw routeError(429, "rate_limit_exceeded", "Rate limit exceeded");
  }

  resetDemoForTest(req: FastifyRequest) {
    if (this.store instanceof LocalQuotaStore) {
      this.store.reset(quotaKey(req, "credential", undefined, "/auth/demo/start"));
    }
  }
}
