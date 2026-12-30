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

export function gh(...args: string[]) {
  return execFileSync("gh", args, {
    encoding: "utf8", timeout: 60000, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GH_TOKEN: setting("GITHUB_TOKEN"),
      GH_HOST: "github.com", GH_PROMPT_DISABLED: "1", NO_COLOR: "1" },
  });
}
