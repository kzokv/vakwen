import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { baselineServices } from "./baseline-services.mts";
import { openHistory } from "./history.mts";
import { baselineEvidence } from "./ledger.mts";

const input = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("prepare"), notes: z.string().refine(s => !!s.trim()) }),
  z.strictObject({ op: z.literal("publish"), commentId: z.string().trim().min(1) }),
  z.strictObject({ op: z.literal("recover") }),
]);

export async function runBaseline(value: unknown, services: ReturnType<typeof baselineServices>, cwd?: string) {
  const request = input.parse(value);
  const recheck = (expected: unknown) => {
    if (!isDeepStrictEqual(baselineEvidence.parse(services.readEvidence()), expected)) {
      throw Error("Production evidence changed. Prepare a new revision.");
    }
  };
  const history = openHistory("origin", cwd, async expected => {
    if (request.op !== "publish") throw Error("Missing publication approval");
    await services.verifyApproval(request.commentId, ticket, approvalText);
    recheck(expected);
  });
  let record = history.read().baseline();
  const issue = await services.ticket(!record && request.op === "prepare");
  const ticket = issue.identifier;
  if (record && (record.ticket !== ticket || !record.baseline)) throw Error("Conflicting baseline history");

  if (request.op === "prepare" && record?.status !== "confirmed") {
    const baseline = baselineEvidence.parse(services.readEvidence());
    if (await services.findRelease()) throw Error("GitHub Release exists without confirmed history");
    if (!record || !isDeepStrictEqual(record.baseline, baseline) || record.notes !== request.notes) {
      record = await history.write({
        op: "reserve", ticket, base: null, revision: (record?.revision ?? 0) + 1,
        tree: history.tree(baseline.deployedSha), baseline, notes: request.notes, impacts: [], work: [],
      });
    }
  }
  if (!record?.baseline) throw Error("Prepare the baseline first");
  const { revision, notes, baseline } = record;
  const { deployedSha: sha, deployment } = baseline;
  const approvalText = [
    `I approve Vakwen v1.0.0 for ${ticket} revision ${revision} at ${sha}.`,
    deployment, notes,
  ].join("\n\n");
  const report = { version: "v1.0.0", ticket, revision, sha, notes, deployment, evidence: baseline, approvalText };
  const update = async (status: string) => {
    const description = [
      `Vakwen v1.0.0 · revision ${revision} · ${status}`,
      `Running API, web and successful production deployment match [${sha}](https://github.com/kzokv/vakwen/commit/${sha}).`,
      deployment, "## Release notes", notes,
    ].join("\n\n");
    if (description !== issue.description) {
      await services.update(description);
      issue.description = description;
    }
  };
  if (request.op === "prepare") {
    if (record.status === "confirmed" && request.notes !== notes) throw Error("Confirmed notes cannot change");
    if (record.status === "reserved") await update("awaiting explicit maintainer approval");
    return { ...report, status: record.status };
  }

  if (record.status !== "confirmed") {
    if (request.op !== "publish") throw Error("Recovery requires an existing baseline tag");
    if (await services.findRelease()) throw Error("Unconfirmed GitHub Release");
    recheck(baseline);
    await services.verifyApproval(request.commentId, ticket, approvalText);
    const approval = "Linear comment " + request.commentId;
    await history.write({ op: "approve", ticket, revision, base: null, version: "v1.0.0", sha, approval });
    await update("approval submitted via " + approval + " · awaiting final verification");
    record = await history.write({ op: "confirm", ticket, revision, sha, deployment, outcome: "success" });
  }
  if (record.status !== "confirmed") throw Error("Missing confirmation");
  const approved = "approved by " + record.approval;
  const recovering = request.op === "recover";
  if (record.publication === "pending") {
    await update(approved + (recovering ? " · recovering publication" : " · publication pending"));
  }
  try {
    let release = await services.findRelease();
    if (!release && record.publication === "pending") release = await services.createRelease(sha, notes);
    if (!release || release.body !== notes) throw Error("Missing or conflicting GitHub Release");
    await history.write({ op: "publish", sha });
    await update(approved + " · published " + release.html_url);
    return { ...report, status: "published", url: release.html_url };
  } catch (error) {
    if (recovering) {
      // A tracker outage must not obscure the original failure.
      await update(approved + " · recovery incomplete, verify release and ticket").catch(() => {});
    }
    throw error;
  }
}

if (import.meta.main) {
  try {
    const { remote } = openHistory("origin");
    if (!/^(?:git@github\.com:|https:\/\/github\.com\/)kzokv\/vakwen(?:\.git)?$/.test(remote)) {
      throw Error("Expected the Vakwen origin");
    }
    console.log(JSON.stringify(await runBaseline(JSON.parse(readFileSync(0, "utf8")), baselineServices()), null, 2));
  } catch (error) {
    console.error(error instanceof Error && !("status" in error) ? error.message : "Baseline operation failed");
    process.exitCode = 1;
  }
}
