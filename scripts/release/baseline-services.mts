import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { linear, releaseTicket, setting } from "./linear.mts";
import { z } from "zod";
import { baselineEvidence, deploymentAttempt } from "./ledger.mts";

// One client-assigned Linear issue ID for this one-time operation, including
// concurrent preparations and retries after an ambiguous create response.
const issueId = "2d7db6d6-f0c9-4126-90b8-258e6e35af99";
const title = "Vakwen Release v1.0.0";
const releases = "https://api.github.com/repos/kzokv/vakwen/releases";

async function github(body?: object) {
  const response = await fetch(body ? releases : releases + "/tags/v1.0.0", {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + setting("GITHUB_TOKEN"), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!body && response.status === 404) return null;
  if (!response.ok) throw Error("GitHub release request failed " + response.status);
  return z.object({
    tag_name: z.literal("v1.0.0"), draft: z.literal(false), prerelease: z.literal(false),
    html_url: z.literal("https://github.com/kzokv/vakwen/releases/tag/v1.0.0"), body: z.string(),
  }).parse(await response.json());
}

// A workflow_run wrapper's own SHA can differ from the SHA passed to deploy.sh.
// Use the successful remote step's final summary, never its input or the latest tag.
export function deployedCommit(log: string) {
  const lines = log.split(/\r?\n/).filter(line => line.includes("\tRun remote deploy\t"))
    .map(line => line.slice(line.lastIndexOf("\t") + 1).replace(/^.*?\[\d{2}:\d{2}:\d{2}\] /, "").trim());
  const summaries = lines.filter(line => line === "== Deploy complete ==");
  const start = lines.indexOf("== Deploy complete ==");
  const sha = lines[start + 4]?.match(/^SHA:\s+([0-9a-f]{40})$/)?.[1];
  if (summaries.length !== 1 || !/^Environment:\s+production$/.test(lines[start + 1]) ||
      !/^Tag:\s+/.test(lines[start + 2]) || !/^Branch:\s+main$/.test(lines[start + 3]) || !sha) {
    throw Error("Missing or ambiguous production deployment summary");
  }
  return sha;
}

function gh(...args: string[]) {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: setting("GITHUB_TOKEN"),
      GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  });
}

function readEvidence(): unknown {
  const deployment = setting("VAKWEN_DEPLOYMENT_URL");
  const match = deploymentAttempt.exec(deployment);
  if (!match) throw Error("Pin the production workflow run and attempt");
  const [, run, attempt] = match;
  const metadata = JSON.parse(gh("api", `repos/kzokv/vakwen/actions/runs/${run}/attempts/${attempt}`));
  if (String(metadata.id) !== run || String(metadata.run_attempt) !== attempt ||
      metadata.path !== ".github/workflows/deploy.yml" || metadata.status !== "completed" ||
      metadata.conclusion !== "success") throw Error("Expected successful production workflow attempt");
  const deployedSha = deployedCommit(gh("run", "view", run, "--repo", "kzokv/vakwen", "--attempt", attempt, "--log"));
  // Sample the running services last, immediately before returning to the tag writer.
  const reader = setting("VAKWEN_BASELINE_READER");
  if (!isAbsolute(reader)) throw Error("Expected an absolute evidence reader path");
  const challenge = randomUUID();
  const output = execFileSync(reader, [challenge], {
    encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
  });
  const snapshot = z.strictObject({
    challenge: z.literal(challenge), apiSha: z.string(), webSha: z.string(),
  }).parse(JSON.parse(output));
  return baselineEvidence.parse({
    environment: "production", deployment, conclusion: metadata.conclusion, deployedSha,
    apiSha: snapshot.apiSha, webSha: snapshot.webSha,
  });
}

export function baselineServices() {
  return {
    readEvidence,

    ...releaseTicket(issueId, title, "Awaiting verified production evidence."),

    async verifyApproval(id: string, ticket: string, expected: string) {
      const { comment } = await linear(`query Approval($id: String!) {
        comment(id: $id) { id body user { id } issue { identifier } }
      }`, { id });
      if (comment?.id !== id || comment.issue?.identifier !== ticket ||
          comment.user?.id !== setting("LINEAR_MAINTAINER_ID") || comment.body !== expected) {
        throw Error("Missing or mismatched maintainer approval");
      }
    },

    findRelease: () => github(),
    createRelease: (sha: string, notes: string) => github({
      tag_name: "v1.0.0", target_commitish: sha, name: title, body: notes,
      draft: false, prerelease: false, make_latest: "false",
    }),
  };
}
