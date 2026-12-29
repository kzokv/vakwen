import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { allocate, versionPattern } from "./versions.mts";

const ticket = z.string().regex(/^KZO-[1-9]\d*$/);
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const version = z.string().regex(versionPattern);
const text = z.string().refine(value => value.trim().length > 0);
const positiveInteger = z.number().int().positive();
const revision = positiveInteger;
export const deploymentAttempt = /^https:\/\/github\.com\/kzokv\/vakwen\/actions\/runs\/([1-9]\d*)\/attempts\/([1-9]\d*)$/;
export const baselineEvidence = z.strictObject({
  environment: z.literal("production"), conclusion: z.literal("success"),
  apiSha: sha, webSha: sha, deployedSha: sha,
  deployment: z.string().regex(deploymentAttempt),
}).refine(e => e.apiSha === e.webSha && e.apiSha === e.deployedSha, "Production revision mismatch");
export const promotionReview = z.strictObject({
  base: version, main: sha, candidate: sha,
  changes: z.array(z.strictObject({
    pr: positiveInteger, tickets: z.array(ticket).min(1), commits: z.array(sha).min(1),
    label: z.enum(["bug", "enhancement", "documentation"]).optional(),
    impact: text, summary: text, action: text, reason: text,
  })).min(1),
  operations: z.strictObject({
    tests: z.strictObject({ sha, conclusion: z.literal("success"), run: text }),
    configuration: text, migrations: text, recalculation: text, recovery: text,
  }),
  blockers: z.array(text).max(0), override: version.optional(),
});
const promotion = z.strictObject({
  hotfixBranch: z.string().regex(/^hotfix\/[A-Za-z0-9][A-Za-z0-9._/-]*$/).optional(),
  review: promotionReview, pull: positiveInteger, issueId: z.uuid() });
