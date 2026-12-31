import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openHistory } from "./history.mts";
import { prepare } from "./prepare.mts";

vi.setConfig({ testTimeout: 90000, hookTimeout: 30000 });
let cwd: string;
let remote: string;
let main: string;
let candidate: string;
let ticket: { id: string; identifier: string; description: string } | undefined;
let pr: { number: number; body: string; title: string; draft: boolean; labels: { name: string }[];
  assignees: { login: string }[]; auto_merge: object | null } | undefined;
let lost = "";
let writes: string[];
let ciSuccess: boolean;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const server = (...args: string[]) => git("--git-dir", remote, ...args);
const history = () => openHistory("origin", cwd, async () => {});
const run = (input: object) => prepare(input, cwd);
const check = () => run({ op: "check" });
const change = () => ({
  pr: 12, tickets: ["KZO-12"], commits: [candidate], impact: "correction",
  summary: "Portfolio totals use the agreed rounding rule.", action: "Refresh totals.",
  reason: "Restores KZO-12 rounding without changing methodology.",
});
const request = () => ({
  op: "prepare", candidate, main, base: "v1.0.0", changes: [change()], blockers: [],
  operations: { tests: { conclusion: "success", sha: candidate, run: "https://github.com/kzokv/vakwen/actions/runs/51" },
    configuration: "None", migrations: "No schema changes", recalculation: "Rebuild snapshots", recovery: "Restore backup" },
});
function commit(file: string, subject: string) {
  writeFileSync(join(cwd, file), subject);
  git("add", file);
  git("commit", "-qm", subject);
  return git("rev-parse", "HEAD");
}
async function confirm(ticket: string, sha: string, base: string | null) {
  const store = history();
  const record = await store.write({ op: "reserve", ticket, base, revision: 1, notes: "release",
    tree: store.tree(sha), work: ["KZO-10"], impacts: base ? ["fix"] : [] });
  await store.write({ op: "approve", ticket, base, revision: 1, version: record.version, sha, approval: "verified" });
  await store.write({ op: "confirm", ticket, revision: 1, sha, outcome: "success", deployment: "deploy/" + sha });
}

