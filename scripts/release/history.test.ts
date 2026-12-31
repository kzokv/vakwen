import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { allocate } from "./versions.mts";

vi.setConfig({ testTimeout: 90000, hookTimeout: 30000 });
const cli = join(__dirname, "history.mts");
const statePath = "release-history:history.json";
let cwd: string;
let remote: string;
let sha: string;
const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const server = (...args: string[]) => git("--git-dir", remote, ...args);
function commit(text: string) {
  writeFileSync(join(cwd, "product"), text);
  git("add", "product");
  git("commit", "-qm", text);
  return git("rev-parse", "HEAD");
}
function run(command: object, dir = cwd) {
  // Rehearse the underlying store with simulated approval and evidence.
  // The public store CLI deliberately refuses all baseline writes.
  const client = `
    import { readFileSync } from "node:fs";
    const { openHistory } = await import(process.argv[1]);
    const value = JSON.parse(readFileSync(0, "utf8"));
    console.log(JSON.stringify(await openHistory("origin", undefined, async () => {}).write(value)));
  `;
  const child = promisify(execFile)(process.execPath, ["--input-type=module", "-e", client, cli], { cwd: dir });
  child.child.stdin!.end(JSON.stringify(command));
  return child.then(({ stdout }) => JSON.parse(stdout));
}
function reserve(ticket: string, base: string | null = "v1.0.0", impacts = ["maintenance"]) {
  return { op: "reserve", revision: 1, ticket, base, tree: git("rev-parse", "HEAD^{tree}"),
    impacts, notes: "Approved notes", work: ["KZO-10"] };
}
const approve = (version: string, ticket = "KZO-1") =>
  ({ op: "approve", revision: 1, ticket, version, base: version === "v1.0.0" ? null : "v1.0.0", sha, approval: "maintainer evidence" });
const confirm = (ticket = "KZO-1", outcome = "success") => ({ op: "confirm", ticket, revision: 1, sha, outcome, deployment: "run/" + sha });
async function baseline() {
  await run(reserve("KZO-1", null, []));
  await run(approve("v1.0.0"));
  await run(confirm());
}

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "vakwen-history-"));
  remote = join(cwd, "server.git");
  git("init", "-q", "-b", "main");
  git("init", "--bare", "-q", "-b", "main", remote);
  git("config", "user.name", "Release test");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgsign", "false");
  git("remote", "add", "origin", remote);
  sha = commit("baseline");
  git("push", "-q", "origin", "main", "HEAD:dev");
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

it("approved deployment: fail then retry → one immutable manifest and tag", async () => {
  const proposal = reserve("KZO-1", null, []);
  await run(proposal);
  await run(approve("v1.0.0"));
  await run(confirm("KZO-1", "failure"));
  expect(server("tag")).toBe("");
  expect((await run({ op: "lookup", sha })).status).toBe("approved");
  const result = await run(confirm());
  expect(result).toMatchObject({ ...withoutOp(proposal), status: "confirmed", publication: "pending",
    sha, version: "v1.0.0", approval: "maintainer evidence", deployment: "run/" + sha });
  const head = server("rev-parse", "release-history");
  expect(await run({ ...confirm(), deployment: "redeploy" })).toEqual(result);
  await run(proposal);
  await run(approve("v1.0.0"));
  expect(server("rev-parse", "release-history")).toBe(head);
  expect(server("rev-parse", "v1.0.0")).toBe(sha);
  await run({ op: "publish", sha });
  expect((await run({ op: "lookup", sha })).publication).toBe("published");
});
function withoutOp({ ticket, notes, tree, work }: ReturnType<typeof reserve>) {
  return { ticket, notes, tree, work };
}

it("two clones: race reservations → distinct versions, stale approval blocked after hotfix", async () => {
  await baseline();
  sha = commit("fix");
  git("push", "-q", "origin", "main");
  const clone = join(cwd, "other");
  git("clone", "-q", remote, clone);
  git("-C", clone, "config", "user.name", "Other");
  git("-C", clone, "config", "user.email", "other@example.invalid");
  const pair = await Promise.all([run(reserve("KZO-2")), run(reserve("KZO-3"), clone)]);
  pair.sort((a, b) => a.version.localeCompare(b.version));
  expect(pair.map(item => item.version)).toEqual(["v1.0.1", "v1.0.2"]);
  await run(approve(pair[0].version, pair[0].ticket));
  await run(confirm(pair[0].ticket));
  const stale = approve(pair[1].version, pair[1].ticket);
  await expect(run(stale)).rejects.toThrow(/stale/i);
  const newCandidate = commit("new review");
  await run({ ...reserve(pair[1].ticket, "v1.0.1"), revision: 2 });
  await expect(run({ ...stale, sha: newCandidate })).rejects.toThrow(/stale/i);
  const projection = JSON.parse(execFileSync(process.execPath, [cli, "review"], {
    cwd, input: server("show", statePath), encoding: "utf8",
  }));
  expect(projection.confirmed.at(-1)).toMatchObject({ version: "v1.0.1", sha, publication: "pending" });
});

