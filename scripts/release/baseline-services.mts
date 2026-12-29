import { baselineReleaseName, deployedCommit, gh, githubRelease } from "./github-release.mts";
export { deployedCommit } from "./github-release.mts";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { linear, releaseTicket, setting } from "./linear.mts";
import { z } from "zod";
import { baselineEvidence, deploymentAttempt } from "./ledger.mts";

// One client-assigned Linear issue ID for this one-time operation, including
// concurrent preparations and retries after an ambiguous create response.
const issueId = "2d7db6d6-f0c9-4126-90b8-258e6e35af99";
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

    ...releaseTicket(issueId, baselineReleaseName, "Awaiting verified production evidence."),

    async verifyApproval(id: string, ticket: string, expected: string) {
      const { comment } = await linear(`query Approval($id: String!) {
        comment(id: $id) { id body user { id } issue { identifier } }
      }`, { id });
      if (comment?.id !== id || comment.issue?.identifier !== ticket ||
          comment.user?.id !== setting("LINEAR_MAINTAINER_ID") || comment.body !== expected) {
        throw Error("Missing or mismatched maintainer approval");
      }
    },

    findRelease: () => githubRelease("v1.0.0"),
    createRelease: (sha: string, notes: string) => githubRelease("v1.0.0", {
      tag_name: "v1.0.0", target_commitish: sha, name: baselineReleaseName, body: notes,
      draft: false, prerelease: false, make_latest: "false",
    }),
  };
}
