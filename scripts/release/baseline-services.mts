import { baselineReleaseName, gh, githubRelease } from "./github-release.mts";
import { successfulAttempt } from "./deployment-evidence.mts";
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
  const { sha: deployedSha } = successfulAttempt(deployment, gh);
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
    environment: "production", deployment, conclusion: "success", deployedSha,
    apiSha: snapshot.apiSha, webSha: snapshot.webSha,
  });
}

function linkForms(label: string, url: string) {
  return [`[${label}](${url})`, `[${label}](<${url}>)`];
}

function matchesApproval(body: unknown, expected: string, ticket: string, issueUrl: string) {
  if (body === expected) return true;
  // Render only the two fields Linear auto-links. Never strip Markdown from a
  // submitted comment or interpret links inside the reserved release notes.
  const [header, deployment, ...notes] = expected.split("\n\n");
  if (!deploymentAttempt.test(deployment) || !notes.length) return false;
  const shortUrl = `https://linear.app/kzokv/issue/${ticket}`;
  const labels = [ticket, ...linkForms(ticket, shortUrl)];
  if (issueUrl?.startsWith(shortUrl + "/") && /^[a-z0-9-]+$/.test(issueUrl.slice(shortUrl.length + 1))) {
    labels.push(...linkForms(ticket, issueUrl));
  }
  const attempts = [deployment, ...linkForms(deployment, deployment)];
  return labels.some(label => attempts.some(attempt =>
    body === [header.replace(ticket, label), attempt, ...notes].join("\n\n")));
}

export function baselineServices() {
  return {
    readEvidence,

    ...releaseTicket(issueId, baselineReleaseName, "Awaiting verified production evidence."),

    async verifyApproval(id: string, ticket: string, expected: string) {
      const { comment } = await linear(`query Approval($id: String!) {
        comment(id: $id) { id body user { id } issue { id identifier url } }
      }`, { id });
      if (comment?.id !== id || comment.issue?.id !== issueId || comment.issue.identifier !== ticket ||
          comment.user?.id !== setting("LINEAR_MAINTAINER_ID") ||
          !matchesApproval(comment.body, expected, ticket, comment.issue.url)) {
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