beforeEach(async () => {
  cwd = mkdtempSync(join(tmpdir(), "vakwen-prepare-"));
  remote = join(cwd, "server.git");
  git("init", "-q", "-b", "main");
  git("init", "--bare", "-q", "-b", "main", remote);
  git("config", "user.name", "Release test");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", remote);
  main = commit("app", "baseline");
  git("switch", "-qc", "dev");
  candidate = commit("app", "fix(api): KZO-12: restore rounding");
  git("push", "-q", "origin", "main", "dev");
  await confirm("KZO-1", main, null);
  pr = ticket = undefined;
  lost = "";
  writes = [];
  ciSuccess = true;
  vi.stubEnv("LINEAR_RELEASE_TEAM_ID", "team");
  vi.stubEnv("LINEAR_RELEASE_TOKEN", "fixture");
  vi.stubEnv("GITHUB_TOKEN", "fixture");
  vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
    const body = JSON.parse(String(options.body ?? "{}"));
    const response = (value: unknown) => Response.json(value);
    const written = (event: string) => {
      writes.push(event);
      if (lost === event) throw Error("lost response");
    };
    if (url === "https://api.linear.app/graphql") {
      const input = body.variables.input;
      if (body.query.includes("issueCreate(")) {
        ticket = { ...input, identifier: "KZO-800" };
        written("ticket");
        return response({ data: { issueCreate: { success: true, issue: ticket } } });
      }
      if (body.query.includes("issues(")) return response({ data: { issues: { nodes: ticket ? [ticket] : [] } } });
      if (body.query.includes("issueUpdate(")) {
        Object.assign(ticket!, input);
        written("link");
        return response({ data: { issueUpdate: { success: true } } });
      }
    }
    const path = new URL(url).pathname.replace("/repos/kzokv/vakwen", "");
    const method = options.method ?? "GET";
    const current = () => ({ ...pr, state: "open", base: { ref: "main", sha: main },
      head: { ref: "dev", sha: candidate, repo: { full_name: "kzokv/vakwen" } } });
    if (method === "GET" && path === "/user") return response({ login: "operator" });
    if (method === "GET" && path === "/actions/runs/51") return response({
      head_sha: candidate, head_branch: "dev", path: ".github/workflows/ci.yml", event: "push",
      status: "completed", conclusion: ciSuccess ? "success" : "failure",
    });
    if (path === "/pulls" && method === "GET") return response(pr ? [current()] : []);
    if (path === "/pulls" && method === "POST") {
      expect(body).toMatchObject({ base: "main", head: "dev", draft: true });
      pr = { ...body, number: 50, labels: [], assignees: [], auto_merge: null };
      written("draft");
      return response(current());
    }
    if (method === "PATCH" && ["/pulls/50", "/issues/50"].includes(path)) {
      expect(Object.keys(body).every(key => ["title", "body", "assignees", "labels"].includes(key))).toBe(true);
      Object.assign(pr!, body);
      if (body.assignees) pr!.assignees = body.assignees.map((login: string) => ({ login }));
      if (body.labels) pr!.labels = body.labels.map((name: string) => ({ name }));
      written("metadata");
      return response(current());
    }
    throw Error("Unexpected request " + method + " " + path);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  try {
    expect(server("rev-parse", "main", "dev")).toBe(main + "\n" + candidate);
    expect(server("tag").split("\n")).toEqual(main === git("rev-list", "--max-parents=0", "main") ? ["v1.0.0"] : ["v1.0.0", "v1.0.2"]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it.each(["ticket", "draft", "metadata", "link"])("lost %s response: resume → one ticket and one draft", async step => {
  lost = step;
  await expect(run(request())).rejects.toThrow(/lost response/);
  lost = "";
  const result = await run(request());
  expect(result).toMatchObject({ version: "v1.0.1", ticket: "KZO-800", revision: 1, pull: 50,
    tree: git("rev-parse", "dev^{tree}") });
  const refs = server("show-ref");
  const before = [...writes];
  expect(await run(request())).toEqual(result);
  expect(await check()).toEqual(result);
  expect(writes).toEqual(before);
  expect(server("show-ref")).toEqual(refs);
  expect(writes.filter(x => x === "ticket")).toHaveLength(1);
  expect(writes.filter(x => x === "draft")).toHaveLength(1);
  expect(pr).toMatchObject({ draft: true, assignees: [{ login: "operator" }], labels: [{ name: "bug" }] });
  for (const phrase of ["## Problem", "## Solution", "## Testing", "Evidence:", "## Risk/Rollback",
    change().summary, change().action, change().reason, "Rebuild snapshots", result.tree, result.snapshot]) {
    expect(pr!.body).toContain(phrase);
  }
  for (const link of ["/issue/KZO-12", "/pull/12", "/pull/50", "/actions/runs/51"]) {
    expect(ticket?.description).toContain(link);
  }
});

it("Linear links: mixed destination formatting → verify the pinned snapshot and preserve operator notes", async () => {
  const result = await run(request());
  const pinned = { op: "check", snapshot: result.snapshot };
  const original = ticket!.description;
  const before = [...writes];
  const refs = server("show-ref");
  const prefix = "Operator [note](<https://example.org/one>)\n\n";
  const suffix = "\n\n[After](https://example.org/two)";
  for (const pattern of [/\((https:\/\/[^)]+)\)/g, /\((https:\/\/linear\.app\/[^)]+)\)/g,
    /\((https:\/\/github\.com\/[^)]+)\)/g]) {
    ticket!.description = prefix + original.replace(pattern, "(<$1>)") + suffix;
    expect(await run(pinned)).toEqual(result);
    expect(await run(request())).toEqual(result);
  }
  expect(writes).toEqual(before);
  expect(server("show-ref")).toEqual(refs);
  const revised = await run({ ...request(), changes: [{ ...change(), summary: "Clarified rounding." }] });
  expect(revised.revision).toBe(2);
  expect(ticket!.description.startsWith(prefix)).toBe(true);
  expect(ticket!.description.endsWith(suffix)).toBe(true);
  expect(ticket!.description).not.toContain(result.snapshot);
  expect(await check()).toEqual(revised);
  await expect(run(pinned)).rejects.toThrow(/Stale/);
});

it("Linear links: modified destinations, labels or evidence → reject without writes", async () => {
  const result = await run(request());
  const before = [...writes];
  const refs = server("show-ref");
  const mixed = ticket!.description.replace(/\((https:\/\/github\.com\/[^)]+)\)/g, "(<$1>)");
  for (const [from, to] of [
    ["/pull/50>", "/pull/51>"], ["github.com", "github.com.example.org"], ["[PR #12]", "[PR #13]"],
    ["/pull/12>", "/pull/12"], ["/runs/51>", "/runs/51?redirect=1>"], ["/issue/KZO-12", "/issue/KZO-13"],
    ["revision 1", "revision 2"], [result.tree, "f".repeat(40)], [result.snapshot, result.snapshot + "0"],
  ]) {
    ticket!.description = mixed.replace(from, to);
    expect(ticket!.description).not.toBe(mixed);
    await expect(run({ op: "check", snapshot: result.snapshot })).rejects.toThrow(/ticket evidence/);
  }
  await expect(run(request())).rejects.toThrow(/ticket evidence/);
  expect(writes).toEqual(before);
  expect(server("show-ref")).toEqual(refs);
});

