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
function cli(...args: string[]) {
  const [command, path] = args;
  if (command === "run" && path === "view") return ["== Deploy complete ==", "Environment: production",
    "Tag: latest", "Branch: main", "SHA: " + base].map(s => "deploy\tRun remote deploy\t" + s).join("\n");
  if (command !== "api" || args.length !== 2) throw Error("Unexpected write");
  if (path.endsWith("/runs/11/attempts/1")) return JSON.stringify({ id: 11, run_attempt: 1, head_branch: "main",
    event: "workflow_dispatch", head_sha: base, path: ".github/workflows/deploy.yml", status: "completed", conclusion: "success" });
  if (path.includes("ci.yml/runs")) return JSON.stringify({ workflow_runs: [{ id: 23, head_branch: "dev",
    head_sha: candidate, event: "push", status: "completed", conclusion: "success" }] });
  if (path.endsWith(candidate + "/pulls")) return JSON.stringify([{ number: 12, merged_at: "2026-01-01T00:00:00Z",
    base: { ref: "dev" }, title: "fix(api): KZO-12: rounding", body: "Restore totals" }]);
  throw Error("Unexpected read");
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
  vi.stubEnv("LINEAR_RELEASE_TOKEN", "fixture");
  vi.stubEnv("REVIEW_MODEL", "fixture");
  vi.stubEnv("REVIEW_API_KEY", "fixture");
  vi.stubGlobal("fetch", vi.fn(async () => { throw Error("Unexpected service"); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(cwd, { recursive: true, force: true });
});
it("weekly schedule: Monday 09:00 Taipei → Actions summary with read permissions only", () => {
  const workflow = readFileSync(".github/workflows/release-review.yml", "utf8");
  expect(workflow).toContain("0 1 * * 1");
  expect(workflow).toContain("GITHUB_STEP_SUMMARY");
  expect(workflow).toContain("persist-credentials: false");
  expect(workflow).not.toMatch(/: write|pull_request:|push:|prepare\.mts|deploy\.sh|RELEASE_HISTORY_TOKEN/);
});
it("empty history and unchanged dev: report without model or tracker calls", async () => {
  expect(await weekly(cwd, cli)).toContain("missing baseline");
  confirm();
  git("update-ref", ref + "dev", base);
  expect(await weekly(cwd, cli)).toContain("no changes");
  expect(fetch).not.toHaveBeenCalled();
  git("tag", "-f", "v1.0.0", candidate);
  await expect(weekly(cwd, cli)).rejects.toThrow(/tag/i);
});
it("pending publication: verify evidence and advise → no writes on replay", async () => {
  confirm();
  const refs = git("show-ref");
  const before = git("status", "--porcelain");
  const requests: string[] = [];
  let pr = 12;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    requests.push(url);
    const body = JSON.parse(String(init.body));
    if (url === "https://api.linear.app/graphql") {
      expect(body.query.trim()).toMatch(/^query /);
      expect(body.variables.id).toBe("KZO-12");
      return Response.json({ data: { issue: { identifier: "KZO-12", title: "Round", description: "Restore agreed rounding" } } });
    }
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(body.store).toBe(false);
    expect(body.tools).toBeUndefined();
    expect(body.input).toContain("diff --git");
    const assessment = { changes: [{ pr, tickets: ["KZO-12"], commits: [candidate], summary: "Round totals",
      impact: "correction", action: "Refresh", reason: "Restore agreed rounding" }],
      operations: { configuration: "None", migrations: "None", recalculation: "Refresh totals", recovery: "Restore" }, blockers: [] };
    return Response.json({ status: "completed", output: [{ type: "message", content: [
      { type: "output_text", text: JSON.stringify(assessment) }] }] });
  });
  const report = await weekly(cwd, cli);
  expect(report).toContain("v1.0.1");
  expect(report).toContain("pending");
  expect(report).toContain("KZO-12");
  expect(await weekly(cwd, cli)).toEqual(report);
  expect(requests).toHaveLength(4);
  pr = 99;
  await expect(weekly(cwd, cli)).rejects.toThrow(/attribution/);
  expect(git("show-ref")).toBe(refs);
  expect(git("status", "--porcelain")).toBe(before);
});

it("failed exact CI: withhold recommendation and do not request inference", async () => {
  confirm();
  const report = await weekly(cwd, (...args) => args[1].includes("ci.yml/runs")
    ? cli(...args).replace("success", "failure") : cli(...args));
  expect(report).toContain("blocked");
  expect(report).not.toContain("v1.0.1");
  expect(fetch).not.toHaveBeenCalled();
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

it("unchanged dev: earlier deployment conflicts → reject the entire history", async () => {
  confirm(true);
  const attempt = (...args: string[]) => {
    const isNew = args[1].includes("/12/") || args[2] === "12";
    const result = cli(...args.map(a => a.replace("/12/", "/11/")));
    return result.replace('"id":11', isNew ? '"id":12' : '"id":11').replace(base, candidate);
  };
  await expect(weekly(cwd, attempt)).rejects.toThrow(/deployment/i);
  expect(fetch).not.toHaveBeenCalled();
});

it("binary change: block before inference", async () => {
  writeFileSync(join(cwd, "asset"), Buffer.from([0, 1, 2]));
  git("add", "asset");
  candidate = commit("fix(api): KZO-12: binary");
  git("update-ref", ref + "dev", candidate);
  confirm();
  await expect(weekly(cwd, cli)).rejects.toThrow(/Binary/);
  expect(fetch).not.toHaveBeenCalled();
});
