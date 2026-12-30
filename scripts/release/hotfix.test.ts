import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, it, expect, vi } from "vitest";
import { openHistory } from "./history.mts";
import { prepare } from "./prepare.mts";
import { authorize } from "./production.mts";
import { publish } from "./publication.mts";
import { startHotfix, synchronize } from "./hotfix.mts";

vi.setConfig({ testTimeout: 90000, hookTimeout: 30000 });
const repo = "https://github.com/kzokv/vakwen";
const branch = "hotfix/KZO-42";
const bug = "KZO-42";
const migration = "123_schema.sql";
let cwd: string, main: string, dev: string, candidate: string, deployed: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const server = (...args: string[]) => git("--git-dir", "remote.git", ...args);
const history = () => openHistory("origin", cwd, async () => {});
const run = (input: object) => prepare(input, cwd);
const sync = () => synchronize("v1.2.1", cwd);
const pulls: { number: number; title: string; body: string; head: string; base: string; draft: boolean;
  labels: { name: string }[]; assignees: { login: string }[]; state: string; merged_at: string | null }[] = [];
const tickets = new Map<string, { id: string; identifier: string; description: string }>();
let lost = "", ciBranch = branch;
function commit(file: string, message: string) {
  writeFileSync(join(cwd, file), message);
  git("add", file);
  git("commit", "-qm", message);
  return git("rev-parse", "HEAD");
}
function input() {
  return { op: "hotfix", bug, base: "v1.2.0", main, candidate, blockers: [],
    changes: [{ tickets: [bug], commits: [candidate], impact: "fix", reason: "Restore rounding",
      summary: "Repair incorrect totals.", action: "Refresh" }],
    operations: { tests: { conclusion: "success", sha: candidate, run: repo + "/actions/runs/51" },
      configuration: "None", migrations: "None", recalculation: "None", recovery: "Restore" } };
}

