import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Ledger } from "./ledger.mts";
import { openHistory } from "./history.mts";
import { authorize } from "./production.mts";
import { releaseNotes, renderProposal } from "./proposal.mts";
import { publish, verify } from "./publication.mts";

vi.setConfig({ testTimeout: 60000, hookTimeout: 60000 });
const repo = "https://github.com/kzokv/vakwen";
const issueId = "118a53a7-cf94-4d8b-925e-64d22ec7919b";
const version = "v1.2.0";
const migration = "125_schema.sql";
let cwd: string, sha: string, main: string, notes: string, description: string;
let artifact: Record<string, unknown>, metadata: Record<string, unknown>;
let release: Record<string, unknown> | null;
let log: string, failCreate: boolean;
let onLookup: (() => Promise<void>) | undefined;
const writes: string[] = [];
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const server = (...args: string[]) => git("--git-dir", "remote.git", ...args);
const history = () => openHistory("origin", cwd, async () => {});
const deployment = (id = 42) => repo + "/actions/runs/" + id + "/attempts/1";
function gh(...args: string[]) {
  return actions({ sha, metadata, artifact, log, ci: 123 }, args);
}

function actions({ sha, metadata, artifact, log, ci }: {
  sha: string; metadata: Record<string, unknown>; artifact: object; log: string; ci: number;
}, args: string[]) {
  if (args[0] === "api") {
    if (args[1].endsWith("/runs/" + ci + "/attempts/1")) return JSON.stringify({
      id: ci, run_attempt: 1, head_sha: sha, head_branch: "main", event: "push",
      status: "completed", conclusion: "success", path: ".github/workflows/ci.yml",
    });
    if (!args[1].endsWith("/runs/" + metadata.id + "/attempts/1")) throw Error("No such attempt");
    return JSON.stringify(metadata);
  }
  if (args[1] === "view") return log;
  if (args[1] === "download") {
    expect(args).toContain("production-deployment-" + metadata.id + "-1");
    writeFileSync(join(args[args.indexOf("--dir") + 1], "deployment.json"), JSON.stringify(artifact));
    return "";
  }
  throw Error("Unexpected GitHub command");
}
const run = (id = 42) => publish(deployment(id), cwd, gh);
const recover = () => publish(deployment(), cwd, gh, { recovery: true, wait: async () => {} });
const check = () => verify(version, cwd, gh);

