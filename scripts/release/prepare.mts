import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { openHistory } from "./history.mts";
import { promotionReview, type Ledger } from "./ledger.mts";
import { releaseTicket } from "./linear.mts";
import { createDraft, findPull, operator, syncDraft, verifyCI } from "./promotion-github.mts";
import { primaryLabels, promotionMarker, promotionId, releaseNotes, renderProposal, type Review } from "./proposal.mts";
import { allocate } from "./versions.mts";

const snapshot = z.string().regex(/^[a-f0-9]{64}$/);
const bugTicket = z.string().regex(/^KZO-[1-9]\d*$/);
const hotfix = promotionReview.extend({
  op: z.literal("hotfix"), bug: bugTicket, resumeSnapshot: snapshot.optional(),
  changes: z.array(promotionReview.shape.changes.element.omit({ pr: true })).min(1),
});
const requestSchema = z.discriminatedUnion("op", [
  promotionReview.extend({ op: z.literal("prepare"), resumeSnapshot: snapshot.optional() }),
  hotfix,
  z.strictObject({ op: z.literal("check"), bug: bugTicket.optional(), snapshot: snapshot.optional() }),
]);
const subject = /^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)\([^)]+\): [A-Z]+-\d+: .+/;

function verifyScope(review: Review | z.infer<typeof hotfix>, ledger: Ledger, remote: string, branch: string, cwd?: string) {
  const current = ledger.confirmed.at(-1);
  if (!current || current.version !== review.base || current.sha !== review.main) {
    throw Error("Missing or stale deployment baseline. Refresh the review.");
  }
  const options = { cwd, encoding: "utf8" as const, env: {
    ...process.env, GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1",
  } };
  const git = (...args: string[]) => execFileSync("git", args, options).trimEnd();
  const refs = git("ls-remote", remote, "refs/heads/main", "refs/heads/dev", "refs/heads/" + branch).split("\n");
  if (!refs.includes(review.main + "\trefs/heads/main") || !refs.includes(review.candidate + "\trefs/heads/" + branch)) {
    throw Error("Stale main or " + branch + " commit");
  }
  if (branch !== "dev") {
    const bug = branch.slice("hotfix/".length);
    const range = review.main + ".." + review.candidate;
    const dev = refs.find(line => line.endsWith("\trefs/heads/dev"))?.split("\t")[0];
    if (!dev || git("merge-base", review.main, review.candidate) !== review.main ||
        git("rev-list", "--merges", range) ||
        git("rev-list", range) !== git("rev-list", range, "^" + dev) ||
        git("log", "--format=%s", range).split("\n").some(line => line.split(": ")[1] !== bug) ||
        review.changes.some(c => c.tickets.length !== 1 || c.tickets[0] !== bug || (c.label && c.label !== "bug"))) {
      throw Error("Expected isolated hotfix commits for " + bug + " directly on main");
    }
  }
  const args = [fileURLToPath(new URL("review.mts", import.meta.url))];
  if ("op" in review) args.push("--pending-hotfix");
  const report = JSON.parse(execFileSync(process.execPath, args, {
    ...options, input: JSON.stringify({ ...review, history: ledger.projection() }),
  }));
  if (report.status !== "ready") throw Error("Review is not ready: " + (report.blockers?.join(", ") || report.status));
  if (report.commits.some((c: { subject: string }) => !subject.test(c.subject))) {
    throw Error("Commit subjects fail the Linear PR gate. Resolve naming or follow the approved waiver process.");
  }
  return git("merge-tree", "--write-tree", review.main, review.candidate);
}

function withPull(review: Review | z.infer<typeof hotfix>, pr: number): Review {
  if (!("op" in review)) return review;
  return promotionReview.strip().parse({ ...review, changes: review.changes.map(change => ({ ...change, pr })) });
}

function matchTicketBlock(description: string, expected: string[]) {
  const lines = description.split("\n");
  // Linear can wrap each Markdown destination independently. Keep labels,
  // targets and every other character identical to the generated evidence.
  const plain = lines.map(line => line.replace(/\]\(<(https:\/\/[^<>()\s]+)>\)/g, "]($1)"));
  for (const text of expected) {
    const block = text.split("\n");
    const start = plain.findIndex((line, i) => line === block[0] &&
      block.every((value, j) => value === plain[i + j]));
    if (start !== -1) {
      return {
        text,
        replace: (next: string) => [...lines.slice(0, start), next, ...lines.slice(start + block.length)].join("\n"),
      };
    }
  }
}

