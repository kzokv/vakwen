import { createHash } from "node:crypto";
import { faker } from "@faker-js/faker";
import type { TestInfo } from "@playwright/test";

function buildAcronym(filename: string): string {
  const stem = (filename.split("/").pop() ?? "spec")
    .replace(/\.spec\.[jt]s$/, "")
    .replace(/\.[jt]s$/, "");
  return stem.split("-").map((segment) => segment[0] ?? "").join("").toLowerCase();
}

export function buildDisplayName(testInfo: TestInfo): string {
  const acronym = buildAcronym(testInfo.file);
  return `${acronym}:${testInfo.workerIndex}:${faker.person.firstName()}`;
}

export function buildE2EUserId(testInfo: TestInfo): string {
  const fileName = testInfo.file.split("/").pop() ?? "spec";
  const identity = JSON.stringify({
    file: testInfo.file,
    titlePath: testInfo.titlePath,
    project: testInfo.project.name,
    workerIndex: testInfo.workerIndex,
    retry: testInfo.retry,
    repeatEachIndex: testInfo.repeatEachIndex,
  });
  const suffix = createHash("sha256").update(identity).digest("hex").slice(0, 20);
  const slug = `${fileName}-${testInfo.title}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  return `qa-${slug || "e2e"}-${suffix}`;
}
