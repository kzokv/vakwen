import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

// The fixture starts real Git and Node processes, including on loaded CI hosts.
vi.setConfig({ testTimeout: 30000, hookTimeout: 30000 });

let cwd: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
function commit(subject: string) {
  writeFileSync(join(cwd, "product"), subject);
  git("add", "product");
  git("commit", "-qm", subject);
  return git("rev-parse", "HEAD");
}

let base: string;
let candidate: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "release-review-"));
  git("init", "-q", "-b", "dev");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  git("tag", "v1.0.0", commit("published"));
  base = commit("confirmed but unpublished");
  git("switch", "-qc", "topic");
  commit("fix: KZO-123: correct totals (#42)");
  git("switch", "-q", "dev");
  git("merge", "--no-ff", "-qm", "Merge pull request #42", "topic");
  candidate = git("rev-parse", "HEAD");
  writeFileSync(join(cwd, "product"), "local edits");
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const history = () => ({
  complete: true,
  confirmed: [
    { version: "v1.0.0", sha: git("rev-parse", "v1.0.0"), deployment: "run/1", publication: "published" },
    { version: "v1.2.0", sha: base, deployment: "run/2", publication: "pending" },
  ],
});
const evidence = () => ({
  commits: [git("rev-parse", "topic"), candidate], pr: 42, tickets: ["KZO-123"],
  impact: "correction", reason: "Restores rounding per KZO-123", action: "None",
});
function snapshot() {
  return [git("show-ref"), git("reflog", "--all"), git("ls-files", "-s"),
    git("count-objects"), readFileSync(join(cwd, "product"), "utf8")];
}
function review(input: object) {
  for (const service of ["gh", "linear", "deploy", "curl", "ssh"]) {
    writeFileSync(join(cwd, service), "#!/bin/sh\necho attempted >> service-calls\nexit 1\n", { mode: 0o755 });
  }
  writeFileSync(join(cwd, "trace"), "");
  const before = snapshot();
  const output = execFileSync(process.execPath, [join(__dirname, "review.mts")], {
    cwd, encoding: "utf8", input: JSON.stringify({ candidate, ...input }),
    env: { PATH: cwd + ":" + process.env.PATH, GIT_TRACE: join(cwd, "trace") },
  });
  expect(existsSync(join(cwd, "service-calls"))).toBe(false);
  expect(snapshot()).toEqual(before);
  for (const line of readFileSync(join(cwd, "trace"), "utf8").trim().split("\n").filter(Boolean)) {
    expect(line).toMatch(/built-in: git (rev-parse|log|diff|merge-base|for-each-ref) /);
  }
  return JSON.parse(output);
}

const operations = () => ({
  tests: { sha: candidate, conclusion: "success", run: "https://github.com/kzokv/vakwen/actions/runs/3" },
  configuration: "None", migrations: "None", recalculation: "Refresh totals", recovery: "Rebuild from ledger",
});

it("pending publication: review merge → only unreleased work and a patch", () => {
  const report = review({ history: history(), changes: [evidence()], operations: operations() });
  expect(report).toMatchObject({ status: "ready", recommendation: "v1.2.1",
    baseline: { sha: base }, changes: [evidence()], operations: { recalculation: "Refresh totals" } });
  expect(report.commits.map((c: { sha: string }) => c.sha)).toEqual(evidence().commits);
  expect(report.files).toEqual(["product"]);
});

it.each([["maintenance", "v1.2.1"], ["optional-method", "v1.3.0"],
  ["breaking-api", "v2.0.0"], ["breaking-mcp", "v2.0.0"], ["breaking-format", "v2.0.0"],
  ["methodology", "v2.0.0"]])("mixed changes: include %s → highest bump", (impact, version) => {
  const result = review({ history: history(), changes: [{ ...evidence(), impact }, evidence()] });
  expect(result.recommendation).toBe(version);
  expect(result.status).toBe("blocked");
  expect(result.blockers.join()).toContain("tests");
});

it("empty history: no release tags → missing baseline", () => {
  git("tag", "-d", "v1.0.0");
  expect(review({ history: { complete: true, confirmed: [] } }).status).toBe("missing baseline");
});

it("incomplete history: older confirmations available → block", () => {
  expect(review({ history: { ...history(), complete: false } }).status).toBe("blocked");
});

it("same deployed tree: review → no changes", () => {
  expect(review({ history: history(), candidate: base }).status).toBe("no changes");
});

it("missing candidate: review → block", () => {
  expect(review({ history: history(), candidate: "0".repeat(40) }).status).toBe("blocked");
});

it("unclear rules: review unsupported claims → withhold recommendation", () => {
  const result = review({ history: history(), changes: [{ ...evidence(), impact: "unclear", tickets: [] }] });
  expect(result.status).toBe("blocked");
  expect(result.recommendation).toBeNull();
  expect(result.blockers.join()).toMatch(/accounting/);
  expect(result.blockers.join()).toMatch(/Linear/);
});

it("conflicting tag: pending deployment → stop without changing the tag", () => {
  git("tag", "v1.2.0", candidate);
  expect(review({ history: history() }).blockers.join()).toContain("Conflicting tag");
});

it("partial evidence: stale CI and untraced commits → surface both gaps", () => {
  const report = review({ history: history(), operations: { tests: { ...operations().tests, sha: base } } });
  expect(report.blockers.join()).toContain(candidate);
  expect(report.blockers.join()).toContain("CI");
  expect(report.recommendation).toBeNull();
});

it("divergent production: review → show tree delta and flag missing ancestry", () => {
  git("restore", "product");
  git("switch", "-qc", "production", base);
  base = commit("hotfix");
  const result = review({ history: history() });
  expect(result.files).toEqual(["product"]);
  expect(result.blockers.join()).toContain("ancestry");
  expect(result.status).toBe("blocked");
});

it.each(["failure", "cancelled", "pending", ""])("CI: %s on exact SHA → blocked", conclusion => {
  const tests = { ...operations().tests, conclusion };
  const result = review({ history: history(), changes: [evidence()], operations: { ...operations(), tests } });
  expect(result.status).toBe("blocked");
});

it("promotion merge: deployed tree matches shared ancestor → review subsequent dev changes", () => {
  git("restore", "product");
  git("switch", "-qc", "main", base + "^");
  git("merge", "--no-ff", "-qm", "promotion", base);
  base = git("rev-parse", "HEAD");
  const result = review({ history: history(), changes: [evidence()], operations: operations() });
  expect(result.status).toBe("ready");
  expect(result.recommendation).toBe("v1.2.1");
});
