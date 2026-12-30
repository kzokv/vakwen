import { createHash } from "node:crypto";
import type { z } from "zod";
import type { promotionReview, Reservation } from "./ledger.mts";
import { allocate, impacts } from "./versions.mts";

export type Review = z.infer<typeof promotionReview>;
const repo = "https://github.com/kzokv/vakwen";
const issue = (id: string) => `[${id}](https://linear.app/kzokv/issue/${id})`;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");

// Keep the same client-assigned Linear UUID through retries, hotfixes and
// candidate revisions. Only a confirmed standard promotion starts a new cycle.
export function promotionId(previous: string) {
  const id = digest("kzokv/vakwen:promotion:" + previous);
  return [id.slice(0, 8), id.slice(8, 12), "4" + id.slice(13, 16),
    "8" + id.slice(17, 20), id.slice(20, 32)].join("-");
}

export const promotionMarker = (id: string) => `<!-- vakwen-promotion:${id} -->`;

export function primaryLabels(review: { changes: Pick<Review["changes"][number], "impact" | "label">[] }) {
  return [...new Set(review.changes.map(c =>
    c.label ?? (["fix", "correction"].includes(c.impact) ? "bug" : "enhancement")))];
}

export function releaseNotes(changes: Pick<Review["changes"][number], "impact" | "summary" | "action">[]) {
  const groups = ["Breaking changes", "Additions", "Fixes", "Maintenance"];
  return groups.flatMap((heading, index) => {
    const rows = changes.filter(c => (c.impact === "maintenance" ? 3 : impacts.get(c.impact)) === index);
    if (!rows.length) return [];
    return ["### " + heading, ...rows.map(c => `- ${c.summary} Required action — ${c.action}`), ""];
  }).join("\n").trim();
}

export function renderProposal(record: Reservation) {
  if (!record.promotion || !record.base) throw Error("Expected a promotion");
  const { review, pull, issueId } = record.promotion;
  const { operations, main, candidate, changes } = review;
  const { version, ticket, tree, revision, notes } = record;
  const snapshot = digest(JSON.stringify({ ticket, revision, version, tree, notes, promotion: record.promotion }));
  const recommended = allocate(record.base, record.impacts, []);
  const choice = review.override ? "Maintainer override" : "Reservation";
  const body = [
    promotionMarker(issueId),
    "## Problem",
    `Promote ${record.promotion.hotfixBranch ?? "dev"} to main for ${issue(ticket)}. Current production version is ${record.base}.`,
    "## Solution",
    `Recommended **${recommended}** from the highest impact across all components. ${choice} **${version}**.`,
    notes,
    "### Classification and evidence",
    ...changes.map(c => `- [PR #${c.pr}](${repo}/pull/${c.pr}) · ${c.tickets.map(issue).join(", ")} · ${c.impact} — ${c.reason}`),
    "## Testing",
    "Evidence:",
    `- Command/check: [CI on ${record.promotion.hotfixBranch ?? "dev"}](${operations.tests.run})`,
    `- Outcome: passed for \`${candidate}\``,
    "## Risk/Rollback",
    `- Configuration — ${operations.configuration}`,
    `- Migrations — ${operations.migrations}`,
    `- Historical recalculation — ${operations.recalculation}`,
    `- Recovery — ${operations.recovery}`,
    "Reverting application code does not reverse schema or data changes.",
    "### Approval",
    "Only the maintainer may merge in GitHub. Recheck this proposal before merging. Changes require fresh review.",
    `- Main — \`${main}\``,
    `- Reviewed merge tree — \`${tree}\``,
    `- Proposal revision ${revision} · SHA-256 \`${snapshot}\``,
  ].join("\n");
  const title = `chore(release): ${ticket}: promote Vakwen ${version}`;
  const url = `${repo}/pull/${pull}`;
  const description = [
    `[Promotion PR #${pull}](${url}) · ${version} · revision ${revision}`,
    ...changes.map(c => `[PR #${c.pr}](${repo}/pull/${c.pr}) · ${c.tickets.map(issue).join(", ")}`),
    `[CI on ${record.promotion.hotfixBranch ?? "dev"}](${operations.tests.run})`,
    `Reviewed tree ${tree}`,
    `Proposal SHA-256 ${snapshot}`,
  ].join("\n\n");
  return { title, body, description,
    result: { ticket, revision, version, recommended, snapshot, tree, pull, url } };
}
