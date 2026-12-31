import { existsSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const workflow = (name: string) => readFileSync(".github/workflows/" + name + ".yml", "utf8");

it.each(["_deploy-reusable", "publish-release"])("%s: mint repository writer → expose only to release command", name => {
  const source = workflow(name);
  const steps = source.split(/^ {6}- /m);
  const mint = steps.filter(step => step.includes("actions/create-github-app-token"));
  expect(mint).toHaveLength(1);
  expect(mint[0]).toMatch(/actions\/create-github-app-token@[0-9a-f]{40}\b/);
  expect(mint[0]).toContain("id: history-writer");
  expect(mint[0]).toContain("client-id: ${{ vars.RELEASE_WRITER_CLIENT_ID }}");
  expect(mint[0]).toContain("private-key: ${{ secrets.RELEASE_WRITER_PRIVATE_KEY }}");
  expect(mint[0]).toContain("permission-contents: write");
  expect(mint[0]).not.toMatch(/owner:|repositories:|skip-token-revoke:/);
  if (name === "_deploy-reusable") expect(mint[0]).toContain("if: inputs.environment == 'production'");
  expect(source.match(/secrets\.RELEASE_WRITER_PRIVATE_KEY/g)).toHaveLength(1);
  expect(source).not.toContain("secrets.RELEASE_HISTORY_TOKEN");
  const consumer = steps.filter(step => step.includes("steps.history-writer.outputs.token"));
  expect(consumer).toHaveLength(1);
  expect(consumer[0]).toContain("RELEASE_HISTORY_TOKEN: ${{ steps.history-writer.outputs.token }}");
  expect(consumer[0]).toContain(name === "_deploy-reusable" ? "production.mts authorize" : "publication.mts publish");
});

it("weekly review: Codex owns scheduling → no duplicate Actions workflow or model client", () => {
  expect(existsSync(".github/workflows/release-review.yml")).toBe(false);
  expect(readFileSync("scripts/release/weekly.mts", "utf8")).not.toMatch(/REVIEW_MODEL|REVIEW_API_KEY|api\.openai\.com|RELEASE_HISTORY_TOKEN/);
});

it("writer action: compare deployment and publication → use the same reviewed revision", () => {
  const pin = (name: string) => workflow(name).match(/actions\/create-github-app-token@([0-9a-f]{40})\b/)?.[1];
  expect(pin("_deploy-reusable")).toEqual(pin("publish-release"));
});
