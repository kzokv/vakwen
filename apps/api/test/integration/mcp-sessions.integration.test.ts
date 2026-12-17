import { get } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { JsonSessionTransport } from "../../src/mcp/sessions.js";

vi.mock("@vakwen/config", async importOriginal => {
  const actual = await importOriginal<typeof import("@vakwen/config")>();
  return { ...actual, Env: { ...actual.Env, MCP_SESSION_MAX: 2, MCP_SESSION_IDLE_MINUTES: 1 } };
});

describe("MCP session lifecycle", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  const call = (method: string, session?: string) => app.inject({
    url: "/mcp", method: "POST",
    headers: { accept: "application/json, text/event-stream", ...(session ? { "mcp-session-id": session } : {}) },
    payload: { jsonrpc: "2.0", id: 1, method, params: method === "initialize"
      ? { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "1" } } : {} },
  });
  async function initialize() {
    const response = await call("initialize");
    expect(response.statusCode).toBe(200);
    return String(response.headers["mcp-session-id"]);
  }
  beforeEach(async () => {
    app = await buildApp({ persistenceBackend: "memory", registerWorkers: false });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    await app.close();
  });

  it("SDK JSON responses: initialize and discover → release both response promises", async () => {
    const send = vi.spyOn(JsonSessionTransport.prototype, "send");
    const id = await initialize();
    const response = await call("tools/list", id);
    expect(response.json().result.tools.length).toBeGreaterThan(0);
    const transport = send.mock.instances[0] as unknown as {
      _webStandardTransport: { _streamMapping: Map<string, unknown> };
    };
    expect(transport._webStandardTransport._streamMapping.size).toBe(0);
  });

  it("capacity: refresh one session → evict the other → require initialization after expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = await initialize();
    vi.advanceTimersByTime(100);
    const second = await initialize();
    vi.advanceTimersByTime(100);
    expect((await call("tools/list", first)).statusCode).toBe(200);
    await initialize();
    expect((await call("tools/list", second)).statusCode).toBe(404);
    expect((await call("tools/list", first)).statusCode).toBe(200);
    vi.advanceTimersByTime(60_001);
    expect((await call("tools/list", first)).statusCode).toBe(404);
    await initialize();
  });

  it("SSE: protect an open stream across expiry → disconnect → resume → delete", async () => {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    vi.useFakeTimers({ toFake: ["Date"] });
    const id = await initialize();
    const spy = vi.spyOn(JsonSessionTransport.prototype, "handleRequest");
    const authorization = "Bearer vakwen-dev." + Buffer.from(JSON.stringify({ userId: "user-1" })).toString("base64url");
    const stream = get(base + "/mcp", { headers: { authorization, accept: "text/event-stream", "mcp-session-id": id } });
    stream.on("error", () => { /* Aborting before the first SSE event resets the socket. */ });
    try {
      await vi.waitFor(() => expect(spy).toHaveBeenCalledOnce());
      const response = spy.mock.calls[0]![1];
      expect(response.writableFinished).toBe(false);
      vi.advanceTimersByTime(60_001);
      await initialize();
      await initialize();
      expect((await call("tools/list", id)).statusCode).toBe(200);
      stream.destroy();
      await vi.waitFor(() => expect(response.destroyed).toBe(true));
      expect((await call("tools/list", id)).statusCode).toBe(200);
      const deleted = await app.inject({ method: "DELETE", url: "/mcp", headers: { authorization, "mcp-session-id": id } });
      expect(deleted.statusCode).toBe(200);
      expect((await call("tools/list", id)).statusCode).toBe(404);
    } finally {
      stream.destroy();
    }
  });

  it("active calls: reserve capacity across expiry → reject new initialization → reuse after completion", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const ids = [await initialize(), await initialize()];
    const original = JsonSessionTransport.prototype.handleRequest;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const spy = vi.spyOn(JsonSessionTransport.prototype, "handleRequest").mockImplementation(async function (
      this: JsonSessionTransport, ...args: Parameters<typeof original>
    ) {
      await gate;
      await original.apply(this, args);
    });
    const calls = ids.map(id => Promise.resolve(call("tools/list", id)));
    try {
      await vi.waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
      vi.advanceTimersByTime(60_001);
      expect((await call("initialize")).statusCode).toBe(429);
    } finally {
      release();
    }
    for (const response of await Promise.all(calls)) expect(response.statusCode).toBe(200);
    expect((await call("tools/list", ids[0])).statusCode).toBe(200);
  });
});