export async function prepare(value: unknown, cwd?: string) {
  const request = requestSchema.parse(value);
  const check = request.op === "check";
  const history = openHistory("origin", cwd);
  const ledger = history.read();
  const branch = "bug" in request && request.bug ? "hotfix/" + request.bug : "dev";
  const urgent = branch !== "dev";
  const active = ledger.activePromotion(urgent);
  if (active && (active.promotion?.hotfixBranch ?? "dev") !== branch) throw Error("Reconcile the active hotfix first");
  if (active?.status === "approved") throw Error("Reconcile approved promotion before preparing another");
  if (check && !active) throw Error("Missing active proposal");
  const review = check ? active!.promotion!.review : request.op === "hotfix" ? request : promotionReview.strip().parse(request);
  const tree = verifyScope(review, ledger, history.remote, branch, cwd);
  const impacts = review.changes.map(change => change.impact);
  const held = ledger.heldVersions(review.base, active?.ticket);
  const version = allocate(review.base, impacts, held, review.override);
  await verifyCI(review, branch);

  const login = await operator();
  const labels = urgent ? ["bug"] : primaryLabels(review);
  const previous = ledger.confirmed.filter(r => r.promotion && !r.promotion.hotfixBranch).at(-1) ?? ledger.confirmed[0];
  const issueId = promotionId(urgent ? branch + ":" + review.main : previous.sha);
  const marker = promotionMarker(issueId);
  let pull = await findPull(review, marker, branch);
  if (active && pull?.number !== active.promotion?.pull) throw Error("Expected the original open promotion PR");
  const pending = marker + "\nPreparing a proposal. Do not merge.";
  const current = active && renderProposal(active);
  if (pull && pull.body !== pending && (current?.title !== pull.title || current.body !== pull.body)) {
    if (check || !current || request.resumeSnapshot !== current.result.snapshot) {
      throw Error("Unexpected edits to promotion PR. Reconcile before preparing. Active snapshot " + current?.result.snapshot);
    }
  }
  const initial = "Preparing release proposal.";
  const tracker = releaseTicket(issueId, `Vakwen Release · ${branch} to main`, initial);
  const ticket = await tracker.ticket(!check && !active);
  if (active && active.ticket !== ticket.identifier) throw Error("Conflicting release ticket");

  // Replace only a known block. Leave operator notes around it intact.
  const prior = ledger.entries.flatMap(({ request, version }) =>
    request.op === "reserve" && request.promotion?.issueId === issueId
      ? [renderProposal({ ...request, version }).description] : []);
  const block = matchTicketBlock(ticket.description, [...prior.reverse(), initial]);
  if (!block || (check && block.text !== current?.description)) throw Error("Missing or changed release ticket evidence");
  const work = [...new Set(review.changes.flatMap(change => change.tickets))];
  if (work.includes(ticket.identifier)) throw Error("Expected a distinct release ticket");
  const notes = releaseNotes(review.changes);
  const unchanged = active && isDeepStrictEqual(active.promotion?.review, withPull(review, active.promotion!.pull)) && active.tree === tree &&
    active.version === version && active.notes === notes;
  if (!unchanged && (check || (pull && !pull.draft))) throw Error("Stale proposal. Prepare a new draft revision.");
  if (!pull) {
    pull = await createDraft(`chore(release): ${ticket.identifier}: prepare Vakwen ${version}`,
      pending, branch);
  }
  if (pull.head.sha !== review.candidate || pull.base.sha !== review.main) throw Error("Branches changed during preparation");
  const record = unchanged ? active : await history.write({
    op: "reserve", ticket: ticket.identifier, revision: (active?.revision ?? 0) + 1, tree,
    notes, work, impacts, base: review.base, ...(review.override ? { override: review.override } : {}),
    promotion: { issueId, pull: pull.number, review: withPull(review, pull.number), ...(urgent ? { hotfixBranch: branch } : {}) },
  });
  if (record.status !== "reserved" || record.version !== version) throw Error("Reservation changed. Review again.");
  const proposal = renderProposal(record);
  if (check && request.snapshot && request.snapshot !== proposal.result.snapshot) throw Error("Stale proposal snapshot");
  if (!check) {
    await syncDraft(pull, proposal.title, proposal.body, login, labels);
    if (block.text !== proposal.description) await tracker.update(block.replace(proposal.description));
    pull = await findPull(review, marker, branch);
  }
  if (pull?.number !== proposal.result.pull || pull.title !== proposal.title || pull.body !== proposal.body ||
      !pull.assignees.some(user => user.login === login) ||
      labels.some(name => !pull?.labels.some(label => label.name === name))) {
    throw Error("Missing or changed promotion PR evidence");
  }
  const latest = history.read();
  if (!isDeepStrictEqual(latest.activePromotion(urgent), record) || latest.confirmed.at(-1)?.version !== review.base) {
    throw Error("Stale proposal after history update");
  }
  return proposal.result;
}

if (import.meta.main) {
  try {
    if (!/^(?:git@github\.com:|https:\/\/github\.com\/)kzokv\/vakwen(?:\.git)?$/.test(openHistory("origin").remote)) {
      throw Error("Expected the Vakwen origin");
    }
    console.log(JSON.stringify(await prepare(JSON.parse(readFileSync(0, "utf8"))), null, 2));
  } catch (error) {
    console.error(error instanceof Error && !("status" in error) ? error.message : "Cannot verify Git history or merge tree");
    process.exitCode = 1;
  }
}
