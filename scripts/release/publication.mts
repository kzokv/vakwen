import { setTimeout as delay } from "node:timers/promises";
import { transient } from "./retry.mts";
import { successfulAttempt, verifyDeployment } from "./deployment-evidence.mts";
import { baselineReleaseName, gh, githubRelease } from "./github-release.mts";
import { openHistory } from "./history.mts";
import { deploymentAttempt, type Manifest } from "./ledger.mts";
import { normalizeLinearLinks, releaseTicket } from "./linear.mts";

const repo = "https://github.com/kzokv/vakwen";
const issue = (id: string) => `[${id}](https://linear.app/kzokv/issue/${id})`;

function publication(history: ReturnType<typeof openHistory>, record: Manifest) {
  // Pin the first confirmation, even after later acknowledgments and deployments.
  const { head, ledger } = history.inspect();
  const { sha, version, ticket, deployment, notes, work, promotion } = record;
  const index = ledger.entries.findIndex(({ request }) => request.op === "confirm" && request.sha === sha);
  if (!head || index < 0) throw Error("Missing confirmed manifest");
  const commits = history.commits(head);
  if (commits.length !== ledger.entries.length) throw Error("Ambiguous release history");
  const manifest = `${repo}/blob/${commits[index]}/history.json`;
  const url = `${repo}/releases/tag/${version}`;
  const body = promotion ? [
    notes, "## Release evidence", `[Commit ${sha}](${repo}/commit/${sha}) · [Manifest](${manifest}) · [Deployment](${deployment})`,
    `[PR #${promotion.pull}](${repo}/pull/${promotion.pull}) · Release ticket ${issue(ticket)}`,
    "Work tickets — " + work.map(issue).join(", "),
  ].join("\n\n") : notes;
  return { name: record.baseline ? baselineReleaseName : "Vakwen " + version, body,
    report: { version, sha, ticket, deployment, manifest, url } };
}

async function ensureRelease(expected: ReturnType<typeof publication>, writer?: ReturnType<typeof openHistory>) {
  const { name, body, report: { version, sha } } = expected;
  let release = await githubRelease(version);
  if (!release && writer) {
    const latest = writer.read().confirmed.at(-1)?.sha === sha;
    await githubRelease(version, { name, body, tag_name: version, target_commitish: sha,
      draft: false, prerelease: false, make_latest: latest ? "true" : "false" });
    release = await githubRelease(version);
  }
  if (!release || release.name !== name || release.body !== body) throw Error("Missing or conflicting GitHub Release " + version);
}

type Progress = {
  stage: string;
  identity: string;
  recovery: boolean;
  recordFailure?: (message: string) => Promise<void>;
};
type Options = { recovery?: boolean; wait?: (ms: number) => Promise<void> };

export async function publish(deployment: string, cwd?: string, cli = gh, options: Options = {}) {
  if (!deploymentAttempt.test(deployment)) throw Error("Expected a pinned production deployment attempt");
  for (let attempt = 1; ; attempt++) {
    const progress: Progress = {
      stage: "Deployment verification", identity: "", recovery: !!options.recovery || attempt > 1,
    };
    try {
      return await reconcile(deployment, cwd, cli, progress);
    } catch (error) {
      if (!transient(error)) throw error;
      if (attempt === 3) {
        const failure = progress.stage + " failed after 3 attempts.";
        const alert = failure + " " + progress.identity + "Check " + deployment +
          " and release-history. Run publication recovery only. Do not redeploy.";
        try {
          await progress.recordFailure?.(failure);
        } catch {
          throw Error(alert + " Could not record the failure. Inspect the original Linear ticket.");
        }
        throw Error(alert);
      }
      await (options.wait ?? delay)(attempt * 2000);
    }
  }
}

