import { execFileSync } from "node:child_process";
import { z } from "zod";
import { successfulAttempt } from "./deployment-evidence.mts";
import { Ledger } from "./ledger.mts";
import { versionPattern } from "./versions.mts";

const repo = "repos/kzokv/vakwen";
const url = "https://github.com/kzokv/vakwen";
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const commit = z.object({ sha, commit: z.object({ tree: z.object({ sha }) }) });
const refs = z.array(z.object({ ref: z.string(), object: z.object({ sha }) }));
const tagPages = z.array(z.array(z.object({ name: z.string(), commit: z.object({ sha }) }))).min(1);

// Use the local GitHub CLI login. No release credentials or checkout updates.
function readGitHub(...args: string[]) {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  });
}

// Resolve live refs even when the local workspace is on an unrelated branch.
export function weekly(cwd?: string, cli = readGitHub) {
  const get = (path: string, ...args: string[]) => JSON.parse(cli("api", repo + path, ...args));
  const dev = commit.parse(get("/commits/dev"));
  const candidate = dev.sha;
  const head = refs.parse(get("/git/matching-refs/heads/release-history"))
    .find(item => item.ref === "refs/heads/release-history")?.object.sha;
  const ledger = head ? Ledger.read(cli("api", repo + "/contents/history.json?ref=" + head,
    "--header", "Accept: application/vnd.github.raw+json")) : new Ledger();
  const tags = tagPages.parse(get("/tags?per_page=100", "--paginate", "--slurp")).flat()
    .filter(tag => versionPattern.test(tag.name));
  const versions = new Map(tags.map(tag => [tag.name, tag.commit.sha]));
  if (versions.size !== tags.length || tags.length !== ledger.confirmed.length) throw Error("Conflicting release tags");
  for (const record of ledger.confirmed) {
    const deployed = commit.parse(get("/commits/" + record.sha));
    if (versions.get(record.version) !== record.sha || deployed.sha !== record.sha ||
        deployed.commit.tree.sha !== record.tree) throw Error("Conflicting tag or tree");
    if (successfulAttempt(record.deployment, cli).sha !== record.sha) throw Error("Conflicting deployment " + record.version);
  }

  const history = ledger.projection();
  const baseline = history.confirmed.at(-1);
  if (!baseline) return { candidate, status: "missing baseline", next: "Separate baseline approval required" };
  // Only verified tree equality suppresses a scheduled review, including merge-only commits.
  if (dev.commit.tree.sha === ledger.confirmed.at(-1)?.tree) return null;

  const stats = execFileSync("git", ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--numstat", "-z",
    baseline.sha, candidate, "--"], { cwd, encoding: "utf8", stdio: "pipe",
    env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1" } });
  if (stats.split("\0").some(entry => entry.startsWith("-\t-\t"))) throw Error("Binary change requires manual review");
  const context = { candidate, head, history, baseline };
  const ci = get("/actions/workflows/ci.yml/runs?event=push&branch=dev&head_sha=" + candidate).workflow_runs[0];
  if (!ci || ci.head_sha !== candidate || ci.event !== "push" || ci.head_branch !== "dev" ||
      ci.status !== "completed" || ci.conclusion !== "success" || !Number.isSafeInteger(ci.id)) {
    return { ...context, status: "blocked", reason: "Missing successful exact dev CI" };
  }
  const tests = { sha: candidate, conclusion: "success", run: url + "/actions/runs/" + ci.id };
  return { ...context, status: "review required", tests };
}

if (import.meta.main) {
  try {
    const result = weekly();
    if (result) console.log(JSON.stringify(result, null, 2));
  } catch {
    console.error("Review blocked. Check GitHub access, history, tags, deployment logs and local Git objects. Inspect binary changes manually.");
    process.exitCode = 1;
  }
}
