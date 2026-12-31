import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Ledger } from "./ledger.mts";
import { weekly } from "./weekly.mts";

let cwd: string, base: string, candidate: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const ref = "refs/remotes/origin/";
const deployment = "https://github.com/kzokv/vakwen/actions/runs/11/attempts/1";
function commit(subject: string) {
  writeFileSync(join(cwd, "app"), subject);
  git("add", "app");
  git("commit", "-qm", subject);
  return git("rev-parse", "HEAD");
}
function confirm(second = false) {
  const ledger = new Ledger();
  const ticket = "KZO-1", revision = 1, version = "v1.0.0", sha = base;
  ledger.apply({ op: "reserve", ticket, revision, tree: git("rev-parse", base + "^{tree}"), base: null,
    notes: "Baseline", work: [], impacts: [], baseline: { environment: "production", apiSha: sha,
      webSha: sha, deployedSha: sha, deployment, conclusion: "success" } });
  ledger.apply({ op: "approve", ticket, revision, version, base: null, sha, approval: "owner" });
  ledger.apply({ op: "confirm", ticket, revision, sha, deployment, outcome: "success" });
  if (second) {
    const next = { ticket: "KZO-2", revision };
    ledger.apply({ op: "reserve", ...next, tree: git("rev-parse", candidate + "^{tree}"), base: version,
      notes: "Repair", work: ["KZO-12"], impacts: ["fix"] });
    ledger.apply({ op: "approve", ...next, base: version, version: "v1.0.1", sha: candidate, approval: "owner" });
    ledger.apply({ op: "confirm", ...next, sha: candidate, deployment: deployment.replace("/11/", "/12/"), outcome: "success" });
    git("tag", "v1.0.1", candidate);
  }
  writeFileSync(join(cwd, "history.json"), JSON.stringify(ledger.entries));
  git("add", "history.json");
  git("commit", "-qm", "journal");
  git("update-ref", ref + "release-history", "HEAD");
  git("tag", version, base);
}
// Model the remote independently of the checked-out branch and its tracking refs.
function cli(...args: string[]) {
  const [command, path] = args;
  if (command === "run" && path === "view") return ["== Deploy complete ==", "Environment: production",
    "Tag: latest", "Branch: main", "SHA: " + base].map(s => "deploy\tRun remote deploy\t" + s).join("\n");
  if (command !== "api" || !path.startsWith("repos/kzokv/vakwen/") || args.includes("--method")) {
    throw Error("Unexpected GitHub operation");
  }
  if (path.endsWith("/commits/dev") || path.endsWith("/commits/" + base) || path.endsWith("/commits/" + candidate)) {
    const sha = path.endsWith("/commits/dev") ? candidate : path.split("/").at(-1)!;
    return JSON.stringify({ sha, commit: { tree: { sha: git("rev-parse", sha + "^{tree}") } } });
  }
  if (path.endsWith("/git/matching-refs/heads/release-history")) {
    const sha = git("for-each-ref", "--format=%(objectname)", ref + "release-history");
    return JSON.stringify(sha ? [{ ref: "refs/heads/release-history", object: { sha } }] : []);
  }
  if (path.endsWith("/contents/history.json?ref=" + git("rev-parse", "HEAD"))) return git("show", "HEAD:history.json");
  if (path.endsWith("/tags?per_page=100")) {
    expect(args.slice(2)).toEqual(["--paginate", "--slurp"]);
    const names = git("tag").split("\n").filter(Boolean);
    return JSON.stringify(names.length ? names.map(name => [{ name, commit: { sha: git("rev-parse", name) } }]) : [[]]);
  }
  if (path.endsWith("/runs/11/attempts/1")) return JSON.stringify({ id: 11, run_attempt: 1, head_branch: "main",
    event: "workflow_dispatch", head_sha: base, path: ".github/workflows/deploy.yml", status: "completed", conclusion: "success" });
  if (path.includes("ci.yml/runs")) return JSON.stringify({ workflow_runs: [{ id: 23, head_branch: "dev",
    head_sha: candidate, event: "push", status: "completed", conclusion: "success" }] });
  throw Error("Unexpected read " + path);
}
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "weekly-"));
  git("init", "-qb", "dev");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "fixture");
  git("config", "commit.gpgsign", "false");
  base = commit("baseline");
  candidate = commit("fix(api): KZO-12: handle Binary files marker");
  git("update-ref", ref + "dev", candidate);
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected service"); }));
});
afterEach(() => {
  expect(fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

it("no confirmed release → report the missing baseline", () => {
  expect(weekly(cwd, cli)).toMatchObject({ status: "missing baseline" });
  git("tag", "v1.0.0", base);
  expect(() => weekly(cwd, cli)).toThrow(/tag/i);
});

it.each([false, true])("identical tree with different SHA %s → skip silently before CI or detailed review", different => {
  if (different) candidate = commit("baseline");
  else candidate = base;
  confirm();
  const read = vi.fn(cli);
  expect(weekly(cwd, read)).toBeNull();
  expect(read.mock.calls.some(([, path]) => path.includes("ci.yml"))).toBe(false);
  git("tag", "-f", "v1.0.0", "HEAD");
  expect(() => weekly(cwd, cli)).toThrow(/tag/i);
});

it("pending publication and stale local dev → hand live changes to Codex without writes", () => {
  confirm();
  git("update-ref", ref + "dev", base);
  const before = [git("show-ref"), git("status", "--porcelain")];
  const report = weekly(cwd, cli);
  expect(report).toMatchObject({ status: "review required", candidate, baseline: { sha: base, publication: "pending" },
    tests: { sha: candidate, conclusion: "success" } });
  expect(weekly(cwd, cli)).toEqual(report);
  expect([git("show-ref"), git("status", "--porcelain")]).toEqual(before);
});

it("failed exact CI → withhold recommendation", () => {
  confirm();
  const report = weekly(cwd, (...args) => args[1].includes("ci.yml/runs")
    ? cli(...args).replace("success", "failure") : cli(...args));
  expect(report).toMatchObject({ status: "blocked" });
});

it("recovery failure: alert in Actions with a safe attempt link and no external messaging", () => {
  const workflow = readFileSync(".github/workflows/publish-release.yml", "utf8");
  const alert = workflow.slice(workflow.indexOf("- name: Alert the release operator"));
  expect(alert).toContain("if: failure()");
  expect(alert).toContain("::error");
  expect(alert).toContain("GITHUB_STEP_SUMMARY");
  expect(alert).toContain("GITHUB_RUN_ATTEMPT");
  expect(alert).not.toMatch(/curl|webhook|secrets\./);
});

it("unchanged dev: earlier deployment conflicts → reject the entire history", () => {
  confirm(true);
  const attempt = (...args: string[]) => {
    if (args[0] !== "run" && !args[1].includes("/attempts/")) return cli(...args);
    const isNew = args[1].includes("/12/") || args[2] === "12";
    const result = cli(...args.map(a => a.replace("/12/", "/11/")));
    return result.replace('"id":11', isNew ? '"id":12' : '"id":11').replace(base, candidate);
  };
  expect(() => weekly(cwd, attempt)).toThrow(/deployment/i);
});

it("binary change: require manual inspection", () => {
  writeFileSync(join(cwd, "asset"), Buffer.from([0, 1, 2]));
  git("add", "asset");
  candidate = commit("fix(api): KZO-12: binary");
  git("update-ref", ref + "dev", candidate);
  confirm();
  expect(() => weekly(cwd, cli)).toThrow(/Binary/);
});