async function reconcile(deployment: string, cwd: string | undefined, cli: typeof gh, progress: Progress) {
  const history = openHistory("origin", cwd);
  const { record, evidence } = verifyDeployment(history, deployment, cli);
  const { sha, ticket, revision, promotion } = record;
  if (!promotion) throw Error("Missing promotion");
  progress.identity = ticket + " " + record.version + " " + sha + ". ";
  progress.stage = "Confirmation and tag";
  if (record.status === "confirmed") progress.recovery = true;
  const confirmed = record.status === "confirmed" ? record : await history.write({
    op: "confirm", ticket, revision, sha, deployment, evidence, outcome: "success",
  });
  if (confirmed.status !== "confirmed" || !confirmed.evidence) throw Error("Missing production confirmation");
  if (confirmed.publication === "pending" && confirmed.deployment !== deployment) {
    const first = verifyDeployment(history, confirmed.deployment, cli);
    if (first.record.sha !== sha) throw Error("First deployment differs from retry");
  }
  const expected = publication(history, confirmed);
  if (confirmed.publication === "pending") {
    progress.recordFailure = failure => synchronizeTicket(promotion.issueId, expected.report, { failure });
  }
  progress.stage = "GitHub publication";
  await ensureRelease(expected, confirmed.publication === "pending" ? history : undefined);
  progress.stage = "Publication acknowledgment";
  if (confirmed.publication === "pending") await history.write({ op: "publish", sha });
  delete progress.recordFailure;
  progress.stage = "Linear synchronization";

  await synchronizeTicket(promotion.issueId, expected.report, progress.recovery ? "recovered" : "published");
  return expected.report;
}

async function synchronizeTicket(issueId: string, report: ReturnType<typeof publication>["report"],
  status: "published" | "recovered" | { failure: string }) {
  const tracker = releaseTicket(issueId, "", "");
  const linear = await tracker.ticket(false);
  const { url, manifest, deployment, version, ticket } = report;
  if (linear.identifier !== ticket) throw Error("Conflicting Linear release ticket");
  const links = new Map([["Vakwen " + version, url], ["Manifest", manifest], ["Deployment", deployment]]);
  const evidence = normalizeLinearLinks(linear.description);
  for (const [, label, target] of evidence.matchAll(/\[(Vakwen v\d+\.\d+\.\d+|Manifest|Deployment)\]\(([^)]*)\)/g)) {
    if (links.get(label) !== target) throw Error("Conflicting Linear publication evidence");
  }
  if (typeof status === "object") {
    const note = `${status.failure} Inspect ${version} at ${report.sha} before recovery. [Deployment](${deployment})`;
    if (!evidence.includes(note)) await tracker.update(linear.description + "\n\n" + note);
    return;
  }
  const existing = new Set(linear.description.match(/https?:\/\/[^\s)>\]]+/g));
  const missing = [...links]
    .filter(([, link]) => !existing.has(link))
    .map(([label, link]) => `[${label}](${link})`);
  if (!missing.length) return;
  const note = status === "recovered" ? "Publication recovered from the verified deployment. " : "";
  await tracker.update(linear.description + "\n\n" + note + missing.join(" · "));
}

export async function verify(version?: string, cwd?: string, cli = gh) {
  const history = openHistory("origin", cwd);
  const records = history.read().confirmed;
  const record = version === undefined ? records.at(-1) : records.find(r => r.version === version);
  if (!record) throw Error("Missing confirmed release");
  if (record.baseline) {
    if (successfulAttempt(record.deployment, cli).sha !== record.sha || history.tree(record.sha) !== record.tree) {
      throw Error("Baseline deployment mismatch");
    }
  } else {
    const checked = verifyDeployment(history, record.deployment, cli);
    if (checked.record.sha !== record.sha) throw Error("Manifest deployment mismatch");
  }
  const expected = publication(history, record);
  await ensureRelease(expected);
  if (record.publication !== "published") throw Error("Publication acknowledgment pending");
  return expected.report;
}

if (import.meta.main) {
  try {
    const [op, target] = process.argv.slice(2);
    if (!/^(?:git@github\.com:|https:\/\/github\.com\/)kzokv\/vakwen(?:\.git)?$/.test(openHistory("origin").remote)) {
      throw Error("Expected the Vakwen origin");
    }
    if (op !== "verify" && !((op === "publish" || op === "recover") && target)) {
      throw Error("Expected verify [version] or publish/recover <attempt URL>");
    }
    const report = op === "verify" ? await verify(target) : await publish(target, undefined, gh, { recovery: op === "recover" });
    console.log(JSON.stringify(report, null, 2));
  } catch (error) {
    console.error(error instanceof Error && !("status" in error) ? error.message : "Cannot verify Git or Actions evidence");
    process.exitCode = 1;
  }
}
