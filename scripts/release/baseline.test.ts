import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runBaseline } from "./baseline.mts";
import { baselineServices } from "./baseline-services.mts";
import { successfulAttempt } from "./deployment-evidence.mts";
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
const issueUrl = "https://linear.app/kzokv/issue/KZO-900/vakwen-release-v100";
const linkedTicket = `[KZO-900](${issueUrl})`;
const linkedRun = `[${runUrl}](<${runUrl}>)`;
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
        id: "approval-id", body: approval, user: { id: approver },
        issue: { id: fault === "wrong-issue" ? "other-id" : ticket?.id, identifier: ticket?.identifier, url: issueUrl },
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

it("Linear approval: equivalent ticket and attempt links → accept the complete reserved text at both gates", async () => {
  const report = await run(prepare);
  const expected = `I approve Vakwen v1.0.0 for KZO-900 revision 1 at ${sha}.\n\n${runUrl}\n\n${notes}`;
  expect(report.approvalText).toBe(expected);
  for (const label of ["KZO-900", linkedTicket, "[KZO-900](<https://linear.app/kzokv/issue/KZO-900>)"]) {
    for (const attempt of [runUrl, linkedRun, `[${runUrl}](${runUrl})`]) {
      approval = expected.replace("KZO-900", label).replace(runUrl, attempt);
      await services().verifyApproval(publish.commentId, report.ticket, expected);
    }
  }
  approval = expected.replace("KZO-900", linkedTicket).replace(runUrl, linkedRun);
  await expect(run(publish)).resolves.toMatchObject({ status: "published", notes, sha });
  expect(ledger().confirmed[0].approval).toBe("Linear comment approval-id");
});