beforeEach(async () => {
  cwd = mkdtempSync(join(tmpdir(), "hotfix-"));
  git("init", "-qb", "main");
  git("init", "-q", "--bare", "-b", "main", "remote.git");
  git("remote", "add", "origin", join(cwd, "remote.git"));
  git("config", "user.name", "operator");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(cwd, "db/migrations"), { recursive: true });
  const h = history();
  let base: string | null = null;
  for (const [ticket, version] of [["KZO-1", "v1.0.0"], ["KZO-2", "v1.2.0"]]) {
    main = commit(base ? "app" : "db/migrations/" + migration, "feat(api): KZO-5: " + version);
    await h.write({ op: "reserve", base, ticket, revision: 1, override: version, tree: h.tree(main),
      notes: version, work: ["KZO-5"], impacts: base ? ["feature"] : [] });
    await h.write({ op: "approve", ticket, base, version, revision: 1, sha: main, approval: "verified" });
    await h.write({ op: "confirm", ticket, revision: 1, sha: main, outcome: "success", deployment: "deploy/" + main });
    base = version;
  }
  git("switch", "-qc", "dev");
  dev = commit("unfinished", "feat(web): KZO-9: unfinished");
  git("push", "-q", "origin", "main", "dev");
  pulls.length = 0;
  tickets.clear();
  lost = "";
  ciBranch = branch;
  vi.stubEnv("GITHUB_TOKEN", "fixture");
  vi.stubEnv("LINEAR_RELEASE_TOKEN", "fixture");
  vi.stubEnv("LINEAR_RELEASE_TEAM_ID", "team");
  vi.stubGlobal("fetch", services);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

async function services(url: string, options: RequestInit = {}) {
  const body = JSON.parse(String(options.body ?? "{}"));
  const json = (value: unknown) => Response.json(value);
  if (url === "https://api.linear.app/graphql") {
    const { id, input } = body.variables;
    if (body.query.includes("issues(")) return json({ data: { issues: { nodes: tickets.has(id) ? [tickets.get(id)] : [] } } });
    if (body.query.includes("issueCreate(")) {
      expect(tickets.has(input.id)).toBe(false);
      const issue = { ...input, identifier: "KZO-80" + tickets.size };
      tickets.set(input.id, issue);
      return json({ data: { issueCreate: { success: true, issue } } });
    }
    Object.assign(tickets.get(id)!, input);
    return json({ data: { issueUpdate: { success: true } } });
  }
  const { pathname, searchParams } = new URL(url);
  const path = pathname.replace("/repos/kzokv/vakwen", "");
  const view = (p: typeof pulls[number]) => ({ ...p, auto_merge: null,
    head: { ref: p.head, sha: server("rev-parse", p.head), repo: { full_name: "kzokv/vakwen" } },
    base: { ref: p.base, sha: server("rev-parse", p.base) } });
  if (path === "/user") return json({ login: "operator" });
  if (path === "/actions/runs/51") return json({ head_sha: candidate, head_branch: ciBranch, event: "push",
    path: ".github/workflows/ci.yml", status: "completed", conclusion: "success" });
  if (path === "/pulls" && options.method === "POST") {
    const pull = { ...body, number: 10 + pulls.length, state: "open", merged_at: null, labels: [], assignees: [] };
    pulls.push(pull);
    if (lost === pull.base) throw Error("lost response");
    return json(view(pull));
  }
  if (path === "/pulls") return json(pulls.filter(p => searchParams.get("head") === "kzokv:" + p.head &&
    searchParams.get("base") === p.base && (searchParams.get("state") === "all" || p.state === "open")).map(view));
  if (path.startsWith("/issues/") && options.method === "PATCH") {
    const pr = pulls.find(p => path === "/issues/" + p.number)!;
    Object.assign(pr, body);
    if (body.labels) pr.labels = body.labels.map((name: string) => ({ name }));
    if (body.assignees) pr.assignees = body.assignees.map((login: string) => ({ login }));
    return json(pr);
  }
  throw Error("Unexpected request " + url);
}

async function repair() {
  expect(startHotfix(bug, cwd)).toMatchObject({ branch, main, base: "v1.2.0" });
  git("switch", "-q", branch);
  candidate = commit("app", "fix(api): KZO-42: repair");
  git("push", "-q", "origin", branch);
}

it("pending v1.2.0: retry hotfix preparation → one isolated patch and dedicated ticket", async () => {
  await repair();
  expect(startHotfix(bug, cwd)).toMatchObject({ branch, main });
  expect(git("rev-parse", branch + "^")).toBe(main);
  lost = "main";
  await expect(run(input())).rejects.toThrow(/lost response/);
  lost = "";
  const report = await run(input());
  expect(report).toMatchObject({ version: "v1.2.1", ticket: "KZO-800", pull: 10, tree: history().tree(candidate) });
  expect(await run(input())).toEqual(report);
  expect(await run({ op: "check", bug, snapshot: report.snapshot })).toEqual(report);
  expect(pulls).toHaveLength(1);
  expect(pulls[0]).toMatchObject({ head: branch, base: "main", draft: true, labels: [{ name: "bug" }],
    assignees: [{ login: "operator" }] });
  expect(tickets.size).toBe(1);
  for (const id of [bug, report.ticket]) expect(pulls[0].body).toContain("/issue/" + id);
  await expect(sync()).rejects.toThrow(/confirmed/);
});

it("invalid scope: unrelated CI, wrong bug or dev merge → refuse before creating records", async () => {
  await repair();
  ciBranch = "dev";
  await expect(run(input())).rejects.toThrow(/CI/);
  ciBranch = branch;
  await expect(run({ ...input(), changes: [{ ...input().changes[0], tickets: ["KZO-9"] }] })).rejects.toThrow();
  git("merge", "--no-ff", "-qm", "fix(api): KZO-42: import dev", "dev");
  candidate = git("rev-parse", "HEAD");
  git("push", "-q", "origin", branch);
  await expect(run(input())).rejects.toThrow(/hotfix/i);
  expect(tickets.size).toBe(0);
  expect(pulls).toHaveLength(0);
});

async function ship() {
  await repair();
  const report = await run(input());
  const pr = pulls.find(p => p.number === report.pull)!;
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "chore(release): " + report.ticket + ": promote", branch);
  deployed = git("rev-parse", "HEAD");
  git("push", "-q", "origin", "main");
  const ci = { id: 52, run_attempt: 1, head_sha: deployed, head_branch: "main", event: "push",
    path: ".github/workflows/ci.yml", status: "completed", conclusion: "success" };
  let release: object | undefined;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    if (url.endsWith("/graphql") && url.includes("github.com")) return Response.json({ data: { repository: { pullRequest: {
      number: pr.number, title: pr.title, body: pr.body, merged: true, mergedAt: "2099-01-01T00:00:00Z",
      lastEditedAt: null, mergedBy: { login: "operator" }, autoMergeRequest: null, mergeCommit: { oid: deployed },
      baseRefName: "main", headRefName: branch, headRefOid: candidate, headRepository: { nameWithOwner: "kzokv/vakwen" },
    } } } });
    if (url.endsWith("/actions/runs/52")) return Response.json(ci);
    if (url.endsWith("/releases/tags/v1.2.1")) return release ? Response.json(release) : new Response("", { status: 404 });
    if (url.endsWith("/releases")) {
      expect(release).toBeUndefined();
      release = { ...JSON.parse(String(options.body)), html_url: repo + "/releases/tag/v1.2.1" };
      return Response.json(release);
    }
    return services(url, options);
  });
  const approval = await authorize({ trigger: "workflow_run", sha: deployed, run: "52", maintainer: "operator" }, cwd);
  await expect(sync()).rejects.toThrow(/confirmed/);
  const deployment = repo + "/actions/runs/53/attempts/1";
  const cli = (...args: string[]) => {
    if (args[0] === "api") return JSON.stringify(args[1].endsWith("/52/attempts/1") ? ci :
      { ...ci, id: 53, event: "workflow_dispatch", path: ".github/workflows/deploy.yml" });
    if (args[1] === "view") return ["== Deploy complete ==", "Environment: production", "Tag: latest", "Branch: main",
      "SHA: " + deployed, "VAKWEN_DEPLOYMENT " + deployed + " " + migration + " api=healthy web=healthy"]
      .map(line => "deploy\tRun remote deploy\t" + line).join("\n");
    if (args[1] !== "download") throw Error("Unexpected command");
    writeFileSync(join(args[args.indexOf("--dir") + 1], "deployment.json"), JSON.stringify({
      ...approval, deployedSha: deployed, verifiedMigration: migration, api: "healthy", web: "healthy", deployment,
    }));
    return "";
  };
  await publish(deployment, cwd, cli);
  expect(release).toMatchObject({ tag_name: "v1.2.1", target_commitish: deployed });
  expect(server("ls-tree", "--name-only", "v1.2.1")).not.toContain("unfinished");
  expect(history().read().confirmed.at(-2)).toMatchObject({ version: "v1.2.0", publication: "pending" });
  return report;
}