beforeEach(async () => {
  cwd = mkdtempSync(join(tmpdir(), "publication-"));
  git("init", "-q", "-b", "main");
  git("init", "--bare", "-q", "-b", "main", "remote.git");
  git("remote", "add", "origin", join(cwd, "remote.git"));
  git("config", "user.name", "fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(cwd, "db/migrations"), { recursive: true });
  writeFileSync(join(cwd, "db/migrations", migration), "fixture");
  git("add", "db");
  git("commit", "-qm", "baseline");
  main = git("rev-parse", "HEAD");
  const h = history();
  const base = "v1.0.0";
  await h.write({ op: "reserve", ticket: "KZO-1", revision: 1, base: null, tree: h.tree(main), notes: "base", work: [], impacts: [] });
  await h.write({ op: "approve", ticket: "KZO-1", revision: 1, base: null, version: base, sha: main, approval: "baseline" });
  await h.write({ op: "confirm", ticket: "KZO-1", revision: 1, sha: main, outcome: "success", deployment: "baseline" });
  git("switch", "-qc", "dev");
  writeFileSync(join(cwd, "app"), "corrected");
  git("add", "app");
  git("commit", "-qm", "fix(api): KZO-2: rounding");
  const candidate = git("rev-parse", "HEAD");
  const changes = [{ pr: 2, tickets: ["KZO-2"], commits: [candidate], impact: "fix",
    action: "Refresh", summary: "Restore rounding.", reason: "Agreed rule" }];
  const review = { override: version, base, main, candidate, changes, blockers: [], operations: {
    tests: { sha: candidate, conclusion: "success", run: repo + "/actions/runs/100" },
    migrations: "None", configuration: "None", recovery: "Restore", recalculation: "None" } };
  notes = releaseNotes(changes);
  const record = await h.write({ op: "reserve", ticket: "KZO-3", revision: 1, base, override: version, tree: h.tree(candidate),
    notes, work: ["KZO-2"], impacts: ["fix"], promotion: { review, pull: 7, issueId } });
  const proposal = renderProposal(record);
  description = proposal.description + "\n\nOperator note";
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "chore(release): KZO-3: promote", "dev");
  git("push", "-q", "origin", "main", "dev");
  sha = git("rev-parse", "HEAD");
  writes.length = 0;
  failCreate = false;
  onLookup = undefined;
  release = null;
  vi.stubEnv("GITHUB_TOKEN", "test");
  vi.stubEnv("LINEAR_RELEASE_TEAM_ID", "team");
  vi.stubEnv("LINEAR_RELEASE_TOKEN", "test");
  vi.stubGlobal("fetch", async (url: string, options: RequestInit = {}) => {
    const body = JSON.parse(String(options.body ?? "{}"));
    if (url === "https://api.github.com/graphql") return Response.json({ data: { repository: { pullRequest: {
      number: 7, merged: true, mergedAt: "2099-01-01T00:00:00Z", lastEditedAt: null,
      mergedBy: { login: "owner" }, autoMergeRequest: null, baseRefName: "main", headRefName: "dev",
      headRefOid: candidate, headRepository: { nameWithOwner: "kzokv/vakwen" }, mergeCommit: { oid: sha },
      title: proposal.title, body: proposal.body,
    } } } });
    if (url.endsWith("/actions/runs/123")) return Response.json({ id: 123, run_attempt: 1, path: ".github/workflows/ci.yml",
      head_branch: "main", head_sha: sha, event: "push", status: "completed", conclusion: "success" });
    if (url.endsWith("/releases/tags/" + version)) {
      if (!release) await onLookup?.();
      return release ? Response.json(release) : new Response("", { status: 404 });
    }
    if (url.endsWith("/releases") && options.method === "POST") {
      expect(server("rev-parse", version)).toBe(sha);
      expect(h.read().confirmed.find(r => r.sha === sha)).toMatchObject({ sha, publication: "pending" });
      if (failCreate) throw Error("GitHub unavailable");
      writes.push("release");
      release = { ...body, html_url: repo + "/releases/tag/" + version };
      return Response.json(release);
    }
    if (url === "https://api.linear.app/graphql" && body.variables.id === issueId) {
      if (body.query.includes("issues(")) return Response.json({ data: { issues: {
        nodes: [{ id: issueId, identifier: "KZO-3", description }] } } });
      if (body.query.includes("issueUpdate(")) {
        description = body.variables.input.description;
        writes.push("ticket");
        return Response.json({ data: { issueUpdate: { success: true } } });
      }
    }
    throw Error("Unexpected request " + url);
  });
  const approval = await authorize({ trigger: "workflow_run", sha, run: "123", maintainer: "owner" }, cwd);
  artifact = { ...approval, deployedSha: sha, verifiedMigration: migration, api: "healthy", web: "healthy", deployment: deployment() };
  metadata = { id: 42, run_attempt: 1, status: "completed", conclusion: "success", event: "workflow_run",
    path: ".github/workflows/deploy.yml", head_sha: candidate, head_branch: "dev" };
  log = ["== Deploy complete ==", "Environment: production", "Tag: latest", "Branch: main", "SHA: " + sha,
    "VAKWEN_DEPLOYMENT " + sha + " " + migration + " api=healthy web=healthy"]
    .map(line => "deploy / deploy\tRun remote deploy\t2026-12-01T12:00:00Z " + line).join("\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(cwd, { recursive: true, force: true });
});

it("promotion: confirm and publish → replay, verification and redeployment preserve the first manifest", async () => {
  const result = await run();
  expect(result).toMatchObject({ version, sha, deployment: deployment(), ticket: "KZO-3" });
  expect(release).toMatchObject({ name: "Vakwen " + version, tag_name: version, target_commitish: sha,
    draft: false, prerelease: false, make_latest: "true" });
  for (const link of [notes, "/issue/KZO-2", "/issue/KZO-3", "/pull/7", deployment(), "/history.json", sha]) {
    expect(release!.body).toContain(link);
  }
  expect(description).toContain("Operator note");
  expect(description).toContain(repo + "/releases/tag/" + version);
  expect(description).toContain(deployment());
  const refs = server("show-ref");
  expect(await check()).toMatchObject(result);
  expect(await run()).toMatchObject(result);
  metadata.id = 43;
  artifact.deployment = deployment(43);
  expect(await run(43)).toMatchObject(result);
  expect(writes).toEqual(["release", "ticket"]);
  expect(server("show-ref")).toBe(refs);
  expect(history().read().confirmed.at(-1)).toMatchObject({ version, sha, publication: "published", deployment: deployment() });
});

it("failed or ambiguous deployment: reject conflicting run, receipt or approvals → no writes", async () => {
  const refs = server("show-ref");
  const valid = { ...artifact }, runInfo = { ...metadata };
  for (const patch of [{ conclusion: "failure" }, { status: "in_progress" }, { path: ".github/workflows/deploy-dev.yml" },
    { id: 43 }, { run_attempt: 2 }, { event: "pull_request" }, { event: "workflow_dispatch", head_branch: "main" }]) {
    metadata = { ...runInfo, ...patch };
    await expect(run()).rejects.toThrow();
  }
  metadata = runInfo;
  for (const patch of [{ deployedSha: main }, { sha: main }, { tree: main }, { snapshot: "changed" },
    { approval: "unverified" }, { version: "v3.0.0" }, { history: main }, { deployment: deployment(43) },
    { verifiedMigration: "124_old.sql" }, { api: "failed" }, { web: "failed" }]) {
    artifact = { ...valid, ...patch };
    await expect(run()).rejects.toThrow();
  }
  artifact = valid;
  const success = log;
  for (log of ["", success + "\n" + success, success.replace("api=healthy", "api=failed"),
    success.replace(migration, "124_old.sql"), success.replace("SHA: " + sha, "SHA: " + main)]) {
    await expect(run()).rejects.toThrow();
  }
  expect(writes).toEqual([]);
  expect(server("show-ref")).toBe(refs);
});

it("conflicting remote tag: publish → leave the existing ref untouched", async () => {
  server("update-ref", "refs/tags/" + version, main);
  const refs = server("show-ref");
  await expect(run()).rejects.toThrow(/tag/);
  expect(server("show-ref")).toBe(refs);
  expect(writes).toEqual([]);
});

it("publication outage: tag survives → retry publishes once and verify reports drift without repair", async () => {
  failCreate = true;
  await expect(run()).rejects.toThrow(/unavailable/);
  expect(history().read().confirmed.at(-1)).toMatchObject({ sha, publication: "pending" });
  failCreate = false;
  await run();
  const refs = server("show-ref");
  const body = release!.body;
  release!.body = "edited";
  await expect(check()).rejects.toThrow();
  await expect(run()).rejects.toThrow();
  release!.body = body;
  metadata.conclusion = "failure";
  await expect(check()).rejects.toThrow();
  expect(server("show-ref")).toBe(refs);
  expect(writes).toEqual(["release", "ticket"]);
  server("update-ref", "refs/tags/" + version, main);
  await expect(check()).rejects.toThrow(/tag/);
  expect(server("rev-parse", version)).toBe(main);
});

it("workflow: successful production or explicit recovery → no deployment trigger", () => {
  const workflow = readFileSync(".github/workflows/publish-release.yml", "utf8");
  expect(workflow).toContain("queue: max");
  expect(workflow).toContain("github.event.repository.default_branch");
  expect(workflow).toContain('publication.mts recover "$RECOVERY_URL"');
  expect(workflow).toContain("::error title=Release publication failed");
  expect(workflow).toContain("workflows: [Deploy Production via Cloudflare WARP]");
  expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
  expect(workflow).not.toMatch(/^ {2}push:|deploy\.sh|_deploy-reusable/m);
  expect(readFileSync(".github/workflows/ci.yml", "utf8")).toContain("branches: [main, test/cloudflared-echo, dev, 'hotfix/**']");
});

it("CI receipt: unrelated successful attempt → no tag or publication", async () => {
  artifact.ci = { run: "42", attempt: 1 };
  const refs = server("show-ref");
  await expect(run()).rejects.toThrow();
  expect(server("show-ref")).toBe(refs);
  expect(writes).toEqual([]);
});

it("journal: work differs from the reviewed tickets → reject the reservation", () => {
  const entries = history().read().entries;
  for (const { request } of entries) {
    if (request.op === "reserve" && request.promotion) request.work = ["KZO-99"];
  }
  expect(() => Ledger.read(JSON.stringify(entries))).toThrow();
});

it("pending publication: redeployment cannot replace unavailable original evidence", async () => {
  failCreate = true;
  await expect(run()).rejects.toThrow(/unavailable/);
  failCreate = false;
  metadata.id = 43;
  artifact.deployment = deployment(43);
  await expect(run(43)).rejects.toThrow(/No such attempt/);
  expect(writes).toEqual([]);
  expect(history().read().confirmed.at(-1)).toMatchObject({ publication: "pending", deployment: deployment() });
});

it("new confirmation during lookup: delayed publication → keep the newer release latest", async () => {
  onLookup = async () => {
    const h = history();
    const next = git("commit-tree", h.tree(sha), "-p", sha, "-m", "next revision");
    git("push", "-q", "origin", next + ":refs/heads/main");
    const ticket = "KZO-5";
    await h.write({ op: "reserve", ticket, revision: 1, base: version, tree: h.tree(next),
      notes: "Next", work: ["KZO-4"], impacts: ["fix"] });
    await h.write({ op: "approve", ticket, revision: 1, base: version, version: "v1.2.1", sha: next, approval: "approved" });
    await h.write({ op: "confirm", ticket, revision: 1, sha: next, deployment: deployment(43), outcome: "success" });
  };
  await run();
  expect(release).toMatchObject({ make_latest: "false", tag_name: version });
});

it("interrupted after deployment: recover → reconcile a lost creation response without another POST", async () => {
  const request = fetch;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const response = await request(url, options);
    return url.endsWith("/releases") ? new Response("", { status: 502 }) : response;
  });
  const result = await recover();
  expect(await check()).toEqual(result);
  expect(description).toContain("Publication recovered");
  expect(await recover()).toEqual(result);
  expect(writes).toEqual(["release", "ticket"]);
});

