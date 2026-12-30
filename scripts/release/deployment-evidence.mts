import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { deploymentSummary } from "./deployment-log.mts";
import type { gh } from "./github-release.mts";
import type { openHistory } from "./history.mts";
import { deploymentAttempt, productionEvidence } from "./ledger.mts";
import { approvalSchema, receipt } from "./production.mts";
import { releaseNotes, renderProposal } from "./proposal.mts";

type History = ReturnType<typeof openHistory>;
const repo = "kzokv/vakwen";

function download(run: string, attempt: string, cli: typeof gh) {
  const dir = mkdtempSync(join(tmpdir(), "vakwen-receipt-"));
  try {
    cli("run", "download", run, "--repo", repo, "--name", "production-deployment-" + run + "-" + attempt, "--dir", dir);
    const path = join(dir, "deployment.json");
    const file = lstatSync(path);
    if (!file.isFile() || file.size > 65536 || readdirSync(dir).length !== 1) throw Error("Ambiguous deployment artifact");
    return JSON.parse(readFileSync(path, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function successfulAttempt(deployment: string, cli: typeof gh) {
  const match = deploymentAttempt.exec(deployment);
  if (!match) throw Error("Expected a pinned production deployment attempt");
  const [, run, attempt] = match;
  const path = `repos/${repo}/actions/runs/${run}/attempts/${attempt}`;
  const info = JSON.parse(cli("api", path));
  if (String(info.id) !== run || String(info.run_attempt) !== attempt || info.path !== ".github/workflows/deploy.yml" ||
      info.status !== "completed" || info.conclusion !== "success" ||
      !(info.event === "workflow_dispatch" && info.head_branch === "main" ||
        info.event === "workflow_run" && ["dev", "main"].includes(info.head_branch))) {
    throw Error("Missing successful production workflow attempt");
  }
  const log = cli("run", "view", run, "--repo", repo, "--attempt", attempt, "--log");
  const { sha, health } = deploymentSummary(log, info, () => JSON.parse(cli("api", path + "/jobs")));
  if (info.event === "workflow_dispatch" && info.head_sha !== sha) throw Error("Dispatch SHA mismatch");
  const observed = health ? receipt(health, sha) : undefined;
  return { sha, observed, run, attempt };
}

export function verifyDeployment(history: History, deployment: string, cli: typeof gh) {
  const { sha, observed, run, attempt } = successfulAttempt(deployment, cli);
  if (!observed) throw Error("Missing deployment receipt");
  const { head, ledger } = history.inspect();
  const record = ledger.apply({ op: "lookup", sha }).record;
  if (!head || record.status === "reserved" || !record.promotion || record.tree !== history.tree(sha) ||
      record.notes !== releaseNotes(record.promotion.review.changes)) throw Error("Missing matching approved promotion");

  const proposal = renderProposal(record).result;
  const approval = approvalSchema.parse(JSON.parse(record.approval));
  if (approval.sha !== sha || approval.snapshot !== proposal.snapshot || approval.pull !== proposal.pull) {
    throw Error("Approval does not match the deployed proposal");
  }
  if (observed.verifiedMigration !== history.migration(sha)) throw Error("Deployed migration does not match Git");
  const artifact = download(run, attempt, cli);
  const evidence = productionEvidence.parse({ ...observed, history: artifact.history, ci: artifact.ci });
  const expected = { ...proposal, sha, approval: record.approval, ...evidence, deployment };
  if (!isDeepStrictEqual(artifact, expected)) throw Error("Deployment artifact differs from approved release or remote log");

  // A valid redeployment may have passed a later attempt than the initial approval.
  const { run: ciRun, attempt: ciAttempt } = evidence.ci;
  const ci = JSON.parse(cli("api", `repos/${repo}/actions/runs/${ciRun}/attempts/${ciAttempt}`));
  if (String(ci.id) !== ciRun || ci.run_attempt !== ciAttempt || ci.status !== "completed" ||
      ci.conclusion !== "success" || ci.path !== ".github/workflows/ci.yml" || ci.head_sha !== sha ||
      ci.head_branch !== "main" || ci.event !== "push") throw Error("Receipt CI attempt does not verify this commit");

  const commits = history.commits(head);
  const approvedAt = ledger.entries.findIndex(({ request }) => request.op === "approve" && request.sha === sha);
  if (approvedAt < 0 || commits.length !== ledger.entries.length || commits.indexOf(evidence.history) < approvedAt) {
    throw Error("Receipt does not reference protected approval history");
  }
  if (record.status === "confirmed" && deployment === record.deployment && !isDeepStrictEqual(record.evidence, evidence)) {
    throw Error("Deployment evidence differs from confirmed manifest");
  }
  return { record, evidence };
}