it("confirmed hotfix: lost sync response → reuse one dev PR, preserve the repair and require refreshed review", async () => {
  const { bug: ticket, ...scope } = input();
  expect(ticket).toBe(bug);
  const draft = { ...scope, op: "prepare", candidate: dev,
    changes: [{ ...input().changes[0], impact: "feature", tickets: ["KZO-9"], commits: [dev], pr: 9 }],
    operations: { ...input().operations, tests: { ...input().operations.tests, sha: dev } } };
  candidate = dev;
  ciBranch = "dev";
  const prior = await run(draft);
  ciBranch = branch;
  const fix = await ship();
  expect(fix.ticket).not.toBe(prior.ticket);
  await expect(run({ op: "check", snapshot: prior.snapshot })).rejects.toThrow(/stale/i);
  lost = "dev";
  await expect(sync()).rejects.toThrow(/lost response/);
  lost = "";
  const result = await sync();
  expect(result).toMatchObject({ pull: 12, status: "open", reviewRequired: prior.pull });
  expect(await sync()).toEqual(result);
  const back = pulls[2];
  expect(back).toMatchObject({ base: "dev", draft: true, labels: [{ name: "bug" }], assignees: [{ login: "operator" }] });
  expect(back.body).toContain("/pull/" + fix.pull);
  expect(server("rev-parse", back.head)).toBe(deployed);
  expect(server("show", back.head + ":app")).toContain("repair");
  expect(server("rev-parse", "dev")).toBe(dev);
  git("switch", "-q", "dev");
  git("merge", "--no-ff", "-qm", "fix(api): KZO-42: sync hotfix", deployed);
  candidate = git("rev-parse", "HEAD");
  git("push", "-q", "origin", "dev");
  back.state = "closed";
  back.merged_at = "2099-01-02T00:00:00Z";
  expect(await sync()).toMatchObject({ status: "merged", pull: 12 });
  ciBranch = "dev";
  git("fetch", "-q", "--tags", "origin");
  const updated = await run({ ...draft, main: deployed, base: "v1.2.1", candidate,
    changes: [{ ...draft.changes[0], commits: [dev, candidate] }],
    operations: { ...draft.operations, tests: { ...draft.operations.tests, sha: candidate } } });
  expect(updated).toMatchObject({ ticket: prior.ticket, pull: prior.pull, revision: 2, version: "v1.3.0" });
  expect(updated.snapshot).not.toBe(prior.snapshot);
  await expect(run({ op: "check", snapshot: prior.snapshot })).rejects.toThrow(/snapshot/);
  expect(pulls).toHaveLength(3);
  expect(tickets.size).toBe(2);
});

it("conflicting dev edits: prepare synchronization → report conflict and preserve both branches", async () => {
  dev = commit("app", "feat(web): KZO-9: conflicting change");
  git("push", "-q", "origin", "dev");
  await ship();
  expect(await sync()).toMatchObject({ status: "conflict", pull: 11 });
  expect(await sync()).toMatchObject({ status: "conflict", pull: 11 });
  expect(server("rev-parse", "dev")).toBe(dev);
  expect(server("rev-parse", "main")).toBe(deployed);
  expect(pulls).toHaveLength(2);
});

it("merged sync without deployed ancestry: replay → require reconciliation", async () => {
  await ship();
  await sync();
  pulls[1].state = "closed";
  pulls[1].merged_at = "2099-01-02T00:00:00Z";
  await expect(sync()).rejects.toThrow(/ancestry/);
  expect(pulls).toHaveLength(2);
});

it("lost hotfix draft response: closed before reservation → do not replace the draft", async () => {
  await repair();
  lost = "main";
  await expect(run(input())).rejects.toThrow(/lost response/);
  lost = "";
  pulls[0].state = "closed";
  await expect(run(input())).rejects.toThrow(/closed hotfix/);
  expect(pulls).toHaveLength(1);
  expect(tickets.size).toBe(1);
});