it("Linear outage: exhaust retries → alert and repair the original ticket without changing refs", async () => {
  const request = fetch;
  let calls = 0;
  vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
    if (!url.startsWith("https://api.linear.app/")) return request(url, options);
    calls++;
    return new Response("private failure details", { status: 503 });
  });
  await expect(recover()).rejects.toThrow(/Linear.*3 attempts.*KZO-3.*v1\.2\.0.*runs\/42\/attempts\/1/);
  expect(calls).toBe(3);
  expect(writes).toEqual(["release"]);
  const refs = server("show-ref");
  expect(await check()).toMatchObject({ version, sha });
  vi.stubGlobal("fetch", request);
  await recover();
  await recover();
  expect(server("show-ref")).toBe(refs);
  expect(writes).toEqual(["release", "ticket"]);
  expect(description).toContain("Operator note");
  expect(description).toContain("Publication recovered");
});

it("permanent GitHub denial: stop immediately → retain the tag without tracker writes", async () => {
  const request = fetch;
  let calls = 0;
  vi.stubGlobal("fetch", (url: string, options: RequestInit) => {
    if (!url.endsWith("/releases")) return request(url, options);
    calls++;
    return new Response("", { status: 403 });
  });
  await expect(recover()).rejects.toThrow(/403/);
  expect(calls).toBe(1);
  expect(server("rev-parse", version)).toBe(sha);
  expect(writes).toEqual([]);
});

