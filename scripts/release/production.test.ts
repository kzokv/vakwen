import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openHistory } from "./history.mts";
import { releaseNotes, renderProposal } from "./proposal.mts";
import { authorize, receipt } from "./production.mts";

vi.setConfig({ testTimeout: 60000, hookTimeout: 30000 });
let cwd: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const history = () => openHistory("origin", cwd, async () => {});
let sha: string, main: string, candidate: string, tree: string;
let pull: Record<string, unknown>, ci: Record<string, unknown>;
const deploy = vi.fn();
const run = async (trigger: string, target = sha) => {
  const result = await authorize({ trigger, sha: target, run: "123", maintainer: "owner" }, cwd);
  return deploy(result);
};
async function setup(hotfix = false) {
  git("init", "-q", "-b", "main");
  git("init", "--bare", "-q", "-b", "main", "remote.git");
  git("remote", "add", "origin", join(cwd, "remote.git"));
  git("config", "user.name", "test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("commit", "--allow-empty", "-qm", "baseline");
  main = git("rev-parse", "HEAD");
  const h = history();
  const base = "v1.0.0";
  await h.write({ op: "reserve", ticket: "KZO-1", revision: 1, base: null, tree: h.tree(main), notes: "base", work: [], impacts: [] });
  await h.write({ op: "approve", ticket: "KZO-1", revision: 1, base: null, version: base, sha: main, approval: "baseline" });
  await h.write({ op: "confirm", ticket: "KZO-1", revision: 1, sha: main, outcome: "success", deployment: "production" });
  const branch = hotfix ? "hotfix/rounding" : "dev";
  git("switch", "-qc", branch);
  writeFileSync(join(cwd, "app"), "reviewed");
  git("add", "app");
  git("commit", "-qm", "fix(api): KZO-2: rounding");
  candidate = git("rev-parse", "HEAD");
  tree = h.tree(candidate);
  const changes = [{ pr: 2, tickets: ["KZO-2"], commits: [candidate], impact: "fix",
    action: "None", summary: "Restore rounding.", reason: "Agreed rule" }];
  const review = { base, main, candidate, changes, blockers: [], operations: {
    tests: { sha: candidate, conclusion: "success", run: "https://github.com/kzokv/vakwen/actions/runs/100" },
    migrations: "None", configuration: "None", recovery: "Restore", recalculation: "None" } };
  if (hotfix) await h.write({ op: "reserve", ticket: "KZO-4", revision: 1, base, tree: h.tree(main),
    notes: "Pending", work: ["KZO-5"], impacts: ["fix"] });
  const record = await h.write({ op: "reserve", ticket: "KZO-3", revision: 1, base, tree,
    notes: releaseNotes(changes), work: ["KZO-2"], impacts: ["fix"],
    promotion: { review, pull: 7, issueId: "118a53a7-cf94-4d8b-925e-64d22ec7919b",
      ...(hotfix ? { hotfixBranch: branch } : {}) } });
  const { title, body } = renderProposal(record);
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "chore(release): KZO-3: promote", branch);
  git("push", "-q", "origin", "main", branch + ":refs/pull/7/head");
  sha = git("rev-parse", "HEAD");
  pull = { number: 7, merged: true, mergedAt: "2099-01-01T00:00:00Z", lastEditedAt: null,
    mergedBy: { login: "owner" }, autoMergeRequest: null, baseRefName: "main", headRefName: branch,
    headRefOid: candidate, headRepository: { nameWithOwner: "kzokv/vakwen" }, mergeCommit: { oid: sha }, title, body };
  ci = { id: 123, run_attempt: 1, path: ".github/workflows/ci.yml", head_branch: "main", head_sha: sha,
    event: "push", status: "completed", conclusion: "success" };
}
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "production-gate-"));
  deploy.mockReset();
  vi.stubEnv("GITHUB_TOKEN", "test");
  vi.stubGlobal("fetch", async (url: string) => {
    if (url === "https://api.github.com/graphql") return Response.json({ data: { repository: { pullRequest: pull } } });
    if (url === "https://api.github.com/repos/kzokv/vakwen/actions/runs/123") return Response.json(ci);
    throw Error("Unexpected service call");
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

it.each([false, true])("production merge (hotfix %s): persist before deploying → manual retry reuses approval", async hotfix => {
  await setup(hotfix);
  expect(sha).not.toBe(candidate);
  deploy.mockImplementation(() => {
    const record = history().read().apply({ op: "lookup", sha }).record;
    expect(record).toMatchObject({ status: "approved", tree, notes: expect.stringContaining("Restore rounding.") });
    expect(JSON.parse("approval" in record ? record.approval : "")).toMatchObject({ sha, pull: 7, actor: "owner" });
  });
  await run("workflow_run");
  const refs = git("--git-dir", "remote.git", "show-ref");
  ci.run_attempt = 2;
  await run("workflow_dispatch");
  expect(deploy).toHaveBeenCalledTimes(2);
  expect(git("--git-dir", "remote.git", "show-ref")).toBe(refs);
});

it.each(["workflow_dispatch", "workflow_run"])("%s: missing, stale or changed evidence → zero deployments", async trigger => {
  await setup();
  const original = pull;
  for (const patch of [{ mergedAt: "2000-01-01T00:00:00Z" }, { mergedBy: null }, { mergedBy: { login: "bot" } }, { merged: false },
    { autoMergeRequest: {} }, { headRefOid: main }, { mergeCommit: { oid: candidate } }, { baseRefName: "dev" },
    { title: "v9.0.0" }, { body: String(original.body).replace("Restore rounding.", "Changed") },
    { body: String(original.body).replace("v1.0.1", "v2.0.0") }, { lastEditedAt: "2100-01-01T00:00:00Z" }]) {
    pull = { ...original, ...patch };
    await expect(run(trigger)).rejects.toThrow();
  }
  pull = original;
  const valid = ci;
  for (const patch of [{ head_sha: candidate }, { id: 321 }, { event: "pull_request" },
    { path: "other" }, { conclusion: "failure" }, { status: "queued" }, { conclusion: null }]) {
    ci = { ...valid, ...patch };
    await expect(run(trigger)).rejects.toThrow();
  }
  ci = valid;
  await expect(run(trigger, candidate)).rejects.toThrow();
  git("commit", "--allow-empty", "-qm", "unrelated");
  git("push", "-q", "origin", "main");
  await expect(run(trigger)).rejects.toThrow();
  sha = git("rev-parse", "HEAD");
  pull.mergeCommit = { oid: sha };
  ci.head_sha = sha;
  await expect(run(trigger)).rejects.toThrow();
  expect(deploy).not.toHaveBeenCalled();
  expect(history().read().activePromotion()?.status).toBe("reserved");
});

it("stale reservation: supersede notes after review → no deployment", async () => {
  await setup();
  const prior = history().read().activePromotion()!;
  const { ticket, base, impacts, work, promotion } = prior;
  const changes = promotion!.review.changes.map(c => ({ ...c, summary: "Unreviewed change" }));
  await history().write({ op: "reserve", ticket, base, revision: 2, tree, work, impacts,
    notes: releaseNotes(changes), promotion: { ...promotion, review: { ...promotion!.review, changes } } });
  await expect(run("workflow_dispatch")).rejects.toThrow();
  expect(deploy).not.toHaveBeenCalled();
});

it("merge resolution: different actual tree → no deployment", async () => {
  await setup();
  writeFileSync(join(cwd, "app"), "unexpected");
  git("commit", "--amend", "-qam", "unexpected resolution");
  git("push", "-q", "--force", "origin", "main");
  sha = git("rev-parse", "HEAD");
  ci.head_sha = sha;
  pull.mergeCommit = { oid: sha };
  await expect(run("workflow_run")).rejects.toThrow();
  expect(deploy).not.toHaveBeenCalled();
});

it("host guard: missing approval or moved history → refuse before Docker", async () => {
  await setup();
  const source = readFileSync("infra/scripts/deploy.sh", "utf8");
  const guard = source.slice(source.indexOf("verify_production_approval()"), source.indexOf('parse_args "$@"'));
  function host() {
    return execFileSync("bash", ["-c", `set -euo pipefail
      error_and_help() { exit 1; }
      BRANCH_NAME=main SELECT_BRANCH=false FORCE=false
      ${guard}
      verify_production_approval`], { cwd, stdio: "pipe",
      env: { ...process.env, DEPLOY_SHA: sha, RELEASE_HISTORY: git("--git-dir", "remote.git", "rev-parse", "release-history") } });
  }
  expect(host).toThrow();
  await run("workflow_run");
  expect(host).not.toThrow();
  git("commit", "--allow-empty", "-qm", "new main");
  git("push", "-q", "origin", "main");
  expect(host).toThrow();
});

it("deployment receipt: verified migration and both services → record only exact unambiguous success", () => {
  const commit = "a".repeat(40);
  const line = `VAKWEN_DEPLOYMENT ${commit} 125_schema.sql api=healthy web=healthy`;
  expect(receipt("other log\n" + line, commit)).toEqual({
    deployedSha: commit, verifiedMigration: "125_schema.sql", api: "healthy", web: "healthy",
  });
  for (const invalid of ["", line + "\n" + line, line.replace(commit, "b".repeat(40)),
    line.replace("125_schema.sql", "failed"), line.replace("api=healthy", "api=failed"),
    line.replace("web=healthy", "web=failed")]) {
    expect(() => receipt(invalid, commit)).toThrow();
  }
});

it("production workflow: both triggers → same in-job authorization before remote deployment", () => {
  const wrapper = readFileSync(".github/workflows/deploy.yml", "utf8");
  const shared = readFileSync(".github/workflows/_deploy-reusable.yml", "utf8");
  const script = wrapper.split("        run: |\n")[1].split("\n  deploy:")[0];
  const trigger = (env: Record<string, string>) => {
    const output = join(cwd, "outputs");
    writeFileSync(output, "");
    execFileSync("bash", ["-c", script], { cwd, stdio: "pipe", env: { ...env, GITHUB_OUTPUT: output } });
    return readFileSync(output, "utf8");
  };
  const auto = { EVENT_NAME: "workflow_run", RUN_EVENT: "push", RUN_CONCLUSION: "success",
    RUN_HEAD_BRANCH: "main", RUN_HEAD_SHA: "a".repeat(40), SHA: "b".repeat(40) };
  const manual = { EVENT_NAME: "workflow_dispatch", REF: "refs/heads/main", REF_NAME: "main", SHA: auto.RUN_HEAD_SHA };
  expect(trigger(auto)).toContain("deploy_sha=" + auto.RUN_HEAD_SHA);
  expect(trigger(manual)).toBe(trigger(auto));
  for (const bad of [{ ...manual, REF: "refs/tags/main" }, { ...auto, RUN_EVENT: "pull_request" },
    { ...auto, RUN_CONCLUSION: "failure" }, { ...auto, RUN_HEAD_SHA: "" }]) expect(() => trigger(bad)).toThrow();
  expect(shared).toMatch(/production\.mts authorize[\s\S]+Run remote deploy[\s\S]+production\.mts record[\s\S]+deployment\.json/);
});

it("squash merge: identical reviewed tree → authorize the actual main SHA", async () => {
  await setup();
  sha = git("commit-tree", tree, "-p", main, "-m", "chore(release): KZO-3: squash");
  git("push", "-q", "--force", "origin", sha + ":refs/heads/main");
  ci.head_sha = sha;
  pull.mergeCommit = { oid: sha };
  await run("workflow_run");
  expect(deploy).toHaveBeenCalledWith(expect.objectContaining({ sha, tree }));
});

it.each(["workflow_run", "workflow_dispatch"])("%s: execute remote step with a fake SSH host → only authorized SHA reaches it", async trigger => {
  await setup();
  const workflow = readFileSync(".github/workflows/_deploy-reusable.yml", "utf8");
  const production = readFileSync(".github/workflows/deploy.yml", "utf8");
  expect(production).toContain("inputs.ci_run || format('{0}', github.event.workflow_run.id)");
  expect(workflow).toContain("PRODUCTION_CI_RUN: ${{ inputs.ci_run }}");
  expect(workflow).toContain("RELEASE_HISTORY: ${{ steps.approval.outputs.history }}");
  expect(workflow).toContain("ref: ${{ vars.RELEASE_VERIFIER_SHA }}");
  expect(workflow.indexOf("production.mts authorize")).toBeLessThan(workflow.indexOf("Install SSH materials"));
  const remote = workflow.split("      - name: Run remote deploy")[1].split("        run: |\n")[1]
    .split("\n      - name:")[0].replace(/^ {10}/gm, "");
  const path = join(cwd, "infra/scripts");
  execFileSync("mkdir", ["-p", path]);
  writeFileSync(join(path, "deploy.sh"), `set -eu
    test "$0" = "$DEPLOY_PATH/infra/scripts/deploy.sh"
    test "$7" = "$DEPLOY_SHA"
    test "$RELEASE_HISTORY" = "$EXPECTED_HISTORY"
    echo "$7" >> calls
    echo "VAKWEN_DEPLOYMENT $7 125_schema.sql api=healthy web=healthy"`);
  const invoke = (history: string) => execFileSync("bash", ["-c", `
    ssh() { bash -c "\${!#}"; }
    node() { command node "$VERIFIER" "$2"; }
    ${remote}`], {
    cwd, stdio: "pipe", env: { ...process.env, DEPLOY_USER: "test", DEPLOY_HOST: "fake", DEPLOY_PATH: cwd,
      DEPLOY_BRANCH: "main", DEPLOY_SHA: sha, DEPLOY_ENVIRONMENT: "production", DEPLOY_IMAGE_TAG: "latest",
      GITHUB_RUN_ID: "45", GITHUB_RUN_ATTEMPT: "1", RUNNER_TEMP: cwd, RELEASE_HISTORY: history,
      EXPECTED_HISTORY: git("--git-dir", "remote.git", "rev-parse", "release-history"),
      VERIFIER: join(process.cwd(), "scripts/release/production.mts") },
  });
  expect(() => invoke("")).toThrow();
  expect(() => readFileSync(join(cwd, "calls"))).toThrow();
  const approved = await authorize({ trigger, sha, run: "123", maintainer: "owner" }, cwd);
  writeFileSync(join(cwd, "approval.json"), JSON.stringify(approved));
  invoke(approved.history);
  expect(readFileSync(join(cwd, "calls"), "utf8")).toBe(sha + "\n");
  expect(JSON.parse(readFileSync(join(cwd, "deployment.json"), "utf8"))).toMatchObject({
    deployedSha: sha, verifiedMigration: "125_schema.sql", api: "healthy", web: "healthy",
    deployment: "https://github.com/kzokv/vakwen/actions/runs/45/attempts/1",
  });
});

it("confirmed hotfix: earlier reservation moves → reuse the deployed version", async () => {
  await setup(true);
  await run("workflow_run");
  const h = history();
  await h.write({ op: "confirm", ticket: "KZO-3", revision: 1, sha, outcome: "success", deployment: "production" });
  await h.write({ op: "reserve", ticket: "KZO-4", revision: 2, base: "v1.0.2", tree, notes: "Refreshed",
    work: ["KZO-5"], impacts: ["fix"] });
  const refs = git("--git-dir", "remote.git", "show-ref");
  await run("workflow_dispatch");
  expect(deploy).toHaveBeenLastCalledWith(expect.objectContaining({ sha, version: "v1.0.2" }));
  expect(git("--git-dir", "remote.git", "show-ref")).toBe(refs);
});

it("approved hotfix: earlier patch moves to a feature → retry keeps approval and rechecks CI", async () => {
  await setup(true);
  deploy.mockRejectedValueOnce(new Error("Deployment failed"));
  await expect(run("workflow_run")).rejects.toThrow("Deployment failed");
  const h = history();
  const approved = h.read().apply({ op: "lookup", sha }).record;
  expect(approved).toMatchObject({ status: "approved", version: "v1.0.2" });
  await h.write({ op: "reserve", ticket: "KZO-4", revision: 2, base: "v1.0.0", tree: h.tree(main),
    notes: "New feature", work: ["KZO-5"], impacts: ["feature"] });
  const refs = git("--git-dir", "remote.git", "show-ref");

  await run("workflow_dispatch");
  expect(deploy).toHaveBeenLastCalledWith(expect.objectContaining({ sha, version: "v1.0.2" }));
  ci.conclusion = "failure";
  await expect(run("workflow_dispatch")).rejects.toThrow(/Missing successful main CI/);
  expect(deploy).toHaveBeenCalledTimes(2);
  expect(h.read().apply({ op: "lookup", sha }).record).toEqual(approved);
  expect(git("--git-dir", "remote.git", "show-ref")).toBe(refs);
});
