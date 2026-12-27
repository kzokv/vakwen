import { z } from "zod";
import { setting } from "./linear.mts";
import type { Review } from "./proposal.mts";

const repo = "/repos/kzokv/vakwen";
const pullSchema = z.object({
  number: z.number().int().positive(), state: z.literal("open"), draft: z.boolean(),
  auto_merge: z.null(), title: z.string(), body: z.string(),
  head: z.object({ ref: z.literal("dev"), sha: z.string(), repo: z.object({ full_name: z.literal("kzokv/vakwen") }) }),
  base: z.object({ ref: z.literal("main"), sha: z.string() }),
  labels: z.array(z.object({ name: z.string() })), assignees: z.array(z.object({ login: z.string() })),
});
export type Pull = z.infer<typeof pullSchema>;

async function github(path: string, method = "GET", input?: object) {
  const response = await fetch("https://api.github.com" + path, {
    method, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + setting("GITHUB_TOKEN"), "Content-Type": "application/json" },
    body: input && JSON.stringify(input),
  });
  if (!response.ok) throw Error(`GitHub ${method} ${path} failed (${response.status})`);
  return response.json();
}

export async function verifyCI(review: Review) {
  const match = /^https:\/\/github\.com\/kzokv\/vakwen\/actions\/runs\/(\d+)(?:\/attempts\/(\d+))?$/.exec(review.operations.tests.run);
  if (!match) throw Error("Missing CI link");
  const run = await github(repo + "/actions/runs/" + match[1]);
  if (run.head_sha !== review.candidate || run.head_branch !== "dev" || run.path !== ".github/workflows/ci.yml" ||
      run.event !== "push" || run.status !== "completed" || run.conclusion !== "success" ||
      (match[2] && String(run.run_attempt) !== match[2])) throw Error("Expected successful CI for the exact dev commit");
}

export async function findPull(review: Review, marker: string): Promise<Pull | undefined> {
  const [pull] = z.array(pullSchema).max(1).parse(await github(repo + "/pulls?state=open&base=main&head=kzokv:dev"));
  if (pull && (pull.head.sha !== review.candidate || pull.base.sha !== review.main ||
      !pull.body.startsWith(marker + "\n"))) throw Error("Unexpected or stale dev-to-main PR");
  return pull;
}

export async function createDraft(title: string, body: string) {
  return pullSchema.parse(await github(repo + "/pulls", "POST", { title, body, head: "dev", base: "main", draft: true }));
}

export async function operator() {
  return z.string().min(1).parse((await github("/user")).login);
}

export async function syncDraft(pull: Pull, title: string, body: string, login: string, required: string[]) {
  const labels = pull.labels.map(label => label.name);
  const assignees = pull.assignees.map(user => user.login);
  const patch: Record<string, unknown> = {};
  if (pull.title !== title) patch.title = title;
  if (pull.body !== body) patch.body = body;
  if (required.some(label => !labels.includes(label))) patch.labels = [...new Set([...labels, ...required])];
  if (!assignees.includes(login)) patch.assignees = [...assignees, login];
  if (!Object.keys(patch).length) return;
  if (!pull.draft) throw Error("Return the promotion to draft before changing it");
  await github(repo + "/issues/" + pull.number, "PATCH", patch);
}