it("v1.2.0 pending: ship v1.2.1 from main → recover once without displacing the hotfix", async () => {
  const request = fetch;
  const unavailable = vi.fn(() => new Response("", { status: 503 }));
  vi.stubGlobal("fetch", (url: string, options: RequestInit) =>
    url.endsWith("/releases") ? unavailable() : request(url, options));
  const wait = vi.fn(async () => {});
  await expect(publish(deployment(), cwd, gh, { wait })).rejects.toThrow(/GitHub publication.*3 attempts.*KZO-3.*v1\.2\.0/);
  expect(unavailable).toHaveBeenCalledTimes(3);
  expect(description).toContain("GitHub publication failed after 3 attempts");
  expect(writes).toEqual(["ticket"]);
  expect(wait.mock.calls).toEqual([[2000], [4000]]);
  const h = history();
  expect(h.read().confirmed.at(-1)).toMatchObject({ version, publication: "pending" });
  expect(server("rev-parse", version)).toBe(sha);

  git("switch", "-q", "dev");
  writeFileSync(join(cwd, "unfinished"), "exclude me");
  git("add", "unfinished");
  git("commit", "-qm", "unfinished");
  git("switch", "-qc", "hotfix/repair", "main");
  writeFileSync(join(cwd, "app"), "urgent repair");
  git("commit", "-qam", "fix(api): KZO-4: repair");
  const candidate = git("rev-parse", "HEAD");
  const fixId = "118a53a7-cf94-4d8b-925e-64d22ec7919c";
  const changes = [{ pr: 8, tickets: ["KZO-4"], commits: [candidate], impact: "fix",
    action: "Refresh", summary: "Urgent repair.", reason: "Restore calculation" }];
  const review = { base: version, main: sha, candidate, changes, blockers: [], operations: {
    tests: { sha: candidate, conclusion: "success", run: repo + "/actions/runs/101" },
    migrations: "None", configuration: "None", recovery: "Restore", recalculation: "None" } };
  const fix = await h.write({ op: "reserve", ticket: "KZO-5", revision: 1, base: version, tree: h.tree(candidate),
    notes: releaseNotes(changes), work: ["KZO-4"], impacts: ["fix"],
    promotion: { review, pull: 8, issueId: fixId, hotfixBranch: "hotfix/repair" } });
  expect(fix.version).toBe("v1.2.1");
  git("switch", "-q", "main");
  git("merge", "--no-ff", "-qm", "chore(release): KZO-5: promote", "hotfix/repair");
  git("push", "-q", "origin", "main", "dev");
  const hotfix = git("rev-parse", "HEAD");
  const { result } = renderProposal(fix);
  const ci = { run: "124", attempt: 1 };
  const approval = JSON.stringify({ sha: hotfix, pull: 8, snapshot: result.snapshot, actor: "owner",
    mergedAt: "2099-01-01T00:00:00Z", ...ci });
  await h.write({ op: "approve", ticket: fix.ticket, revision: 1, version: fix.version, base: version, sha: hotfix, approval });
  const receipt = { ...artifact, ...result, approval, sha: hotfix, deployedSha: hotfix, deployment: deployment(43),
    history: h.inspect().head, ci };
  const fixGh = (...args: string[]) => actions({
    sha: hotfix, metadata: { ...metadata, id: 43, head_sha: candidate },
    artifact: receipt, log: log.replaceAll(sha, hotfix), ci: 124,
  }, args);
  let latest = "";
  let fixRelease: object | undefined;
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body ?? "{}"));
    if (url.endsWith("/releases") && body.make_latest === "true") latest = body.tag_name;
    if (url.endsWith("/releases") && body.tag_name === fix.version) {
      expect(fixRelease).toBeUndefined();
      fixRelease = { ...body, html_url: repo + "/releases/tag/" + fix.version };
      return Response.json(fixRelease);
    }
    if (url.endsWith("/releases/tags/" + fix.version)) {
      return fixRelease ? Response.json(fixRelease) : new Response("", { status: 404 });
    }
    if (body.variables?.id === fixId) {
      if (body.query.includes("issues(")) return Response.json({ data: { issues: {
        nodes: [{ id: fixId, identifier: fix.ticket, description: "Hotfix" }] } } });
      expect(body.variables.input.description).toContain("/releases/tag/v1.2.1");
      return Response.json({ data: { issueUpdate: { success: true } } });
    }
    return request(url, options);
  });
  await publish(deployment(43), cwd, fixGh);
  expect(latest).toBe("v1.2.1");
  expect(server("ls-tree", "--name-only", latest)).not.toContain("unfinished");
  await recover();
  await recover();
  expect(writes).toEqual(["ticket", "release", "ticket"]);
  expect(description).toContain("Publication recovered");
  expect(release).toMatchObject({ make_latest: "false", tag_name: version, target_commitish: sha });
  expect(latest).toBe("v1.2.1");
  expect(server("rev-parse", latest)).toBe(hotfix);
  expect(server("rev-parse", version)).toBe(sha);
  expect(h.read().confirmed.slice(-2).map(r => r.publication)).toEqual(["published", "published"]);
});