it("maintainer override: raise version and change notes → new snapshot on the same ticket and PR", async () => {
  const original = await run(request());
  const revised = await run({ ...request(), override: "v1.1.0", changes: [{ ...change(), summary: "Corrected rounding." }] });
  expect(revised).toMatchObject({ version: "v1.1.0", revision: 2, pull: original.pull, ticket: original.ticket });
  expect(revised.snapshot).not.toBe(original.snapshot);
  expect(pr?.body).toContain("Corrected rounding.");
  expect(await check()).toEqual(revised);
  await expect(run({ op: "check", snapshot: original.snapshot })).rejects.toThrow(/Stale/);
  await expect(run({ op: "check", snapshot: revised.snapshot })).resolves.toEqual(revised);
  pr!.body = pr!.body.replace("Corrected rounding.", "Edited notes");
  await expect(check()).rejects.toThrow();
  await expect(run(request())).rejects.toThrow(/Unexpected edits/);
});

it("reserved patch: reject conflicting override → choose next patch and preserve review boundaries", async () => {
  await history().write({ op: "reserve", ticket: "KZO-99", revision: 1, tree: history().tree(candidate),
    base: "v1.0.0", notes: "pending", work: ["KZO-10"], impacts: ["fix"] });
  await expect(run({ ...request(), override: "v1.0.1" })).rejects.toThrow(/Conflicting/);
  expect(writes).toEqual([]);
  const proposal = await run(request());
  expect(proposal.version).toBe("v1.0.2");
  pr!.draft = false;
  const prior = [...writes];
  await expect(run({ ...request(), override: "v1.1.0" })).rejects.toThrow(/draft/);
  expect(await check()).toEqual(proposal);
  pr!.auto_merge = {};
  await expect(check()).rejects.toThrow();
  expect(writes).toEqual(prior);
});

it("blocked or stale review: reject bad evidence and overrides → no external writes", async () => {
  for (const input of [{ blockers: ["unknown financial rule"] }, { changes: [] }, { base: "v1.1.0" },
    { candidate: main }, { override: "v1.0.0" }, { override: "v1.1.0", changes: [{ ...change(), impact: "methodology" }] }]) {
    await expect(run({ ...request(), ...input })).rejects.toThrow();
  }
  ciSuccess = false;
  await expect(run(request())).rejects.toThrow();
  expect(writes).toEqual([]);
});

it("hotfix: ship while draft is open → reject stale proposal and recompute after sync", async () => {
  const original = await run(request());
  git("switch", "-q", "main");
  main = commit("hotfix", "fix(api): KZO-99: urgent fix");
  git("push", "-q", "origin", "main");
  await confirm("KZO-99", main, "v1.0.0");
  await expect(check()).rejects.toThrow();
  await expect(run({ ...request(), base: "v1.0.2" })).rejects.toThrow();
  git("switch", "-q", "dev");
  const previous = candidate;
  git("merge", "--no-ff", "-qm", "fix(api): KZO-99: synchronize production fix", "main");
  candidate = git("rev-parse", "HEAD");
  git("push", "-q", "origin", "dev");
  const fresh = await run({ ...request(), base: "v1.0.2", changes: [{ ...change(), commits: [previous, candidate] }] });
  expect(fresh).toMatchObject({ ticket: original.ticket, pull: 50, revision: 2, version: "v1.0.3" });
  expect(await check()).toEqual(fresh);
});

it("ticket reconciliation: preserve operator notes → reject missing work evidence or wrong assignee", async () => {
  await run(request());
  const original = { ...pr! };
  ticket!.description += "\n\nOperator note";
  const next = { ...request(), changes: [change(), { ...change(), impact: "feature", summary: "A compatible addition." }] };
  const revised = await run(next);
  expect(pr!.labels).toEqual([{ name: "bug" }, { name: "enhancement" }]);
  expect(ticket!.description).toContain("Operator note");
  Object.assign(pr!, original);
  await expect(run(next)).rejects.toThrow(/Unexpected edits/);
  expect(await run({ ...next, resumeSnapshot: revised.snapshot })).toEqual(revised);
  pr!.assignees = [{ login: "other" }];
  await expect(check()).rejects.toThrow(/promotion PR evidence/);
  pr!.assignees = [{ login: "operator" }];
  ticket!.description = ticket!.description.replace("/issue/KZO-12", "/issue/KZO-13");
  await expect(check()).rejects.toThrow(/ticket evidence/);
  await expect(run(next)).rejects.toThrow(/ticket evidence/);
});
