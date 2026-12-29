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

## One-time production baseline

[ADR-0004](../../docs/003-adr/0004-production-release-approval.md) requires a separate live decision. Merging implementation code grants no authority to prepare, tag or publish the baseline. No promotion PR, redeployment or historical backfill is involved. Rehearse with `npx vitest run scripts/release/baseline.test.ts` only. It simulates the services and writes solely to disposable repositories.

### Before live preparation

- Use the protected release writer described above, a full checkout of the application commits, GitHub CLI and the canonical `origin` for `kzokv/vakwen`. Serialize this operation with production deployments. Keep the deployment stable through the final check and atomic push.
- Supply `GITHUB_TOKEN` for Actions reads and release writes, and `LINEAR_RELEASE_TOKEN` for Linear issue reads and writes and comment reads. Set `LINEAR_RELEASE_TEAM_ID` to the KZO team UUID and `LINEAR_MAINTAINER_ID` to the authorized human's Linear user UUID. Keep these settings under operator control. Never use an agent to write the approval even with shared credentials.
- Pin `VAKWEN_DEPLOYMENT_URL` to `https://github.com/kzokv/vakwen/actions/runs/<run>/attempts/<attempt>`. The command checks the successful production workflow attempt and extracts the final SHA from the remote deploy step. Missing logs, multiple summaries or a failed attempt block the operation. The wrapper workflow SHA and the mutable `latest` tag cannot prove the deployed revision.
- Configure `VAKWEN_BASELINE_READER` as the absolute path to a trusted read-only executable on the operator host. Each invocation receives a fresh challenge as its sole argument. Inspect both **running** production containers and resolve their immutable image IDs to full Git SHAs using verified build provenance. Print exactly one JSON object such as `{"challenge":"<argument>","apiSha":"<40 hex>","webSha":"<40 hex>"}`. The process receives PATH, HOME and SSH_AUTH_SOCK. It must exit nonzero on ambiguity or missing provenance. Provision this site-specific reader separately. Never echo the expected deployment SHA as runtime evidence. If either running image cannot be verified, stop.

### Approval and recovery

Use `node scripts/release/baseline.mts` with one JSON request on stdin. The generic history CLI cannot write v1.0.0.

1. After an explicit request to start live preparation, send `{"op":"prepare","notes":"<exact release notes>"}`. The command creates or resumes one dedicated Linear issue with a stable client-assigned UUID, verifies the running services and deployment, and reserves the baseline. Its description is machine-managed. Keep human notes in comments. Inspect the returned report and present it to the maintainer. No tag or GitHub Release exists at this step.
2. **Stop for explicit approval.** The maintainer must personally post the exact returned `approvalText` as a new comment on the specified release ticket. It binds the proposal revision, full commit, deployment attempt and notes. A changed SHA, attempt or notes requires another preparation and fresh approval.
3. Submit `{"op":"publish","commentId":"<Linear comment UUID>"}`. The command checks the comment author, issue and full text, records approval and rechecks production immediately before writing the confirmation and tag together. A failed check stops tagging. Reconcile any ambiguous result against the protected history and remote tag before retrying. Never override conflicts.
4. After tagging, `{"op":"recover"}` uses the confirmed manifest to finish publication or repair ticket acknowledgment. It verifies existing release notes before reuse. It cannot create a baseline tag, move one or deploy. If the approved record exists without a tag, retry the publication request with the original valid comment after reconciling production. Keep the original release ticket and investigate missing or conflicting records.

## Promotion preparation