it("Linear approval: incomplete or misleading links and changed text → reject before approval", async () => {
  const report = await run({ ...prepare, notes: `${notes}\n\nKZO-900\n${runUrl}` });
  const linked = report.approvalText.replace("KZO-900", linkedTicket).replace(runUrl, linkedRun);
  const otherRun = runUrl.replace("attempts/1", "attempts/2");
  const verifyComment = () => services().verifyApproval(publish.commentId, report.ticket, report.approvalText);
  for (approval of [
    linked.split("\n")[0], linked.split("\n\n").slice(0, 2).join("\n\n"),
    linked.replace("[KZO-900]", "[KZO-901]"), linked.replace("issue/KZO-900", "issue/KZO-901"),
    linked.replace("kzokv/issue", "someone/issue"), linked.replace("linear.app/", "linear.app.example/"),
    linked.replace(issueUrl, issueUrl + "?redirect=elsewhere"), linked.replace("v100)", "v101)"),
    linked.replace(`[${runUrl}]`, `[${otherRun}]`), linked.replace(`<${runUrl}>`, `<${otherRun}>`),
    linked.replace(`<${runUrl}>`, "<https://example.org/>"), linked.replace(linkedRun, linkedRun + linkedRun),
    linked.replace("v1.0.0", "v1.0.1"), linked.replace("revision 1", "revision 2"),
    linked.replace(sha, other), linked.replace("\n\n", "\n"),
    linked.replace(notes, notes + "!"), linked.replace("\nKZO-900", "\n" + linkedTicket),
    linked.replace("\n" + runUrl, "\n" + linkedRun), linked + "\n",
  ]) {
    await expect(verifyComment(), approval).rejects.toThrow(/approval/);
  }
  approval = linked;
  await verifyComment();
  await expect(services().verifyApproval(publish.commentId, "KZO-901", report.approvalText)).rejects.toThrow(/approval/);
  fault = "wrong-issue";
  await expect(verifyComment()).rejects.toThrow(/approval/);
  fault = "";
  await expect(run({ ...publish, commentId: "different" })).rejects.toThrow(/approval/);
  approver = "someone-else";
  await expect(run(publish)).rejects.toThrow(/approval/);
  expect(ledger().baseline()?.status).toBe("reserved");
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

// Sanitized shape of production attempt 50445473387/2 as rendered by gh 2.87.3.
function historicalAttempt() {
  const success = { status: "completed", conclusion: "success" };
  const info = { ...success, id: 501, run_attempt: 1, repository: { full_name: "kzokv/vakwen" },
    path: ".github/workflows/deploy.yml", event: "workflow_dispatch", head_branch: "main", head_sha: sha,
    run_started_at: "2026-12-19T05:06:59Z", updated_at: "2026-12-19T05:24:08Z" };
  const step = { ...success, name: "Run remote deploy", number: 9,
    started_at: "2026-12-19T05:08:00Z", completed_at: "2026-12-19T05:24:01Z" };
  const job = { ...success, name: "deploy / deploy", id: 700, run_id: 501, run_attempt: 1,
    url: "https://api.github.com/repos/kzokv/vakwen/actions/jobs/700", steps: [step],
    started_at: "2026-12-19T05:07:17Z", completed_at: "2026-12-19T05:24:07Z" };
  const jobs = { total_count: 1, jobs: [job] };
  const log = "validate-branch\tUNKNOWN STEP\t2026-12-19T05:07:08.2787450Z   SHA: " + other + "\n" +
    summary().replaceAll("Run remote deploy", "UNKNOWN STEP")
      .replaceAll("2026-01-01T12:00:00Z [12:00:00]", "2026-12-19T05:23:02.4055598Z [05:23:03]");
  return { info, jobs, job, step, log };
}

function historicalCli(data: ReturnType<typeof historicalAttempt>) {
  return (...args: string[]) => {
    const base = "repos/kzokv/vakwen/actions/runs/501/attempts/1";
    if (args[0] === "api" && args[1] === base) return JSON.stringify(data.info);
    if (args[0] === "api" && args[1] === base + "/jobs") return JSON.stringify(data.jobs);
    expect(args).toEqual(["run", "view", "501", "--repo", "kzokv/vakwen", "--attempt", "1", "--log"]);
    return data.log;
  };
}

it("historical attempt: require unique successful job, step and summary → reject ambiguous evidence", () => {
  const data = historicalAttempt();
  const read = () => successfulAttempt(runUrl, historicalCli(data)).sha;
  expect(read()).toBe(sha);
  for (const [target, patches] of [
    [data.info, [{ repository: { full_name: "other/repo" } }, { run_attempt: 2 }, { conclusion: "failure" },
      { head_sha: other }, { run_started_at: data.step.started_at }]],
    [data.jobs, [{ total_count: 2 }, { jobs: [], total_count: 0 }, { jobs: [data.job, data.job], total_count: 2 }]],
    [data.job, [{ id: 701 }, { run_id: 502 }, { run_attempt: 2 }, { status: "queued" }, { conclusion: "failure" },
      { steps: [] }, { steps: [data.step, data.step] }, { completed_at: data.step.started_at },
      { steps: [data.step, { ...data.step, name: "Cleanup", number: 10 }] }]],
    [data.step, [{ conclusion: "skipped" }, { status: "in_progress" }, { number: 0 }, { started_at: "" },
      { completed_at: "2026-12-19T05:23:02Z" }]],
  ] as const) {
    const original = { ...target };
    for (const patch of patches) {
      Object.assign(target, patch);
      expect(read, JSON.stringify(patch)).toThrow();
      Object.assign(target, original);
    }
  }
  const { log } = data;
  data.info.event = "workflow_run";
  data.info.head_sha = other;
  expect(read()).toBe(sha);
  const receipt = "VAKWEN_DEPLOYMENT " + sha + " 001_initial.sql api=healthy web=healthy";
  const loggedReceipt = "\ndeploy / deploy\tUNKNOWN STEP\t2026-12-19T05:23:04Z " + receipt;
  data.log = log + loggedReceipt;
  expect(successfulAttempt(runUrl, historicalCli(data)).observed).toMatchObject({ deployedSha: sha });
  for (const invalid of ["", log + loggedReceipt.replace("05:23:04", "05:24:02"),
    log + loggedReceipt + loggedReceipt, log + loggedReceipt.replace(sha, other),
    log + loggedReceipt.replace("api=healthy", "api=failed"),
    log.replace("deploy / deploy", "other"), log.replaceAll("UNKNOWN STEP", "unrelated"),
    log.replace("05:23:02", "05:07:59"), log.replace("05:23:02", "invalid"), log.replace("production", "dev"),
    log.replace("main", "dev"), log.replace(sha, sha.slice(0, 8)), log + "\n" + log,
    log + "\n" + summary(), log + log.slice(log.lastIndexOf("\n")).replace(sha, other)]) {
    data.log = invalid;
    expect(read).toThrow();
  }
});

it("production reader: reject replayed result → require a new challenge", () => {
  const reader = join(cwd, "reader");
  vi.stubEnv("VAKWEN_BASELINE_READER", reader);
  vi.stubEnv("VAKWEN_DEPLOYMENT_URL", runUrl);
  vi.stubEnv("PATH", cwd);
  const data = historicalAttempt();
  writeFileSync(join(cwd, "gh"), `#!/bin/sh
case "$2" in
  */jobs) echo '${JSON.stringify(data.jobs)}' ;;
  */attempts/1) echo '${JSON.stringify(data.info)}' ;;
  *) echo '${data.log}' ;;
esac`, { mode: 0o755 });
  writeFileSync(reader, `#!/bin/sh\nprintf '{"challenge":"%s","apiSha":"${sha}","webSha":"${sha}"}' "$1"\n`, { mode: 0o755 });
  expect(baselineServices().readEvidence()).toEqual(evidence());
  writeFileSync(reader, `#!/bin/sh\nprintf '{"challenge":"%s","apiSha":"${sha}","webSha":"${other}"}' "$1"\n`);
  expect(() => baselineServices().readEvidence()).toThrow(/Production revision mismatch/);
  writeFileSync(reader, '#!/bin/sh\necho \'{"challenge":"old","evidence":{}}\'\n');
  expect(() => baselineServices().readEvidence()).toThrow();
});

function summary() {
  return ["== Deploy complete ==", "Environment: production", "Tag: latest", "Branch: main", "SHA: " + sha]
    .map(line => "deploy / deploy\tRun remote deploy\t2026-01-01T12:00:00Z [12:00:00] " + line).join("\n");
}

it("deployment summary: reject ambiguous or incomplete logs → no inferred SHA", () => {
  const data = historicalAttempt();
  const read = (log: string) => successfulAttempt(runUrl, historicalCli({ ...data, log })).sha;
  expect(read(summary())).toBe(sha);
  for (const log of ["", summary().replace("production", "dev"), summary() + "\n" + summary(),
    summary().replace(sha, sha.slice(0, 8)), summary().replace("main", "dev")]) {
    expect(() => read(log)).toThrow();
  }
});

it.each(["plain", "linked"])("%s comment withdrawn after initial check: stop at final gate → no tag or pending publication", async format => {
  approval = (await run(prepare)).approvalText;
  if (format === "linked") approval = approval.replace("KZO-900", linkedTicket).replace(runUrl, linkedRun);
  fault = "revoke";
  await expect(run(publish)).rejects.toThrow(/approval/);
  expect(ledger().baseline()?.status).toBe("approved");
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
  const data = historicalAttempt();
  const cli = historicalCli(data);
  data.step.conclusion = "failure";
  await expect(verify("v1.0.0", cwd, cli)).rejects.toThrow();
  data.step.conclusion = "success";
  for (const version of ["v1.0.0", undefined]) {
    expect(await verify(version, cwd, cli)).toMatchObject({ version: "v1.0.0", sha, url: release?.html_url });
  }
  release = { ...release, name: "Vakwen v1.0.0" };
  await expect(verify("v1.0.0", cwd, cli)).rejects.toThrow(/conflicting GitHub Release/);
  expect(publications).toBe(1);
  expect(server("show-ref")).toEqual(before);
});