const reserve = z.strictObject({
  op: z.literal("reserve"), ticket, revision, base: version.nullable(), tree: sha, notes: text,
  promotion: promotion.optional(),
  work: z.array(ticket), impacts: z.array(text), baseline: baselineEvidence.optional(), override: version.optional(),
});
const approve = z.strictObject({ op: z.literal("approve"), ticket, revision, version, base: version.nullable(), sha, approval: text });
export const productionEvidence = z.strictObject({
  history: sha, deployedSha: sha, verifiedMigration: z.string().regex(/^[0-9]{3}_[\w.-]+\.sql$/),
  api: z.literal("healthy"), web: z.literal("healthy"),
  ci: z.strictObject({ run: z.string().regex(/^[1-9]\d*$/), attempt: positiveInteger }),
});
const confirm = z.strictObject({
  evidence: productionEvidence.optional(),
  op: z.literal("confirm"), ticket, revision, sha, outcome: z.enum(["success", "failure"]), deployment: text,
});
const publish = z.strictObject({ op: z.literal("publish"), sha });
export const command = z.discriminatedUnion("op", [
  reserve, approve, confirm, publish, z.strictObject({ op: z.literal("lookup"), sha }),
]);
type Command = z.infer<typeof command>;
const proposal = reserve.omit({ op: true }).strip();
export type Reservation = z.infer<typeof proposal> & { version: string };
type Approved = Reservation & { sha: string; approval: string };
export type Manifest = Approved & { evidence?: z.infer<typeof productionEvidence>; status: "confirmed"; deployment: string; publication: "pending" | "published" };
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
      const { record, changed } = ledger.apply(event.request);
      if (record.version !== event.version || !changed) {
        throw Error("Inconsistent release history");
      }
    }
    return ledger;
  }

  baseline() {
    return [...this.records.values()].find(record => record.version === "v1.0.0");
  }

  proposals() {
    return [...this.records.values()].filter(record => record.promotion);
  }

  activePromotion(hotfix = false) {
    return [...this.records.values()].find(record => record.promotion && !!record.promotion.hotfixBranch === hotfix && record.status !== "confirmed");
  }

  heldVersions(base: string | null, except?: string) {
    return [...this.records.values()].filter(record => record.ticket !== except &&
      record.status !== "confirmed" && record.base === base).map(record => record.version);
  }

  projection() {
    return { complete: true, confirmed: this.confirmed.map(({ version, sha, deployment, publication }) =>
      ({ version, sha, deployment, publication })) };
  }

  apply(request: Command): { record: RecordState; changed: boolean } {
    const records = [...this.records.values()];
    const base = this.confirmed.at(-1)?.version ?? null;
    const existing = "ticket" in request ? this.records.get(request.ticket)
      : records.find(record => "sha" in record && record.sha === request.sha);
    if (existing && existing.status !== "confirmed" && existing.base !== base &&
        !(request.op === "reserve" && request.base === base)) {
      throw Error("Stale proposal. Review against the latest deployment.");
    }
    if (request.op === "lookup") {
      if (!existing) throw Error("Unknown release revision");
      return { record: existing, changed: false };
    }
    if (existing && (!("revision" in request) || existing.revision === request.revision) &&
        this.entries.some(e => isDeepStrictEqual(e.request, request))) {
      return { record: existing, changed: false };
    }

    let result: RecordState;
    if (request.op === "reserve") {
      if (request.baseline && request.base !== null) throw Error("Baseline must be the first release");
      if (request.base !== base) throw Error("Stale deployment baseline");
      if (existing?.status === "confirmed" || request.revision !== (existing?.revision ?? 0) + 1) {
        throw Error("Release ticket has a different proposal or invalid revision");
      }
      if (request.work.includes(request.ticket) || (base && !request.work.length)) {
        throw Error("Provide underlying work tickets separately from the release ticket");
      }
      if (request.promotion || existing?.promotion) {
        const active = this.activePromotion(!!request.promotion?.hotfixBranch);
        const details = request.promotion;
        if (!details || (active && active !== existing) || existing?.status === "approved" ||
            (existing && (existing.promotion?.issueId !== details.issueId || existing.promotion.hotfixBranch !== details.hotfixBranch || existing.promotion.pull !== details.pull)) ||
            !isDeepStrictEqual(new Set(request.work), new Set(details.review.changes.flatMap(c => c.tickets))) ||
            details.review.base !== base || details.review.override !== request.override ||
            !isDeepStrictEqual(details.review.changes.map(c => c.impact), request.impacts)) {
          throw Error("Conflicting promotion reservation");
        }
      }
      const held = this.heldVersions(base, request.ticket);
      const version = allocate(base, request.impacts, held, request.override);
      result = { ...proposal.parse(request), status: "reserved", version };
    } else if (request.op === "approve") {
      if (!existing || existing.revision !== request.revision || request.base !== base) throw Error("Missing or stale reservation");
      if (existing.baseline && existing.baseline.deployedSha !== request.sha) throw Error("Baseline SHA mismatch");
      if (existing.status !== "reserved" || request.version !== existing.version ||
          records.some(r => "sha" in r && r.sha === request.sha)) throw Error("Conflicting approval");
      result = { ...existing, status: "approved", sha: request.sha, approval: request.approval };
    } else if (request.op === "confirm") {
      if (!existing || existing.status === "reserved" || existing.revision !== request.revision ||
          existing.sha !== request.sha) throw Error("No matching approved revision");
      if (existing.status === "confirmed" || request.outcome === "failure") {
        return { record: existing, changed: false };
      }
      if (existing.baseline && existing.baseline.deployment !== request.deployment) throw Error("Deployment mismatch");
      if (request.evidence && (!existing.promotion || request.evidence.deployedSha !== request.sha ||
          !deploymentAttempt.test(request.deployment))) throw Error("Mismatched production evidence");
      result = { ...existing, status: "confirmed", deployment: request.deployment, publication: "pending",
        ...(request.evidence && { evidence: request.evidence }) };
      this.confirmed.push(result);
    } else {
      if (existing?.status !== "confirmed") throw Error("Publication requires confirmed deployment");
      existing.publication = "published";
      result = existing;
    }
    this.records.set(result.ticket, result);
    this.entries.push({ request, version: result.version });
    return { record: result, changed: true };
  }
}
