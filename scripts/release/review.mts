// Read-only boundary. The skill supplies snapshots from the history and evidence readers.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

type Deployment = {
  version: string;
  sha: string;
  deployment: string;
  publication: "pending" | "published";
};
type Change = {
  commits: string[];
  pr: number;
  tickets: string[];
  impact: string;
  reason: string;
  action: string;
};
type Input = {
  candidate: string;
  history: { complete: boolean; confirmed: Deployment[] };
  changes?: Change[];
  operations?: {
    tests?: { sha: string; conclusion: string; run: string };
    configuration?: string;
    migrations?: string;
    recalculation?: string;
    recovery?: string;
  };
  blockers?: string[];
};

function git(...args: string[]) {
  return execFileSync("git", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" },
  }).trimEnd();
}

const shaPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^v([1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const known = (value: unknown) => typeof value === "string" && !!value.trim()
  && !/^(unknown|unverified|unclear|pending|failed)\b/i.test(value.trim());

function lastDeployment(history: Input["history"]) {
  if (history?.complete !== true || !Array.isArray(history.confirmed)) {
    throw Error("Incomplete deployment history");
  }
  let latest: Deployment | undefined;
  const seen = new Set<string>();
  const tags = new Map<string, string>();
  const refs = git("for-each-ref", "--format=%(refname:strip=2) %(objectname) %(*objectname)", "refs/tags/v*");
  for (const line of refs.split("\n").filter(Boolean)) {
    const [name, object, peeled] = line.split(" ");
    tags.set(name, peeled || object);
  }
  for (const record of history.confirmed) {
    const version = versionPattern.exec(record.version)?.slice(1).map(Number);
    if (!version?.every(Number.isSafeInteger) || !shaPattern.test(record.sha)
        || !known(record.deployment) || !["pending", "published"].includes(record.publication)
        || seen.has(record.sha) || (latest && record.version.localeCompare(latest.version, "en", { numeric: true }) <= 0)) {
      throw Error("Incomplete or conflicting confirmed deployments");
    }
    seen.add(record.sha);
    const target = tags.get(record.version);
    if (target && target !== record.sha) throw Error("Conflicting tag " + record.version);
    if (!target && record.publication === "published") throw Error("Missing tag " + record.version);
    tags.delete(record.version);
    latest = record;
  }
  if ([...tags.keys()].some(name => versionPattern.test(name))) {
    throw Error("Incomplete deployment history for existing tags");
  }
  return latest;
}

function inventory(base: string, candidate: string) {
  if (!shaPattern.test(candidate) || git("rev-parse", "--is-shallow-repository") !== "false") {
    throw Error("Need full candidate SHA and complete Git history");
  }
  // A promotion merge on main can have the exact tree of its dev parent.
  const shared = git("merge-base", base, candidate);
  const divergent = shared !== base &&
    git("rev-parse", shared + "^{tree}") !== git("rev-parse", base + "^{tree}");
  const files = git("diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", base, candidate, "--")
    .split("\0").filter(Boolean);
  const log = git("log", "--reverse", "--topo-order", "--format=%H %s", base + ".." + candidate, "--");
  const commits = log ? log.split("\n").map(line => ({ sha: line.slice(0, 40), subject: line.slice(41) })) : [];
  return { files, commits, divergent };
}

const impacts = new Map([
  ["maintenance", 2], ["fix", 2], ["correction", 2],
  ["feature", 1], ["optional-method", 1],
  ["breaking-api", 0], ["breaking-mcp", 0], ["breaking-format", 0], ["methodology", 0],
]);

function assess(changes: Change[], commits: string[], version: string, blockers: string[]) {
  const uncovered = new Set(commits);
  let bump = 2;
  for (const change of changes) {
    const label = "PR #" + change.pr;
    if (!Number.isSafeInteger(change.pr) || change.pr < 1) blockers.push("Missing PR evidence");
    if (!Array.isArray(change.tickets) || !change.tickets.length ||
        !change.tickets.every(ticket => /^KZO-[1-9]\d*$/.test(ticket))) blockers.push(label + ": missing Linear evidence");
    if (!Array.isArray(change.commits) || !change.commits.length ||
        change.commits.some(sha => !commits.includes(sha))) blockers.push(label + ": unsupported commit claim");
    else change.commits.forEach(sha => uncovered.delete(sha));
    if (!known(change.reason) || !known(change.action)) blockers.push(label + ": unsupported impact or action");
    const rank = impacts.get(change.impact);
    if (rank === undefined) blockers.push(label + ": unclear compatibility or accounting rule");
    else bump = Math.min(bump, rank);
  }
  for (const sha of uncovered) blockers.push("Missing PR and Linear assessment for " + sha);
  if (blockers.length) return null;
  const parts = version.slice(1).split(".").map(BigInt);
  parts[bump] += 1n;
  return "v" + parts.map((part, i) => i > bump ? 0 : part).join(".");
}

function review({ history, candidate, changes = [], operations = {}, blockers = [] }: Input) {
  const baseline = lastDeployment(history);
  if (!baseline) return { status: "missing baseline", recommendation: null };
  const { files, commits, divergent } = inventory(baseline.sha, candidate);
  const scope = { baseline, candidate, files, commits };
  if (!files.length) return { ...scope, status: "no changes", recommendation: null };
  if (divergent) blockers.push("Candidate lacks deployed ancestry. Verify the proposed merge result.");
  const recommendation = assess(changes, commits.map(c => c.sha), baseline.version, blockers);
  const ci = operations.tests;
  if (ci?.sha !== candidate || ci.conclusion !== "success" ||
      !/^https:\/\/github\.com\/kzokv\/vakwen\/actions\/runs\/[1-9]\d*(?:\/attempts\/\d+)?$/.test(ci.run)) {
    blockers.push("Missing successful exact-candidate CI run for tests");
  }
  for (const key of ["configuration", "migrations", "recalculation", "recovery"] as const) {
    if (!known(operations[key])) blockers.push("Missing or unresolved evidence for " + key);
  }
  return { ...scope, status: blockers.length ? "blocked" : "ready", changes, operations, blockers, recommendation };
}

try {
  console.log(JSON.stringify(review(JSON.parse(readFileSync(0, "utf8"))), null, 2));
} catch (error) {
  const message = error instanceof Error && !("status" in error) ? error.message : "Missing or unrelated Git history";
  console.log(JSON.stringify({ status: "blocked", recommendation: null, blockers: [message] }));
}
