import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runBaseline } from "./baseline.mts";
import { baselineServices, deployedCommit } from "./baseline-services.mts";
import { Ledger } from "./ledger.mts";
import { verify } from "./publication.mts";

vi.setConfig({ testTimeout: 90000, hookTimeout: 30000 });
let cwd: string;
let remote: string;
let sha: string;
let other: string;
let ticket: { id: string; identifier: string; description: string } | undefined;
let release: Record<string, unknown> | undefined;
let approval = "";
let approver = "maintainer";
let fault = "";
let creates = 0;
let publications = 0;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const server = (...args: string[]) => git("--git-dir", remote, ...args);
const ledger = () => Ledger.read(server("show", "release-history:history.json"));
const notes = "Compatibility baseline.\nNo deployment required.";
const prepare = { op: "prepare", notes };
const publish = { op: "publish", commentId: "approval-id" };
const runUrl = "https://github.com/kzokv/vakwen/actions/runs/501/attempts/1";
const evidence = () => ({
  environment: "production", apiSha: sha, webSha: sha, deployedSha: sha,
  deployment: runUrl, conclusion: "success",
});
const readEvidence = vi.fn(evidence);
const services = () => ({ ...baselineServices(), readEvidence });
const run = (request: object) => runBaseline(request, services(), cwd);
const deploy = vi.fn();

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "baseline-"));
  remote = join(cwd, "server.git");
  git("init", "-q", "-b", "main");
  git("init", "--bare", "-q", "-b", "main", remote);
  git("config", "user.name", "Rehearsal");
  git("config", "user.email", "release@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", remote);
  writeFileSync(join(cwd, "product"), "running");
  git("add", "product");
  git("commit", "-qm", "deployed");
  sha = git("rev-parse", "HEAD");
  git("commit", "--allow-empty", "-qm", "same tree, different revision");
  other = git("rev-parse", "HEAD");
  git("push", "-q", "origin", "main", "HEAD:dev");
  writeFileSync(join(remote, "hooks/post-receive"),
    '#!/bin/sh\nwhile read old new ref; do case "$ref" in refs/heads/main|refs/heads/dev) touch deployed;; esac; done\n',
    { mode: 0o755 });
  ticket = release = undefined;
  creates = publications = 0;
  fault = approval = "";
  approver = "maintainer";
  readEvidence.mockReset().mockImplementation(evidence);
  vi.stubEnv("LINEAR_RELEASE_TOKEN", "fixture");
  vi.stubEnv("LINEAR_RELEASE_TEAM_ID", "team");
  vi.stubEnv("LINEAR_MAINTAINER_ID", "maintainer");
  vi.stubEnv("GITHUB_TOKEN", "fixture");
  vi.stubGlobal("fetch", async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body ?? "{}"));
    if (url === "https://api.linear.app/graphql") {
      const { query, variables } = body;
      const linear = (data: object) => Response.json({ data });
      if (query.includes("issueCreate(")) {
        creates++;
        ticket = { ...variables.input, identifier: "KZO-900" };
        if (fault === "ticket") throw Error("lost ticket response");
        return linear({ issueCreate: { success: true, issue: ticket } });
      }
      if (query.includes("issueUpdate(")) {
        if (fault === "tracker" && release) throw Error("tracker offline");
        Object.assign(ticket!, variables.input);
        if (fault === "revoke") approval = "withdrawn";
        return linear({ issueUpdate: { success: true } });
      }
      if (query.includes("comment(")) return linear({ comment: {
        id: "approval-id", body: approval, user: { id: approver }, issue: { identifier: ticket?.identifier },
      } });
      if (query.includes("issues(")) return linear({ issues: { nodes: ticket ? [ticket] : [] } });
    }
    if (url.endsWith("/releases/tags/v1.0.0")) return release ? Response.json(release) : new Response(null, { status: 404 });
    if (url.endsWith("/releases") && options.method === "POST") {
      expect(server("rev-parse", "v1.0.0")).toBe(sha);
      if (fault === "github") throw Error("publication unavailable");
      publications++;
      release = { ...body, html_url: "https://github.com/kzokv/vakwen/releases/tag/v1.0.0" };
      if (fault === "ack") throw Error("lost publication response");
      return Response.json(release);
    }
    deploy(url);
    throw Error("Unexpected external request");
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  try {
    expect(deploy).not.toHaveBeenCalled();
    expect(server("rev-parse", "dev", "main")).toBe(other + "\n" + other);
    expect(existsSync(join(remote, "deployed"))).toBe(false);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

it("preparation: retry after lost response → one linked ticket, exact evidence and no tag", async () => {
  fault = "ticket";
  await expect(run(prepare)).rejects.toThrow();
  fault = "";
  const report = await run(prepare);
  expect(await run(prepare)).toEqual(report);
  expect(report).toMatchObject({ ticket: "KZO-900", sha, notes, deployment: runUrl });
  expect(ticket?.description).toContain(sha);
  expect(ticket?.description).toContain(runUrl);
  expect(creates).toBe(1);
  expect(ledger().confirmed).toEqual([]);
  expect(server("tag")).toBe("");
});

it("approval: missing, wrong author, changed notes or commit → reject before tagging", async () => {
  const report = await run(prepare);
  await expect(run({ op: "publish" })).rejects.toThrow();
  for (approval of ["", "approve", report.approvalText.replace(sha, other), report.approvalText + "!"]) {
    await expect(run(publish)).rejects.toThrow();
  }
  approval = report.approvalText;
  approver = "someone-else";
  await expect(run(publish)).rejects.toThrow();
  approver = "maintainer";
  await run({ ...prepare, notes: "New notes" });
  await expect(run(publish)).rejects.toThrow();
  expect(server("tag")).toBe("");
  expect(release).toBeUndefined();
});

it("deployment evidence: absent, failed, stale or conflicting → no baseline", async () => {
  for (const patch of [{ apiSha: "" }, { conclusion: "failure" }, { webSha: other }, { deployedSha: other },
    { environment: "dev" }, { deployment: "" }]) {
    readEvidence.mockReturnValueOnce({ ...evidence(), ...patch });
    await expect(run(prepare)).rejects.toThrow();
  }
  approval = (await run(prepare)).approvalText;
  readEvidence.mockReturnValueOnce(evidence()).mockReturnValueOnce({
    ...evidence(), apiSha: other, webSha: other, deployedSha: other,
  });
  await expect(run(publish)).rejects.toThrow();
  expect(server("tag")).toBe("");
  expect(ledger().confirmed).toEqual([]);
  expect(ticket?.description).not.toContain("publication pending");
});

it.each(["github", "ack", "tracker"])("interruption at %s: retry → one tag, manifest, release and ticket", async failure => {
  approval = (await run(prepare)).approvalText;
  fault = failure;
  await expect(run(publish)).rejects.toThrow();
  expect(server("rev-parse", "v1.0.0")).toBe(sha);
  if (failure !== "tracker") expect(ledger().confirmed[0].publication).toBe("pending");
  fault = "";
  await run({ op: "recover" });
  const head = server("rev-parse", "release-history");
  await run(publish);
  await run(prepare);
  expect(server("rev-parse", "release-history")).toBe(head);
  expect(ledger().confirmed).toMatchObject([{ ticket: "KZO-900", sha, notes, version: "v1.0.0",
    publication: "published", deployment: runUrl, approval: expect.stringContaining("approval-id") }]);
  expect(server("tag")).toBe("v1.0.0");
  expect(release).toMatchObject({ tag_name: "v1.0.0", body: notes, target_commitish: sha });
  expect(ticket?.description).toContain(String(release?.html_url));
  expect(creates).toBe(1);
  expect(publications).toBe(1);
});

it("raw store: submit a baseline directly → no history or tag", () => {
  const input = JSON.stringify({ op: "reserve", ticket: "KZO-900", base: null, revision: 1,
    tree: git("rev-parse", "HEAD^{tree}"), notes, work: [], impacts: [] });
  expect(() => execFileSync(process.execPath, [join(__dirname, "history.mts"), "store", "origin"],
    { cwd, input, stdio: "pipe" })).toThrow(/baseline command/);
  expect(server("show-ref")).not.toContain("release-history");
  expect(server("tag")).toBe("");
});

it("conflicting publication: recover pending baseline → preserve the existing release", async () => {
  approval = (await run(prepare)).approvalText;
  fault = "ack";
  await expect(run(publish)).rejects.toThrow();
  release!.body = "unexpected notes";
  await expect(run({ op: "recover" })).rejects.toThrow(/conflicting/);
  expect(ledger().confirmed[0].publication).toBe("pending");
  expect(ticket?.description).toContain("recovery incomplete");
  expect(publications).toBe(1);
});

it("production reader: reject replayed result → require a new challenge", () => {
  const reader = join(cwd, "reader");
  vi.stubEnv("VAKWEN_BASELINE_READER", reader);
  vi.stubEnv("VAKWEN_DEPLOYMENT_URL", runUrl);
  vi.stubEnv("PATH", cwd);
  writeFileSync(join(cwd, "gh"), `#!/bin/sh
if [ "$1" = api ]; then
  echo '{"id":501,"run_attempt":1,"status":"completed","conclusion":"success","path":".github/workflows/deploy.yml"}'
else
  echo '${summary()}'
fi`, { mode: 0o755 });
  writeFileSync(reader, `#!/bin/sh\nprintf '{"challenge":"%s","apiSha":"${sha}","webSha":"${sha}"}' "$1"\n`, { mode: 0o755 });
  expect(baselineServices().readEvidence()).toEqual(evidence());
  writeFileSync(reader, '#!/bin/sh\necho \'{"challenge":"old","evidence":{}}\'\n');
  expect(() => baselineServices().readEvidence()).toThrow();
});

function summary() {
  return ["== Deploy complete ==", "Environment: production", "Tag: latest", "Branch: main", "SHA: " + sha]
    .map(line => "deploy / deploy\tRun remote deploy\t2026-01-01T12:00:00Z [12:00:00] " + line).join("\n");
}

it("deployment summary: reject ambiguous or incomplete logs → no inferred SHA", () => {
  expect(deployedCommit(summary())).toBe(sha);
  for (const log of ["", summary().replace("production", "dev"), summary() + "\n" + summary(),
    summary().replace(sha, sha.slice(0, 8)), summary().replace("main", "dev")]) {
    expect(() => deployedCommit(log)).toThrow();
  }
});

it("comment withdrawn after initial check: stop at final gate → no tag or pending publication", async () => {
  approval = (await run(prepare)).approvalText;
  fault = "revoke";
  await expect(run(publish)).rejects.toThrow(/approval/);
  expect(server("tag")).toBe("");
  expect(ticket?.description).not.toContain("publication pending");
  expect(release).toBeUndefined();
});

it("approved baseline: publish twice → immutable release and unchanged history", async () => {
  approval = (await run(prepare)).approvalText;
  const result = await run(publish);
  expect(result).toMatchObject({ status: "published", ticket: "KZO-900", notes, sha, url: release?.html_url });
  const before = server("show-ref");
  expect(await run(publish)).toEqual(result);
  expect(server("show-ref")).toEqual(before);
  expect(creates).toBe(1);
  expect(publications).toBe(1);
  expect(ledger().confirmed).toHaveLength(1);
});

it("published baseline: verify by version and as latest → require the original release name without writes", async () => {
  approval = (await run(prepare)).approvalText;
  await run(publish);
  expect(release?.name).toBe("Vakwen Release v1.0.0");
  const before = server("show-ref");
  const cli = (command: string) => command === "api" ? JSON.stringify({
    id: 501, run_attempt: 1, status: "completed", conclusion: "success",
    path: ".github/workflows/deploy.yml", event: "workflow_dispatch", head_branch: "main", head_sha: sha,
  }) : summary();
  for (const version of ["v1.0.0", undefined]) {
    expect(await verify(version, cwd, cli)).toMatchObject({ version: "v1.0.0", sha, url: release?.html_url });
  }
  release = { ...release, name: "Vakwen v1.0.0" };
  await expect(verify("v1.0.0", cwd, cli)).rejects.toThrow(/conflicting GitHub Release/);
  expect(publications).toBe(1);
  expect(server("show-ref")).toEqual(before);
});
