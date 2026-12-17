import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isJSONRPCErrorResponse, isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js";

// SDK 1.32.2 drops the request correlation but leaves the settled response promise
// in _streamMapping. Keep this compatibility shim isolated and tested against the
// installed SDK. JSON batches are rejected at the route, so one reply ends a stream.
export class JsonSessionTransport extends StreamableHTTPServerTransport {
  override async send(...args: Parameters<StreamableHTTPServerTransport["send"]>) {
    const [message] = args;
    if (!isJSONRPCResultResponse(message) && !isJSONRPCErrorResponse(message)) {
      return super.send(...args);
    }
    const sdk = (this as unknown as { _webStandardTransport?: {
      _requestToStreamMapping?: Map<unknown, string>;
      _streamMapping?: Map<string, { resolveJson?: unknown; cleanup(): void }>;
    } })._webStandardTransport;
    const key = sdk?._requestToStreamMapping?.get(message.id);
    const stream = key && sdk?._streamMapping?.get(key);
    try {
      await super.send(...args);
    } finally {
      if (stream && stream.resolveJson && sdk?._streamMapping?.get(key) === stream) stream.cleanup();
    }
  }
}

interface Session {
  transport: JsonSessionTransport;
  ready: boolean;
  active: number;
  idleSince: number;
}

export class McpSessions {
  private readonly entries = new Map<string, Session>();
  private readonly timer: NodeJS.Timeout;
  private closing = false;

  constructor(private readonly limit: number, private readonly ttlMs: number,
    private readonly onCloseError: () => void) {
    this.timer = setInterval(() => this.expire(), Math.min(ttlMs, 60_000));
    this.timer.unref();
  }

  get size() { return this.entries.size; }

  private remove(id: string, entry: Session) {
    this.entries.delete(id);
    void entry.transport.close().catch(this.onCloseError);
  }

  private expire() {
    const cutoff = Date.now() - this.ttlMs;
    for (const [id, entry] of this.entries) {
      if (!entry.active && entry.idleSince <= cutoff) this.remove(id, entry);
    }
  }

  // Reserve before awaiting server.connect so concurrent initializations count.
  reserve() {
    if (this.closing) return;
    this.expire();
    if (this.size >= this.limit) {
      let oldest: [string, Session] | undefined;
      for (const pair of this.entries) {
        if (!pair[1].active && (!oldest || pair[1].idleSince < oldest[1].idleSince)) oldest = pair;
      }
      if (!oldest) return;
      this.remove(...oldest);
    }
    const id = randomUUID();
    const transport = new JsonSessionTransport({
      sessionIdGenerator: () => id,
      enableJsonResponse: true,
      onsessioninitialized: () => { entry.ready = true; },
    });
    const entry: Session = { transport, ready: false, active: 0, idleSince: Date.now() };
    transport.onclose = () => { this.entries.delete(id); };
    this.entries.set(id, entry);
    return this.acquire(id, entry);
  }

  resume(id: string) {
    this.expire();
    const entry = this.entries.get(id);
    if (entry?.ready) return this.acquire(id, entry);
  }

  private acquire(id: string, entry: Session) {
    entry.active++;
    let released = false;
    return {
      transport: entry.transport,
      release: () => {
        if (released) return;
        released = true;
        if (--entry.active === 0 && this.entries.get(id) === entry) {
          entry.idleSince = Date.now();
          // Preserve completion order even when two calls finish in the same millisecond.
          this.entries.delete(id);
          this.entries.set(id, entry);
        }
        if (!entry.ready && this.entries.has(id)) this.remove(id, entry);
      },
    };
  }

  async close() {
    this.closing = true;
    clearInterval(this.timer);
    const active = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(active.map(entry => entry.transport.close()));
  }
}
