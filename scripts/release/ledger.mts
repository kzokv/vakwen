import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { allocate, versionPattern } from "./versions.mts";

const ticket = z.string().regex(/^KZO-[1-9]\d*$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const version = z.string().regex(versionPattern);
const text = z.string().trim().min(1);
const reserve = z.strictObject({
  op: z.literal("reserve"), ticket, base: version.nullable(), tree: sha, notes: text,
  work: z.array(ticket), impacts: z.array(text), override: version.optional(),
});
const approve = z.strictObject({ op: z.literal("approve"), ticket, version, base: version.nullable(), sha, approval: text });
const confirm = z.strictObject({
  op: z.literal("confirm"), sha, outcome: z.enum(["success", "failure"]), deployment: text,
});
const publish = z.strictObject({ op: z.literal("publish"), sha });
export const command = z.discriminatedUnion("op", [
  reserve, approve, confirm, publish, z.strictObject({ op: z.literal("lookup"), sha }),
]);
type Command = z.infer<typeof command>;
type Reservation = Omit<z.infer<typeof reserve>, "op"> & { version: string };
type Approved = Reservation & { sha: string; approval: string };
type Manifest = Approved & { status: "confirmed"; deployment: string; publication: "pending" | "published" };
type RecordState = (Reservation & { status: "reserved" }) | (Approved & { status: "approved" }) | Manifest;

// The event stream stores the allocated version as well as the request, so a
// policy change cannot silently renumber a historical reservation during replay.
const entry = z.strictObject({ request: command, version });
type Entry = z.infer<typeof entry>;

export class Ledger {
  readonly entries: Entry[] = [];
  private readonly records = new Map<string, RecordState>();
  readonly confirmed: Manifest[] = [];

  static read(json: string) {
    const ledger = new Ledger();
    for (const event of z.array(entry).parse(JSON.parse(json))) {
      const before = ledger.entries.length;
      const record = ledger.apply(event.request);
      if (record.version !== event.version || ledger.entries.length === before) {
        throw Error("Inconsistent release history");
      }
    }
    return ledger;
  }

  projection() {
    return { complete: true, confirmed: this.confirmed.map(({ version, sha, deployment, publication }) =>
      ({ version, sha, deployment, publication })) };
  }

  apply(request: Command): RecordState {
    const records = [...this.records.values()];
    const base = this.confirmed.at(-1)?.version ?? null;
    const existing = "ticket" in request ? this.records.get(request.ticket)
      : records.find(record => "sha" in record && record.sha === request.sha);
    if (request.op === "lookup") {
      if (!existing) throw Error("Unknown release revision");
      return existing;
    }
    if (existing && this.entries.some(e => e.version === existing.version &&
        isDeepStrictEqual(e.request, request) &&
        (!("base" in request) || request.base === existing.base))) {
      return existing;
    }

    let result: RecordState;
    if (request.op === "reserve") {
      if (request.base !== base) throw Error("Stale deployment baseline");
      if (existing && (existing.status === "confirmed" || existing.base === base)) {
        throw Error("Release ticket already has a different proposal");
      }
      if (request.work.includes(request.ticket) || (base && !request.work.length)) {
        throw Error("Provide underlying work tickets separately from the release ticket");
      }
      const held = records.filter(r => r.status !== "confirmed" && r.base === base).map(r => r.version);
      const { ticket, base: reviewedBase, tree, notes, work, impacts, override } = request;
      const proposal = { ticket, base: reviewedBase, tree, notes, work, impacts, override };
      result = { ...proposal, status: "reserved", version: allocate(base, request.impacts, held, request.override) };
    } else if (request.op === "approve") {
      if (!existing || existing.base !== base || request.base !== base) throw Error("Missing or stale reservation");
      if (existing.status !== "reserved" || request.version !== existing.version ||
          records.some(r => "sha" in r && r.sha === request.sha)) throw Error("Conflicting approval");
      result = { ...existing, status: "approved", sha: request.sha, approval: request.approval };
    } else if (request.op === "confirm") {
      if (!existing || existing.status === "reserved") throw Error("No approved revision");
      if (existing.status === "confirmed") return existing;
      if (existing.base !== base) throw Error("Stale approval");
      if (request.outcome === "failure") return existing;
      result = { ...existing, status: "confirmed", deployment: request.deployment, publication: "pending" };
      this.confirmed.push(result);
    } else {
      if (existing?.status !== "confirmed") throw Error("Publication requires confirmed deployment");
      existing.publication = "published";
      result = existing;
    }
    this.records.set(result.ticket, result);
    this.entries.push({ request, version: result.version });
    return result;
  }
}
