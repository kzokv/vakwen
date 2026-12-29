import { requestFailure } from "./retry.mts";
import { execFileSync } from "node:child_process";
import { z } from "zod";
import { setting } from "./linear.mts";

export const baselineReleaseName = "Vakwen Release v1.0.0";
const releases = "https://api.github.com/repos/kzokv/vakwen/releases";

export async function githubRelease(version: string, body?: object) {
  const response = await fetch(body ? releases : releases + "/tags/" + version, {
    method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + setting("GITHUB_TOKEN"), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!body && response.status === 404) return null;
  if (!response.ok) throw requestFailure("GitHub release", response.status);
  return z.object({
    tag_name: z.literal(version), draft: z.literal(false), prerelease: z.literal(false),
    html_url: z.literal("https://github.com/kzokv/vakwen/releases/tag/" + version), body: z.string(), name: z.string().optional(),
  }).parse(await response.json());
}

export function remoteDeployLines(log: string) {
  return log.split(/\r?\n/).filter(line => line.includes("\tRun remote deploy\t"))
    .map(line => line.slice(line.lastIndexOf("\t") + 1)
      .replace(/^\d{4}-\S+ /, "").replace(/^\[\d{2}:\d{2}:\d{2}\] /, "").trim());
}

// The workflow_run wrapper SHA can differ from the actual deployed SHA.
export function deployedCommit(log: string) {
  const lines = remoteDeployLines(log);
  const summaries = lines.filter(line => line === "== Deploy complete ==");
  const start = lines.indexOf("== Deploy complete ==");
  const sha = lines[start + 4]?.match(/^SHA:\s+([0-9a-f]{40})$/)?.[1];
  if (summaries.length !== 1 || !/^Environment:\s+production$/.test(lines[start + 1]) ||
      !/^Tag:\s+/.test(lines[start + 2]) || !/^Branch:\s+main$/.test(lines[start + 3]) || !sha) {
    throw Error("Missing or ambiguous production deployment summary");
  }
  return sha;
}

export function gh(...args: string[]) {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: setting("GITHUB_TOKEN"),
      GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  });
}
