import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildApp, type AppInstance } from "../../src/app.js";
import { signSessionCookie } from "../../src/auth/googleOAuth.js";
import { LocalQuotaStore, redisQuotaStore, type QuotaStore } from "../../src/lib/requestQuota.js";

const oauthConfig = {
  clientId: "client", clientSecret: "secret", redirectUri: "http://localhost:4000/auth/google/callback",
  sessionSecret: "test-session-secret-that-is-long-enough-32chars!!",
};

describe("request quotas", () => {
  let app: AppInstance;
  afterEach(async () => {
    vi.useRealTimers();
    await app?.close();
  });

  async function setup(quotaStore: QuotaStore) {
    app = await buildApp({ persistenceBackend: "memory", quotaStore, oauthConfig });
    await app.persistence.ensureDevBypassUser();
  }

  it("local capacity: new identities → preserve live limits and reuse expired space", async () => {
    vi.useFakeTimers();
    const store = new LocalQuotaStore(2);
    expect(await store.take("a", 1, 100)).toBe(true);
    expect(await store.take("b", 1, 50)).toBe(true);
    expect(await store.take("c", 1, 50)).toBe(false);
    vi.advanceTimersByTime(50);
    expect(await store.take("c", 1, 50)).toBe(true);
    expect(await store.take("a", 1, 100)).toBe(false);
    vi.advanceTimersByTime(50);
    expect(await store.take("a", 1, 100)).toBe(true);
  });

  it("anonymous quotas: varying headers and token paths → one peer/template bucket", async () => {
    const take = vi.fn<QuotaStore["take"]>().mockResolvedValue(true);
    await setup({ take });
    for (const id of ["a", "b"]) {
      await app.inject({ method: "GET", url: `/share/${id}?q=${id}`,
        headers: { "x-user-id": id, "x-forwarded-for": id, "cf-connecting-ip": id } });
    }
    expect(take).toHaveBeenCalledTimes(2);
    expect(take.mock.calls[0][0]).toEqual(take.mock.calls[1][0]);
    await app.inject({ method: "GET", url: "/share/a", remoteAddress: "192.0.2.3" });
    expect(take.mock.calls[2][0]).not.toEqual(take.mock.calls[0][0]);
  });

  it("shared portfolio: two signed-in collaborators → independent quotas across sessions and addresses", async () => {
    const store = new LocalQuotaStore();
    await setup({ take: (key, _limit, ms) => store.take(key, 1, ms) });
    for (const subject of ["first", "second"]) {
      const { userId } = await app.persistence.resolveOrCreateUser("google", subject, {
        email: subject + "@example.com", name: subject,
      });
      await app.persistence.createShareGrant({
        ownerUserId: "user-1", granteeUserId: userId,
        auditInput: { actorUserId: "user-1", ipAddress: "127.0.0.1" },
      });
      const user = await app.persistence.getAuthUserById(userId);
      const cookie = "g_auth_session=" + signSessionCookie(userId, oauthConfig.sessionSecret, user!.sessionVersion);
      const first = await app.inject({ method: "GET", url: "/settings", headers: {
        cookie, "x-context-user-id": "user-1", "x-user-id": "ignored",
      } });
      expect(first.statusCode).toBe(200);
      const second = await app.inject({ method: "GET", url: "/profile", remoteAddress: "192.0.2.4",
        headers: { cookie, "x-user-id": "changed" } });
      expect(second.statusCode).toBe(429);
    }
  });

  it("Redis outage: credential and portfolio effects → 503 before any handler, reads → bounded fallback", async () => {
    const take = vi.fn<QuotaStore["take"]>().mockRejectedValue(new Error("offline"));
    await setup({ take });
    for (const url of ["/oauth/token", "/auth/token/refresh", "/ai/connectors/bearer", "/portfolio/transactions"]) {
      const res = await app.inject({ method: "POST", url, payload: {} });
      expect(res.statusCode, url).toBe(503);
      expect(res.json().error).toBe("rate_limit_unavailable");
    }
    expect((await app.inject("/auth/google/callback")).statusCode).toBe(503);
    expect((await app.inject({ method: "POST", url: "/portfolio/transactions/estimate", payload: {} })).statusCode).toBe(400);
    for (let i = 1; i < 120; i++) expect((await app.inject("/profile")).statusCode).toBe(200);
    expect((await app.inject("/settings")).statusCode).toBe(429);
    take.mockResolvedValue(true);
    expect((await app.inject("/profile")).statusCode).toBe(200);
  });
});

const redisUrl = process.env.POSTGRES_TEST_REDIS_URL ?? (process.env.CI ? process.env.REDIS_URL : undefined);
it.skipIf(!redisUrl)("Redis: concurrent replicas → atomic fixed quota with expiring keys", async () => {
  const a = redisQuotaStore(redisUrl!);
  const b = redisQuotaStore(redisUrl!);
  const key = "vakwen:quota:test:" + randomUUID();
  try {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).take(key, 4, 1000)));
    expect(results.filter(Boolean)).toHaveLength(4);
    await delay(1100);
    expect(await b.take(key, 4, 1000)).toBe(true);
  } finally {
    await Promise.all([a.close?.(), b.close?.()]);
  }
});

it.skipIf(!redisUrl)("Redis: first caller times out → shared connection recovers without charging the expired caller", async () => {
  const store = redisQuotaStore(redisUrl!);
  const key = "vakwen:quota:test:" + randomUUID();
  try {
    // Fire the request deadline before Node delivers the TCP connect event.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const first = store.take(key, 2, 10_000);
    vi.advanceTimersByTime(500);
    const second = store.take(key, 2, 10_000);
    vi.advanceTimersByTime(500);
    await expect(first).rejects.toThrow("Quota timeout");
    await expect(second).resolves.toBe(true);
    vi.useRealTimers();

    // The one-second cooldown expires within the same quota window.
    await delay(1100);
    expect(await store.take(key, 2, 10_000)).toBe(true);
    expect(await store.take(key, 2, 10_000)).toBe(false);
  } finally {
    vi.useRealTimers();
    await store.close?.();
  }
});