Use only on explicit request after a [readiness review](../../.agents/skills/vakwen-release/SKILL.md#review). Use the operator checkout and protected history setup above with Vakwen as `origin`, current main and dev objects, and Git supporting `merge-tree --write-tree`. Main must match the latest confirmed production SHA. Verify deployment evidence, linked work and the full diff manually. Resolve naming conflicts before preparation. Nonconforming commits in the production comparison block automated rollout. The helper requires strict commit subjects and cannot grant or apply a waiver. Escalate any historical exceptions to the maintainer under the repository waiver process. Never rewrite shared history to pass this check.

Set `LINEAR_RELEASE_TEAM_ID` for KZO, `LINEAR_RELEASE_TOKEN` with issue read/create/update access and a personal `GITHUB_TOKEN` with Actions read, PR and issue write access. Keep credentials out of the input and logs. Send a single JSON object to `node scripts/release/prepare.mts` on stdin. Replace every example value with verified evidence. Supply all reviewed changes and include each commit at least once.

```json
{
  "op": "prepare", "base": "v1.2.0", "main": "<confirmed main SHA>", "candidate": "<dev SHA>",
  "changes": [{
    "pr": 42, "tickets": ["KZO-123"], "commits": ["<dev SHA>"], "impact": "correction",
    "summary": "Portfolio totals now round to the nearest cent.", "action": "Refresh totals.",
    "reason": "Restores the rounding rule agreed in KZO-123."
  }],
  "operations": {
    "tests": {"sha": "<dev SHA>", "conclusion": "success", "run": "https://github.com/kzokv/vakwen/actions/runs/123"},
    "configuration": "No settings changed", "migrations": "No schema changes",
    "recalculation": "Rebuild affected snapshots", "recovery": "Restore and verify prior snapshots"
  },
  "blockers": []
}
```

The command checks the successful dev push workflow, creates or resumes the Linear Release Ticket and draft, and reserves a revision in release history. The PR body and evidence block in the ticket are generated. Keep operator notes outside that block. The authenticated GitHub operator must remain assigned. Fixes and corrections use the bug label, other changes default to enhancement. Set an explicit `label` on each change as needed, including `documentation` for documentation work. The highest impact determines the recommendation. Reservations may advance the selected version. For an explicit maintainer override include e.g. `"override":"v1.3.0"` at the top level on every retry. The same allocation rules apply as for reserve.

Retry the full input after an interrupted write. A draft marked as preparing is incomplete. Reconcile unexpected edits or a missing PR before retrying. If a revision was reserved but the draft still shows an older revision, inspect both versions and preserve any manual text first. Only after explicit reconciliation, retry the same preparation with `resumeSnapshot` set to the active digest reported by the error to restore the generated draft. The ticket identity persists through hotfixes until the standard promotion is confirmed. After a hotfix synchronize dev and repeat the review against the new baseline. To change notes, scope, evidence or version, return the PR to draft and prepare the revised input. Review the new revision from scratch.

Before personal merge send `{"op":"check","snapshot":"<reviewed SHA-256>"}` to the same command. This reads external state without writing to services or refs. It verifies the current reservation, heads, computed merge tree, evidence links, CI and generated PR against the reviewed digest. Any mismatch blocks handoff. Confirm required PR checks and review comments separately. Only the maintainer may merge in GitHub. Preparation never enables auto-merge, tags, deploys or publishes. Post-merge approval verification is a separate step.

## Production approval

Both production triggers run `production.mts authorize` in the deployment job. Follow the [production runbook](../../docs/002-operations/runbook.md#52-automated-production-deploy) for rollout, environment credentials, recovery and manual retry. Never run the live workflow during development. Rehearse with `npx vitest run scripts/release/production.test.ts`.

The automatic path takes the successful main push run ID and head SHA. A manual dispatch pins the SHA at dispatch and requires the exact main push CI run ID. The verifier checks GitHub again. A newer main tip invalidates the request. It never replaces the requested SHA.

A release writer must reserve a promotion snapshot before merge. Standard promotions use the dev proposal above. A dedicated hotfix uses its own release ticket and reservation with `promotion.hotfixBranch` set to the reviewed `hotfix/<name>` branch, separate from any open dev proposal. Use the same review fields and generated proposal on the hotfix PR. Hotfix preparation and synchronization are separate operations. Reservations with no linked PR snapshot cannot deploy.

The verifier requires one matching proposal, the actual merged PR on main, the configured maintainer login, reviewed head, unchanged title and body, and the approved merge tree. Merge commits and single-parent squash commits may have a new SHA. The first parent must be the reviewed production baseline. The protected journal must retain one commit per event. Keep the writer clock synchronized. A reservation recorded after merge fails verification. Shared GitHub credentials cannot establish which human or agent initiated the merge. The maintainer must personally merge with auto-merge disabled.

The first authorization records the SHA, PR, merge time, actor, snapshot and CI run/attempt in the protected history before calling the host. A retry rechecks the same approval and records current CI evidence in the deployment artifact. The host refuses a moved history tip. After verifying the latest migration, API liveness, web health and both running image revisions, it emits a receipt for the exact SHA. The runner saves the receipt and approval together with the workflow attempt URL. On failure retain the approval, inspect the logs and reconcile any ambiguous deployment. Confirmation, tagging and publication are separate operations.
