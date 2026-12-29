import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { openHistory } from "./history.mts";
import { setting } from "./linear.mts";
import { releaseNotes, renderProposal } from "./proposal.mts";
import { allocate } from "./versions.mts";

const oid = z.string().regex(/^[a-f0-9]{40}$/);
export const approvalSchema = z.strictObject({
  sha: oid, pull: z.number().int().positive(), actor: z.string().min(1), mergedAt: z.iso.datetime(),
  snapshot: z.string().regex(/^[a-f0-9]{64}$/), run: z.string().regex(/^[1-9]\d*$/),
  attempt: z.number().int().positive(),
});
const input = z.strictObject({
  trigger: z.enum(["workflow_dispatch", "workflow_run"]), sha: oid,
  run: z.string().regex(/^[1-9]\d*$/), maintainer: z.string().trim().min(1),
});

async function github(path: string, body?: object) {
  const response = await fetch("https://api.github.com" + path, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + setting("GITHUB_TOKEN"), "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  if (!response.ok) throw Error("Cannot verify production evidence");
  const result = await response.json();
  if (result.errors) throw Error("Incomplete GitHub response");
  return result;
}

async function mergedPull(number: number, sha: string, actor: string, branch: string, candidate: string) {
  const result = await github("/graphql", {
    query: `query Approval($number: Int!) {
      repository(owner: "kzokv", name: "vakwen") {
        pullRequest(number: $number) {
          number title body merged mergedAt lastEditedAt mergedBy { login }
          autoMergeRequest { enabledAt } mergeCommit { oid }
          headRefName headRefOid headRepository { nameWithOwner } baseRefName
        }
      }
    }`, variables: { number },
  });
  const pr = z.object({
    number: z.literal(number), title: z.string(), body: z.string(), merged: z.literal(true),
    mergedAt: z.iso.datetime(), lastEditedAt: z.iso.datetime().nullable(), autoMergeRequest: z.null(),
    mergedBy: z.object({ login: z.literal(actor) }), mergeCommit: z.object({ oid: z.literal(sha) }),
    baseRefName: z.literal("main"), headRefName: z.literal(branch), headRefOid: z.literal(candidate),
    headRepository: z.object({ nameWithOwner: z.literal("kzokv/vakwen") }),
  }).parse(result.data?.repository?.pullRequest);
  if (pr.lastEditedAt && Date.parse(pr.lastEditedAt) > Date.parse(pr.mergedAt)) throw Error("Edited after merge");
  return pr;
}

export async function authorize(value: unknown, cwd?: string) {
  const { sha, run, maintainer } = input.parse(value);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8",
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" } }).trim();
  const history = openHistory("origin", cwd);
  const assertMain = () => {
    if (git("ls-remote", history.remote, "refs/heads/main") !== sha + "\trefs/heads/main") {
      throw Error("Stale deployment SHA");
    }
  };
  assertMain();
  const { head, ledger } = history.inspect();
  const tree = history.tree(sha);
  const [parent, second, extra] = git("show", "-s", "--format=%P", sha).split(" ");
  const matches = ledger.proposals().filter(r => r.tree === tree && r.promotion?.review.main === parent &&
    (r.status === "reserved" || r.sha === sha));
  const [record] = matches;
  if (!head || matches.length !== 1 || !record?.promotion || !record.base) throw Error("Missing or ambiguous proposal");
  const { review, pull, hotfixBranch } = record.promotion;
  const { ticket, revision, version, base } = record;
  const current = ledger.confirmed.at(-1);
  const confirmed = record.status === "confirmed";
  const baseline = confirmed ? ledger.confirmed.at(-2) : current;
  // A squash merge can leave the reviewed head unreachable from main.
  if (!second) git("fetch", "--no-tags", "--no-write-fetch-head", history.remote, "refs/pull/" + pull + "/head");
  if ((confirmed && current?.sha !== sha) || baseline?.version !== base || baseline.sha !== parent ||
      extra || (second && second !== review.candidate) ||
      git("merge-tree", "--write-tree", parent, review.candidate) !== tree ||
      record.notes !== releaseNotes(review.changes) ||
      // Approval pins the version even if another reservation moves before confirmation.
      (record.status === "reserved" &&
        allocate(base, record.impacts, ledger.heldVersions(base, ticket), record.override) !== version)) {
    throw Error("Stale proposal or unexpected merge contents");
  }
  const proposal = renderProposal(record);
  const pr = await mergedPull(pull, sha, maintainer, hotfixBranch ?? "dev", review.candidate);
  // History writes append one event per commit. A reservation created after
  // the merge cannot retroactively authorize that merge.
  const index = ledger.entries.findIndex(e => e.request.op === "reserve" &&
    e.request.ticket === ticket && e.request.revision === revision);
  const times = git("log", "--first-parent", "--reverse", "--format=%ct", head).split("\n");
  if (times.length !== ledger.entries.length || index < 0 || Number(times[index]) * 1000 > Date.parse(pr.mergedAt) ||
      pr.body !== proposal.body || pr.title !== proposal.title) throw Error("Unreviewed proposal");
  const ci = await github("/repos/kzokv/vakwen/actions/runs/" + run);
  if (String(ci.id) !== run || ci.head_sha !== sha || ci.head_branch !== "main" ||
      ci.path !== ".github/workflows/ci.yml" || ci.event !== "push" || ci.status !== "completed" ||
      ci.conclusion !== "success" || !Number.isSafeInteger(ci.run_attempt) || ci.run_attempt < 1) {
    throw Error("Missing successful main CI for exact deployment commit");
  }
  const identity = { sha, pull, actor: maintainer, mergedAt: pr.mergedAt, snapshot: proposal.result.snapshot };
  const evidence = { run, attempt: ci.run_attempt };
  let approval = JSON.stringify({ ...identity, ...evidence });
  if (record.status === "reserved") {
    await history.write({ op: "approve", ticket, revision, version, base, sha, approval });
  } else {
    // Preserve the first approval when the same commit passes another CI attempt.
    const prior = approvalSchema.parse(JSON.parse(record.approval));
    if (!isDeepStrictEqual(prior, { ...identity, run: prior.run, attempt: prior.attempt })) {
      throw Error("Conflicting approval");
    }
    approval = record.approval;
  }
  const latest = history.inspect();
  const stored = latest.ledger.apply({ op: "lookup", sha }).record;
  if (!latest.head || !("approval" in stored) || stored.approval !== approval ||
      latest.ledger.confirmed.at(-1)?.sha !== current?.sha) throw Error("Approval changed");
  assertMain();
  return { ...proposal.result, sha, history: latest.head, approval, ci: evidence };
}

export function receipt(log: string, expected: string) {
  const lines = log.split(/\r?\n/).filter(line => line.startsWith("VAKWEN_DEPLOYMENT "));
  const match = /^VAKWEN_DEPLOYMENT ([0-9a-f]{40}) ([0-9]{3}_[\w.-]+\.sql) api=healthy web=healthy$/.exec(lines[0]);
  if (lines.length !== 1 || !match || match[1] !== expected) throw Error("Missing or conflicting deployment evidence");
  return { deployedSha: expected, verifiedMigration: match[2], api: "healthy", web: "healthy" };
}

if (import.meta.main) {
  const sha = setting("DEPLOY_SHA");
  if (process.argv[2] === "authorize") {
    const result = await authorize({ sha, trigger: setting("GITHUB_EVENT_NAME"),
      run: setting("PRODUCTION_CI_RUN"), maintainer: setting("RELEASE_MAINTAINER") });
    writeFileSync("approval.json", JSON.stringify(result));
    appendFileSync(setting("GITHUB_OUTPUT"), "history=" + result.history + "\n");
  } else if (process.argv[2] === "record") {
    const evidence = receipt(readFileSync(0, "utf8"), sha);
    const approved = JSON.parse(readFileSync("approval.json", "utf8"));
    if (approved.sha !== sha) throw Error("Deployment differs from approval");
    const deployment = "https://github.com/kzokv/vakwen/actions/runs/" + setting("GITHUB_RUN_ID") +
      "/attempts/" + setting("GITHUB_RUN_ATTEMPT");
    writeFileSync("deployment.json", JSON.stringify({ ...approved, ...evidence, deployment }, null, 2));
  } else throw Error("Expected authorize or record");
}
