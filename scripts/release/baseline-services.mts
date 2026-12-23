import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { baselineEvidence } from "./ledger.mts";

// One client-assigned Linear issue ID for this one-time operation, including
// concurrent preparations and retries after an ambiguous create response.
const issueId = "2d7db6d6-f0c9-4126-90b8-258e6e35af99";
const title = "Vakwen Release v1.0.0";
const ticketSchema = z.object({
  id: z.literal(issueId), identifier: z.string().regex(/^KZO-[1-9]\d*$/),
  description: z.string(), archivedAt: z.null().optional(),
});
const releases = "https://api.github.com/repos/kzokv/vakwen/releases";

function setting(name: string) {
  const value = process.env[name]?.trim();
  if (!value) throw Error("Missing " + name);
  return value;
}

async function linear(query: string, variables: object) {
  const response = await fetch("https://api.linear.app/graphql", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: setting("LINEAR_RELEASE_TOKEN"), "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!response.ok) throw Error("Linear request failed " + response.status);
  const result = await response.json();
  if (!result.data || result.errors) throw Error("Linear rejected the baseline request");
  return result.data;
}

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
  const match = /^https:\/\/github\.com\/kzokv\/vakwen\/actions\/runs\/([1-9]\d*)\/attempts\/([1-9]\d*)$/.exec(deployment);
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

    async ticket(create: boolean) {
      const team = setting("LINEAR_RELEASE_TEAM_ID");
      const data = await linear(`query Baseline($team: ID!, $id: ID!) {
        issues(includeArchived: true, filter: {team: {id: {eq: $team}}, id: {eq: $id}}) {
          nodes { id identifier description archivedAt }
        }
      }`, { team, id: issueId });
      const [existing] = z.array(ticketSchema).max(1).parse(data.issues.nodes);
      if (existing) return existing;
      if (!create) throw Error("Missing baseline ticket");
      const { issueCreate } = await linear(`mutation Create($input: IssueCreateInput!) {
        issueCreate(input: $input) { success issue { id identifier description archivedAt } }
      }`, { input: { teamId: team, id: issueId, title, description: "Awaiting verified production evidence." } });
      if (!issueCreate.success) throw Error("Baseline ticket creation failed");
      return ticketSchema.parse(issueCreate.issue);
    },

    async update(description: string) {
      const { issueUpdate } = await linear(`mutation Update($id: String!, $input: IssueUpdateInput!) {
        issueUpdate(id: $id, input: $input) { success }
      }`, { id: issueId, input: { description } });
      if (!issueUpdate.success) throw Error("Baseline ticket update failed");
    },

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
