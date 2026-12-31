import { transient } from "./retry.mts";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { command, Ledger } from "./ledger.mts";
import { versionPattern } from "./versions.mts";

const maxBytes = 16 * 1024 * 1024;
const branch = "refs/heads/release-history";
function runGit(args: string[], input?: string, cwd?: string) {
  return execFileSync("git", args, {
    cwd, input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: maxBytes,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" },
  }).trimEnd();
}

function snapshot(remote: string, git: typeof runGit) {
  const tags = new Map<string, string>();
  let head: string | undefined;
  const refs = git(["ls-remote", remote, branch, "refs/tags/v*"]);
  for (const line of refs.split("\n").filter(Boolean)) {
    const [oid, ref] = line.split("\t");
    if (ref === branch) head = oid;
    else {
      const name = ref.slice("refs/tags/".length).replace(/\^\{\}$/, "");
      if (versionPattern.test(name)) tags.set(name, oid);
    }
  }
  if (head) {
    git(["fetch", "--quiet", "--no-tags", "--no-write-fetch-head", remote, head]);
    if (git(["ls-tree", "--name-only", head]) !== "history.json") throw Error("Unexpected history tree");
  }
  const ledger = head ? Ledger.read(git(["show", head + ":history.json"])) : new Ledger();
  for (const record of ledger.confirmed) {
    if (tags.get(record.version) !== record.sha) throw Error("Missing or conflicting tag " + record.version);
    tags.delete(record.version);
  }
  if (tags.size) throw Error("Unmatched release tag " + [...tags.keys()].join(", "));
  return { head, ledger };
}

type BaselineCheck = (evidence: unknown) => Promise<void>;

export function openHistory(name: string, cwd?: string, beforeTag?: BaselineCheck) {
  if (!/^[a-zA-Z0-9][\w.-]*$/.test(name)) throw Error("Specify one configured Git remote");
  const git = (args: string[], input?: string) => runGit(args, input, cwd);
  const remote = git(["remote", "get-url", "--push", "--all", name]);
  if (!remote || remote.startsWith("-") || remote.includes("\n")) throw Error("Need a single push URL");
  return {
    remote,
    inspect: () => snapshot(remote, git),
    read: () => snapshot(remote, git).ledger,
    commits: (head: string) => git(["rev-list", "--first-parent", "--reverse", head]).split("\n"),
    migration: (sha: string) => git(["ls-tree", "--name-only", sha + ":db/migrations"]).split("\n")
      .filter(name => /^[0-9]{3}_[\w.-]+\.sql$/.test(name)).sort().at(-1),
    tree: (sha: string) => git(["rev-parse", sha + "^{tree}"]),
    write: (value: unknown) => store(remote, git, command.parse(value), beforeTag),
  };
}

async function store(remote: string, git: typeof runGit, request: ReturnType<typeof command.parse>, beforeTag?: BaselineCheck) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { head, ledger } = snapshot(remote, git);
    const { record, changed } = ledger.apply(request);
    if (!changed) return record;
    if (record.version === "v1.0.0" && !beforeTag) {
      throw Error("Use the baseline command for v1.0.0 writes");
    }
    if (request.op === "reserve" && git(["cat-file", "-t", request.tree]) !== "tree") {
      throw Error("Invalid reviewed tree");
    }
    if (request.op === "approve") {
      if (git(["cat-file", "-t", request.sha]) !== "commit" ||
          git(["rev-parse", request.sha + "^{tree}"]) !== record.tree) throw Error("Reviewed tree mismatch");
    }

    // Build a separate root history without touching the index or application branches.
    const journal = JSON.stringify(ledger.entries, null, 2) + "\n";
    if (Buffer.byteLength(journal) > maxBytes) throw Error("Release history exceeds the reader limit");
    const blob = git(["hash-object", "-w", "--stdin"], journal);
    const tree = git(["mktree"], "100644 blob " + blob + "\thistory.json\n");
    const commit = git(["commit-tree", tree, ...(head ? ["-p", head] : []),
      "-m", request.op + " " + record.version + " " + record.ticket]);
    const refs = [commit + ":" + branch];
    if (request.op === "confirm") refs.push(request.sha + ":refs/tags/" + record.version);
    if (request.op === "confirm" && record.version === "v1.0.0") await beforeTag?.(record.baseline);
    try {
      // Concurrent proposals share a parent. Only one can fast-forward the remote.
      git(["push", "--atomic", "--no-follow-tags", remote, ...refs]);
      return record;
    } catch (error) {
      if (snapshot(remote, git).head === head) {
        if (transient(error)) throw error;
        throw Error("Atomic history write rejected. Check permissions and retry.");
      }
      // Another writer won, or the push succeeded and its acknowledgement was lost.
    }
  }
  throw Error("Concurrent release history updates. Retry the same request.");
}

function main() {
  const [mode, name] = process.argv.slice(2);
  const json = readFileSync(0, "utf8");
  if (mode === "review") return Ledger.read(json).projection();
  if (mode === "store" && name) return openHistory(name).write(JSON.parse(json));
  throw Error("Use review or store <remote> with JSON on stdin");
}

if (import.meta.main) try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  console.error(error instanceof Error && !("status" in error) ? error.message : "Git history operation failed");
  process.exitCode = 1;
}