it("atomic push: interrupted tag write → no partial confirmation, safe retry", async () => {
  await run(reserve("KZO-1", null, []));
  await run(approve("v1.0.0"));
  const before = server("show-ref");
  const hook = join(remote, "hooks/update");
  writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/tags/*) exit 1;; esac\n', { mode: 0o755 });
  await expect(run(confirm())).rejects.toThrow();
  expect(server("show-ref")).toBe(before);
  rmSync(hook);
  await run(confirm());
  expect(server("rev-parse", "main", "dev")).toBe(sha + "\n" + sha);
  expect(server("ls-tree", "--name-only", "release-history")).toBe("history.json");
  expect(git("branch", "--show-current")).toBe("main");
});

it("conflicting evidence: wrong tree or occupied tag → preserve original refs", async () => {
  await run(reserve("KZO-1", null, []));
  const other = commit("different");
  await expect(run({ ...approve("v1.0.0"), sha: other })).rejects.toThrow(/tree/i);
  await run(approve("v1.0.0"));
  git("push", "-q", "origin", other + ":refs/tags/v1.0.0");
  const before = server("show-ref");
  await expect(run(confirm())).rejects.toThrow(/tag/i);
  expect(server("show-ref")).toBe(before);
});

it("version selection: mixed financial and technical effects → enforce minimum and override rules", () => {
  for (const impact of ["breaking-api", "breaking-mcp", "breaking-format", "methodology"]) {
    expect(allocate("v1.2.0", ["maintenance", "optional-method", impact], [])).toBe("v2.0.0");
  }
  expect(allocate("v1.2.0", ["optional-method", "correction"], [])).toBe("v1.3.0");
  expect(allocate("v1.2.0", ["correction"], [])).toBe("v1.2.1");
  expect(allocate("v1.2.0", ["maintenance"], ["v1.3.0"])).toBe("v1.2.1");
  expect(allocate("v1.2.0", ["fix"], [], "v1.3.0")).toBe("v1.3.0");
  for (const override of ["1.3.0", "v1.03.0", "v1.2.0", "v1.2.1", "v1.3.0", "v3.0.0-rc"]) {
    expect(() => allocate("v1.2.0", ["feature"], ["v1.3.0"], override)).toThrow();
  }
  expect(() => allocate("v1.2.0", ["unclear"], [])).toThrow();
});

it("workflow triggers: history push → excluded from application CI and deployments", () => {
  for (const file of ["ci", "deploy", "deploy-dev"]) {
    const triggers = readFileSync(join(__dirname, "../../.github/workflows/" + file + ".yml"), "utf8")
      .split("\non:\n")[1].split("\n\n")[0];
    if (file === "ci") expect(triggers).toContain("push:\n    branches: [main, test/cloudflared-echo, dev, 'hotfix/**']");
    else {
      expect(triggers).not.toContain("push:");
      expect(triggers).toContain(file === "deploy" ? "branches: [main]" : "branches: [dev]");
    }
  }
});

it("pending v1.2.0: reserve hotfix alongside future feature → v1.2.1 and exact lookups", async () => {
  await baseline();
  sha = commit("new optional method");
  const pending = sha;
  const request = { ...reserve("KZO-2", "v1.0.0", ["optional-method"]), override: "v1.2.0" };
  const [first, retry] = await Promise.all([run(request), run(request)]);
  expect(first).toEqual(retry);
  await expect(run({ ...request, notes: "changed" })).rejects.toThrow(/different proposal/);
  await run(approve("v1.2.0", "KZO-2"));
  await run(confirm("KZO-2"));
  const feature = reserve("KZO-3", "v1.2.0", ["feature"]);
  await run(feature);
  const featureSha = git("commit-tree", feature.tree, "-p", pending, "-m", "feature");
  const approval = { ...approve("v1.3.0", "KZO-3"), base: feature.base, sha: featureSha };
  await run(approval);
  sha = commit("correction");
  const fix = await run(reserve("KZO-4", "v1.2.0", ["correction"]));
  expect(fix.version).toBe("v1.2.1");
  await run({ ...approve(fix.version, fix.ticket), base: "v1.2.0" });
  await run(confirm("KZO-4"));
  await expect(run(feature)).rejects.toThrow(/stale/i);
  await expect(run(approval)).rejects.toThrow(/stale/i);
  await run({ op: "publish", sha: pending });
  expect((await run({ op: "lookup", sha: pending })).version).toBe("v1.2.0");
  expect(await run({ op: "lookup", sha })).toMatchObject({ version: "v1.2.1", publication: "pending" });
  await expect(run({ op: "lookup", sha: "0".repeat(40) })).rejects.toThrow(/unknown release/i);
});

it("baseline correction: replace notes → require new approval even for identical SHA", async () => {
  const original = reserve("KZO-1", null, []);
  await run(original);
  await run(approve("v1.0.0"));
  const revised = { ...original, revision: 2, notes: "Corrected baseline notes" };
  expect((await run(revised)).status).toBe("reserved");
  await expect(run(original)).rejects.toThrow();
  await expect(run(approve("v1.0.0"))).rejects.toThrow();
  await expect(run(confirm())).rejects.toThrow();
  await run({ ...approve("v1.0.0"), revision: 2, approval: "fresh approval" });
  await expect(run(confirm())).rejects.toThrow();
  expect(await run({ ...confirm(), revision: 2 })).toMatchObject({
    version: "v1.0.0", notes: revised.notes, approval: "fresh approval",
  });
  await expect(run({ ...revised, revision: 3 })).rejects.toThrow();
});