it.each(["plain", "mixed"])("interrupted %s ticket update: partial links and lost response → retain each link exactly once", async format => {
  const url = repo + "/releases/tag/" + version;
  description += "\n\n[Vakwen " + version + "](" + url + ")";
  const request = fetch;
  vi.stubGlobal("fetch", async (target: string, options: RequestInit) => {
    const response = await request(target, options);
    if (String(options.body).includes("issueUpdate(")) {
      if (format === "mixed") description = description.replace(/\((https:\/\/github\.com\/[^)]+)\)/g, "(<$1>)");
      throw new TypeError("fetch failed");
    }
    return response;
  });
  const result = await recover();
  const saved = description;
  if (format === "mixed") expect(saved).toContain("[Manifest](<" + result.manifest + ">)");
  expect(await recover()).toEqual(result);
  expect(description).toBe(saved);
  expect(writes).toEqual(["release", "ticket"]);
  for (const link of [url, result.manifest, result.deployment]) expect(description.split(link)).toHaveLength(2);
  expect(description).toContain("Publication recovered");
});

it("GitHub CLI timeout: retry verification → publish once", async () => {
  const cli = vi.fn(gh).mockImplementationOnce(() => {
    throw Object.assign(Error("spawnSync gh ETIMEDOUT"), { code: "ETIMEDOUT", stderr: "" });
  });
  const wait = vi.fn(async () => {});
  await publish(deployment(), cwd, cli, { wait });
  expect(wait).toHaveBeenCalledTimes(1);
  expect(writes).toEqual(["release", "ticket"]);
  expect(description).toContain("Publication recovered");
});

it("conflicting Linear evidence: recover → preserve ticket and publication unchanged", async () => {
  const result = await run();
  const refs = server("show-ref");
  const original = description;
  for (const link of [result.url, result.manifest, result.deployment]) {
    for (const target of [link + "-wrong", "<" + link + "-wrong>", "<" + link]) {
      description = original.replace(link, target);
      await expect(recover()).rejects.toThrow(/Conflicting Linear/);
      expect(description).toBe(original.replace(link, target));
    }
  }
  expect(writes).toEqual(["release", "ticket"]);
  expect(server("show-ref")).toBe(refs);
});
