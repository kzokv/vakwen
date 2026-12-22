# Vakwen release history

This is the storage layer for [ADR-0004](../../docs/003-adr/0004-production-release-approval.md). It does not approve promotions, deploy, contact Linear or publish GitHub Releases. The trusted caller must verify the maintainer's approval, exact commit, CI and successful production evidence before recording those facts. For the baseline, separately verify the running SHA and explicit approval of the notes and SHA. Never deploy just to create the baseline.

## Read-only review

Read the entire `history.json` blob from one pinned commit of the protected `release-history` branch via GitHub. Pipe its contents into `node scripts/release/history.mts review`. This mode reads stdin only and emits the `history` value for [release review](../../.agents/skills/vakwen-release/SKILL.md). Independently match each version tag and deployment to its manifest. A projection cannot establish that an external snapshot was current. Missing or conflicting evidence blocks review.

## Operator protocol

Use `node scripts/release/history.mts store <remote-name>` from a dedicated full checkout with Git author identity, the reviewed Git objects and one configured push URL. Each invocation reads **one JSON object** on stdin and returns the selected record as JSON. A failure exits nonzero. During development use only a disposable remote.

Before rollout, restrict updates to `release-history` and creation of `v*` tags to the release writer. Prohibit force pushes, tag replacement and deletion. The remote must support atomic pushes. These protections must be configured separately. The writer uses an independent root commit containing only `history.json`. CI push filters exclude this branch and tags. No checkout, index update or application branch write is needed. Store mode reads remote refs and fetches history objects even for lookup.

Example requests for a rehearsed post-baseline release follow. Replace placeholders with exact evidence and full 40-character object IDs. Send each request separately.

```json
{"op":"reserve","ticket":"KZO-500","revision":1,"base":"v1.2.0","tree":"<reviewed tree>","notes":"Restore the agreed rounding rule.","work":["KZO-499"],"impacts":["correction"]}
{"op":"approve","ticket":"KZO-500","revision":1,"base":"v1.2.0","version":"v1.2.1","sha":"<merged commit>","approval":"<verified approval reference>"}
{"op":"confirm","ticket":"KZO-500","revision":1,"sha":"<merged commit>","outcome":"success","deployment":"<verified deployment reference>"}
{"op":"lookup","sha":"<merged commit>"}
{"op":"publish","sha":"<merged commit>"}
```

1. **Reserve.** Supply all impacts from the review and the last confirmed version, including pending publication. Only the baseline uses `base: null`, empty impacts and optionally empty work tickets. It reserves v1.0.0. The highest impact sets the minimum bump. Skip held versions within that class. A held minor leaves the patch line available. An optional `override` must be canonical, unoccupied, higher than the base and at least as strong as the classification, with lower components reset. Include the selected version in human review.
2. **Approve.** After approval and before deployment, bind the exact commit to the reserved ticket, base and version. The commit tree must match. Start with revision 1. To correct any unconfirmed proposal or refresh after a hotfix, first reconcile outstanding deployment evidence, then submit the full reservation on the same ticket with the current base and next revision number. This supersedes the previous approval. Obtain fresh approval for the new revision and include that revision in confirmation. Confirmed manifests are immutable apart from publication status. Serialize production deployments and recheck the approved record against the current base before deploying.
3. **Confirm.** A failed attempt (`outcome: "failure"`) leaves the approval available for retry. Only verified success records the deployment and creates the tag, atomically. A redeployment returns the original manifest. Never repeat a deployment to repair a bookkeeping failure.
4. **Lookup.** Select by exact SHA. Check `status` to distinguish an approved proposal from a confirmed release. Reservations have no final SHA yet. Unknown revisions fail.
5. **Publish.** Acknowledge only after independently verifying the matching GitHub Release. This changes publication from pending to published. It cannot reorder deployment history.

The writer rejects journals over 16 MiB before changing refs. Each accepted transition appends a request and its assigned version to the journal. A competing write cannot fast-forward the same parent twice. The losing writer reloads history and retries up to five attempts. If interrupted, inspect the exact revision and retry the identical request. Matching requests reuse existing records. Investigate conflicting tags, changed proposals and corrupt history before continuing. Never reset the branch or move tags to force reconciliation.

## Rehearsal

Run `npx vitest run scripts/release` and `npx tsc --strict --noEmit --allowImportingTsExtensions --target es2022 --module nodenext --skipLibCheck scripts/release/*ts`. The tests use temporary Git repositories, simulated evidence and a rejecting server hook. No live credentials or deployment are required.
