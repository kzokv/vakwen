import { execFileSync } from "node:child_process";
import { createDraft, findSync, operator, syncDraft } from "./promotion-github.mts";
import { openHistory } from "./history.mts";

function repository(cwd?: string) {
  const history = openHistory("origin", cwd);
  const git = (...args: string[]) => execFileSync("git", args, {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1" },
  }).trimEnd();
  const tip = (branch: string) => git("ls-remote", history.remote, "refs/heads/" + branch).split("\t")[0];
  return { history, git, tip };
}

export function startHotfix(bug: string, cwd?: string) {
  if (!/^KZO-[1-9]\d*$/.test(bug)) throw Error("Expected a KZO bug ticket");
  const { git, tip, history } = repository(cwd);
  const current = history.read().confirmed.at(-1);
  const main = tip("main");
  if (!current || current.sha !== main) throw Error("Reconcile main with the last confirmed deployment");
  const branch = "hotfix/" + bug;
  const local = git("branch", "--list", "--format=%(objectname)", branch);
  const remote = tip(branch);
  if (local && remote && local !== remote) throw Error("Reconcile local and remote hotfix branches");
  const head = local || remote || main;
  if (git("merge-base", main, head) !== main) throw Error("Existing hotfix has a stale base");
  if (!local) git("branch", "--no-track", branch, head);
  return { branch, main, base: current.version };
}

export async function synchronize(version: string, cwd?: string) {
  const { git, history, tip } = repository(cwd);
  const ledger = history.read();
  const record = ledger.confirmed.find(r => r.version === version);
  if (!record?.promotion?.hotfixBranch || !record.evidence || record.tree !== history.tree(record.sha)) {
    throw Error("Expected a confirmed production hotfix with deployment evidence");
  }
  const { sha, ticket, work, promotion, deployment } = record;
  const branch = "sync/" + version;
  const marker = `<!-- vakwen-hotfix-sync:${sha} -->`;
  const outstanding = ledger.activePromotion();
  const reviewRequired = outstanding && outstanding.base !== ledger.confirmed.at(-1)?.version
    ? outstanding.promotion?.pull : undefined;
  const title = `fix(release): ${ticket}: synchronize ${version} into dev`;
  const body = [
    marker, "## Problem",
    `Bring [production hotfix #${promotion.pull}](https://github.com/kzokv/vakwen/pull/${promotion.pull}) back to dev.`,
    [ticket, ...work].map(id => `[${id}](https://linear.app/kzokv/issue/${id})`).join(" · "),
    "## Solution", record.notes, `Preserve the deployed commit \`${sha}\` using a merge commit.`,
    "## Testing", "Evidence:", `- Command/check: [Production deployment](${deployment})`,
    `- Outcome: Passed for ${version}. Check dev CI and resolve any conflicts on this branch before merging.`,
    "## Risk/Rollback", "Revert the synchronization on dev if needed. Recompute outstanding promotions and review them again.",
  ].join("\n");
  const existing = await findSync(branch);
  if (existing && !existing.body.startsWith(marker + "\n")) throw Error("Unexpected synchronization PR");
  const dev = tip("dev");
  if (!dev) throw Error("Missing dev branch");
  if (existing?.state === "closed") {
    if (!existing.merged_at) throw Error("Reconcile the closed synchronization PR");
    if (git("merge-base", dev, sha) !== sha) throw Error("Merged sync lacks deployed ancestry on dev");
    return { status: "merged", pull: existing.number, reviewRequired };
  }
  if (!existing && git("merge-base", dev, sha) === sha) return { status: "included", reviewRequired };
  const head = tip(branch);
  if ((head && head !== sha) || (existing && (existing.head.sha !== sha || existing.base.sha !== dev || !head))) {
    throw Error("Reconcile changes to the synchronization branch or PR before continuing");
  }
  let status = "open";
  try {
    git("merge-tree", "--write-tree", dev, sha);
  } catch (error) {
    if (!(error instanceof Error && "status" in error && error.status === 1)) throw error;
    status = "conflict";
  }
  const login = await operator();
  if (!head) {
    const ref = "refs/heads/" + branch;
    // Require the destination to be absent, even for an otherwise valid fast-forward.
    git("push", "--no-follow-tags", "--force-with-lease=" + ref + ":", history.remote, sha + ":" + ref);
  }
  const pull = existing ?? await createDraft(title, body, branch, "dev");
  if (pull.head.sha !== sha || pull.base.sha !== dev || pull.title !== title || pull.body !== body) {
    throw Error("Reconcile changed synchronization evidence");
  }
  await syncDraft(pull, title, body, login, ["bug"]);
  const checked = await findSync(branch);
  if (checked?.number !== pull.number || checked.state !== "open" || checked.head.sha !== sha ||
      checked.base.sha !== dev || checked.body !== body || checked.title !== title ||
      !checked.assignees.some(a => a.login === login) || !checked.labels.some(l => l.name === "bug")) {
    throw Error("Missing or changed synchronization PR evidence");
  }
  return { status, branch, pull: pull.number, reviewRequired };
}

if (import.meta.main) {
  try {
    if (!/^(?:git@github\.com:|https:\/\/github\.com\/)kzokv\/vakwen(?:\.git)?$/.test(openHistory("origin").remote)) {
      throw Error("Expected the Vakwen origin");
    }
    const [op, target] = process.argv.slice(2);
    if (!target || (op !== "start" && op !== "sync")) throw Error("Expected start <bug ticket> or sync <version>");
    const result = op === "start" ? startHotfix(target) : await synchronize(target);
    console.log(JSON.stringify(result, null, 2));
    if ("status" in result && result.status === "conflict") process.exitCode = 1;
  } catch (error) {
    console.error(error instanceof Error && !("status" in error) ? error.message : "Cannot verify hotfix Git history or refs");
    process.exitCode = 1;
  }
}
