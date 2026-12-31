# Vakwen release history

Start with the [activation checklist, operator settings and rehearsal evidence](rollout.md).

The history command is the storage layer for [ADR-0004](../../docs/003-adr/0004-production-release-approval.md). It does not approve promotions, deploy, contact Linear or publish GitHub Releases. The trusted caller must verify the maintainer's approval, exact commit, CI and successful production evidence before recording those facts. For the baseline, separately verify the running SHA and explicit approval of the notes and SHA. Never deploy just to create the baseline.

## Read-only review

For the [Monday Codex automation](rollout.md#operator-delivery-settings), run `node scripts/release/weekly.mts` at the root of a trusted checkout with dependencies installed and an authenticated GitHub CLI. It reads live GitHub refs without fetching. A successful exit with empty stdout means the verified trees match. A nonzero exit blocks review. JSON reports a missing baseline, blocked CI or a pinned comparison requiring review. Only the changed path needs local Git objects for the diff. If they are missing, report the blocker and have the operator refresh the trusted checkout separately. Never treat the preflight as release approval.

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

[ADR-0004](../../docs/003-adr/0004-production-release-approval.md) requires a separate live decision. Merging implementation code grants no authority to prepare, tag or publish the baseline. No promotion PR, redeployment or historical backfill is involved. Rehearse with `npx vitest run scripts/release/baseline.test.ts scripts/release/baseline-reader.test.ts`. These tests simulate the services and write solely to disposable fixtures.

### Before live preparation

- Use the protected release writer described above, a full checkout of the application commits, GitHub CLI and the canonical `origin` for `kzokv/vakwen`. Serialize this operation with production deployments. Keep the deployment stable through the final check and atomic push.
- Supply `GITHUB_TOKEN` for Actions reads and release writes, and `LINEAR_RELEASE_TOKEN` for Linear issue reads and writes and comment reads. Set `LINEAR_RELEASE_TEAM_ID` to the KZO team UUID and `LINEAR_MAINTAINER_ID` to the authorized human's Linear user UUID. Keep these settings under operator control. Never use an agent to write the approval even with shared credentials.
- Pin `VAKWEN_DEPLOYMENT_URL` to `https://github.com/kzokv/vakwen/actions/runs/<run>/attempts/<attempt>`. The command checks the successful production workflow attempt and extracts the final SHA from the remote deploy step. If GitHub CLI reports `UNKNOWN STEP`, preparation and verification require the pinned attempt’s complete jobs list, one successful `deploy / deploy` job and one successful `Run remote deploy` step. GitHub timestamps must place the full production/main summary and any health receipt inside that step. Missing logs, multiple summaries or a failed attempt block the operation. The wrapper workflow SHA and the mutable `latest` tag cannot prove the deployed revision.
- Follow the [production provenance procedure](production-provenance.md) to install the challenge reader, provision forced-command SSH access and load the pinned [operator settings](baseline.env). The absolute-path reader accepts only the verifier's fresh UUID. It returns exactly `challenge`, `apiSha` and `webSha`. The verifier compares both full revisions against the independently checked attempt. Missing or changed evidence blocks activation.

### Approval and recovery

Use `node scripts/release/baseline.mts` with one JSON request on stdin. The generic history CLI cannot write v1.0.0.

1. After an explicit request to start live preparation, send `{"op":"prepare","notes":"<exact release notes>"}`. The command creates or resumes one dedicated Linear issue with a stable client-assigned UUID, verifies the running services and deployment, and reserves the baseline. Its description is machine-managed. Keep human notes in comments. Inspect the returned report and present it to the maintainer. No tag or GitHub Release exists at this step.
2. **Stop for explicit approval.** The maintainer must personally post the entire returned `approvalText` as one new comment on the specified release ticket. Include the approval sentence, deployment attempt URL and full release notes with the original spacing. Linear may link the ticket identifier in the sentence to that issue's short or canonical URL. It may also link the deployment URL to itself. Both link labels and destinations must match. The verifier compares everything else exactly, including Markdown in the release notes. A changed SHA, attempt or notes requires another preparation and fresh approval.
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

Linear may wrap individual Markdown link destinations in angle brackets. The verifier accepts either spelling for each exact destination. Keep the entire generated block intact, including link labels, version, revision, reviewed tree and snapshot. Place operator notes on separate lines outside the block.

Before personal merge send `{"op":"check","snapshot":"<reviewed SHA-256>"}` to the same command. This reads external state without writing to services or refs. It verifies the current reservation, heads, computed merge tree, evidence links, CI and generated PR against the reviewed digest. Any mismatch blocks handoff. Confirm required PR checks and review comments separately. Only the maintainer may merge in GitHub. Preparation never enables auto-merge, tags, deploys or publishes. Post-merge approval verification is a separate step.

## Production hotfix

Use a full, trusted operator checkout with the credentials from [promotion preparation](#promotion-preparation). Also grant Git permission to create the hotfix and synchronization branches. Rehearse with `npx vitest run scripts/release/hotfix.test.ts`. Enable the CI push filter for `hotfix/**` on main before the first hotfix. Verify that the repository allows merge commits for synchronization into dev. Never deploy or change a live release during rehearsal.

1. Verify the bug in Linear and confirm the exact repair with the maintainer. Fetch branches and tags with `git fetch origin --tags`. Run `node scripts/release/hotfix.mts start KZO-42` with the real bug ID. This creates or locates a local branch from the latest confirmed main SHA, even while its GitHub publication is pending. It leaves the checkout unchanged. Inspect any existing work, then use `git worktree add ../vakwen-hotfix-KZO-42 hotfix/KZO-42` for a new checkout.
2. Commit only the fix. Use strict subjects such as `fix(api): KZO-42: restore invoice rounding` and a linear history. Do not merge dev. Test the repair, push `git push -u origin hotfix/KZO-42` and wait for CI on that exact head. Inspect the complete diff against main, including migration and financial impacts. The branch push runs CI without starting deployment.
3. From the trusted checkout fetch the objects again. Send the [preparation input](#promotion-preparation) to `node scripts/release/prepare.mts` with these changes. Set `"op": "hotfix"`, add `"bug": "KZO-42"`, and use the confirmed baseline, hotfix candidate, commits and successful branch push run. Set each change's tickets to `["KZO-42"]` and omit `pr`. The dedicated draft itself supplies that number. Use the actual compatibility impact. A compatible fix on pending v1.2.0 reserves v1.2.1 if free. The helper links the bug and a distinct release ticket. Retry the same input after interruption.
4. Before handoff run `{"op":"check","bug":"KZO-42","snapshot":"<reviewed digest>"}` on the same command. Resolve PR checks, comments and blockers. Only the maintainer may personally merge into main. Use a ticketed merge or squash subject. Keep auto-merge off. The normal main CI, approval, deployment and publication gates apply.
5. After confirmed deployment, refresh tags and branches. Run `node scripts/release/hotfix.mts sync v1.2.1` for the confirmed version. This creates or resumes one draft from `sync/v1.2.1` pinned to the deployed commit into dev. Pending publication can recover separately. A conflict returns a nonzero exit and the PR number. Resolve on the synchronization branch, preserve the deployed ancestor and review the resolution. The helper stops on changed branch tips and closed unmerged PRs. Never force an update or open a replacement PR.
6. Require ordinary checks and review on the sync PR. Use a merge commit to retain the deployed ancestry. If `reviewRequired` identifies an outstanding promotion, return it to draft. After synchronization fetch tags and both branches, repeat the readiness review and rerun standard preparation with the new baseline, full changed scope including the sync merge, and fresh dev CI. Verify the recomputed version and snapshot on the original release ticket and PR. Obtain renewed maintainer review before promotion. Stale snapshots cannot authorize deployment.

## Production approval

Both production triggers run `production.mts authorize` in the deployment job. Follow the [production runbook](../../docs/002-operations/runbook.md#52-automated-production-deploy) for rollout, environment credentials, recovery and manual retry. Never run the live workflow during development. Rehearse with `npx vitest run scripts/release/production.test.ts`.

The automatic path takes the successful main push run ID and head SHA. A manual dispatch pins the SHA at dispatch and requires the exact main push CI run ID. The verifier checks GitHub again. A newer main tip invalidates the request. It never replaces the requested SHA.

A release writer must reserve a promotion snapshot before merge. Standard promotions use the dev proposal above. A dedicated hotfix uses its own release ticket and reservation with `promotion.hotfixBranch` set to the reviewed `hotfix/<name>` branch, separate from any open dev proposal. Use the same review fields and generated proposal on the hotfix PR. Hotfix preparation and synchronization are separate operations. Reservations with no linked PR snapshot cannot deploy.

The verifier requires one matching proposal, the actual merged PR on main, the configured maintainer login, reviewed head, unchanged title and body, and the approved merge tree. Merge commits and single-parent squash commits may have a new SHA. The first parent must be the reviewed production baseline. The protected journal must retain one commit per event. Keep the writer clock synchronized. A reservation recorded after merge fails verification. Shared GitHub credentials cannot establish which human or agent initiated the merge. The maintainer must personally merge with auto-merge disabled.

The first authorization records the SHA, PR, merge time, actor, snapshot and CI run/attempt in the protected history before calling the host. A retry rechecks the same approval and records current CI evidence in the deployment artifact. The host refuses a moved history tip. After verifying the latest migration, API liveness, web health and both running image revisions, it emits a receipt for the exact SHA. The runner saves the receipt and approval together with the workflow attempt URL. On failure retain the approval, inspect the logs and reconcile any ambiguous deployment. Confirmation, tagging and publication are separate operations.

## Automatic publication

After a successful production workflow, [Publish Vakwen Release](../../.github/workflows/publish-release.yml) runs on the default branch. It uses the exact deployment run ID and attempt from the event. No deployment credentials or host access are needed. The shared [GitHub concurrency queue](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#concurrency) serializes publication and retains up to 100 pending runs. Monitor for cancelled runs if the queue fills. Keep the one-time baseline on the separate approval path above.

Before activation, rehearse with `npx vitest run scripts/release/publication.test.ts`. Configure the GitHub environment `release-publication` for the trusted default branch only. Protect workflow changes and the verifier revision. Use these environment settings.

| Setting | Access |
| --- | --- |
| `RELEASE_VERIFIER_SHA` | Full reviewed Git SHA containing the publisher and compatible evidence reader. Never select code from an event payload or artifact. |
| `RELEASE_WRITER_CLIENT_ID`, `RELEASE_WRITER_PRIVATE_KEY` | Environment variable and environment secret for the [dedicated GitHub App](rollout.md#writer-setup). The workflow mints a short-lived `RELEASE_HISTORY_TOKEN` for this repository. |
| `LINEAR_RELEASE_TEAM_ID`, `LINEAR_RELEASE_TOKEN` | KZO team ID and read/update access to existing release tickets. |
| Workflow `GITHUB_TOKEN` | Actions read for the pinned attempt, logs and artifact. Contents write for GitHub Releases. |

1. The publisher checks the completed production workflow, remote deployment summary and unique health receipt against `production-deployment-<run>-<attempt>/deployment.json`. It verifies the exact main push CI attempt, deployed Git tree, latest migration, API and web health, proposal snapshot, work tickets and approved history. An automatic deployment's wrapper SHA can differ from the deployed SHA.
2. Confirmation appends the deployment attempt and evidence to the journal and creates the exact application tag in one atomic push. The first confirmed deployment fixes the version and links. Replays and redeployments reuse them. Publishing a pending version after a redeployment requires evidence from the original attempt as well. History and tag updates are outside the CI push filters.
3. The publisher creates or checks the GitHub Release with approved notes and links to the application commit, immutable confirmation, production attempt, PR and Linear tickets. It records publication after reading the release back, then appends links to the existing ticket. A delayed older release is created with `make_latest` disabled.
4. The publisher makes at most three attempts per run for transient service failures (timeouts, transport errors, HTTP 408, 429 and 5xx). It waits two then four seconds and rechecks the evidence and external state before writing. A conflict stops the run immediately. Keep production running throughout.

## Publication recovery

When reconciling the release ticket, publication accepts plain and angle-bracketed Markdown destinations for the same release, manifest and deployment URLs. A conflicting destination requires investigation before retrying. The publication workflow runs the pinned verifier, so confirm the pin includes this behavior before cutover.

Before enabling publication, pin a reviewed revision supporting `recover`. Configure the operator to receive failed Actions run notifications for **Publish Vakwen Release** and test delivery. Keep original deployment logs, artifacts and main CI evidence available through the recovery window. A failed job emits an error annotation and a run summary. On retry exhaustion the failed step identifies the stage, attempt URL and, once verified, the ticket, version and SHA. If a pending GitHub publication or acknowledgment exhausts retries, the publisher also records the failure on the original ticket when Linear is available.

1. Inspect the original **Deploy Production via Cloudflare WARP** attempt and the protected journal. Copy the successful deployment URL including the numeric attempt, for example `https://github.com/kzokv/vakwen/actions/runs/42/attempts/1`. Do not use a publication or CI run URL. If evidence is missing, expired or conflicting, stop and escalate to the maintainer. Never move a tag, overwrite release notes, delete a release or redeploy to repair publication.
2. In Actions, select **Publish Vakwen Release** → **Run workflow** on the trusted default branch. Supply that original URL as `deployment`. This runs `node scripts/release/publication.mts recover "<deployment attempt URL>"` under the same environment and queue as automatic publication. Use this workflow to serialize all writers. Do not run a concurrent local writer.
3. Check the resulting report against the original release ticket and [verify the version](#verify-a-release). Recovery appends links and a recovery note when synchronization is missing. Replaying a synchronized release leaves the ticket alone. The baseline uses its separate recovery procedure.

| Observed state | Recovery action |
| --- | --- |
| Approved, healthy deployment without confirmation | Revalidate the deployment, stored approval and receipt before atomically confirming and tagging. |
| Confirmed, publication pending | Preserve the tag. Reuse an exact matching release or publish the approved notes. Older confirmed versions never request latest. Subsequent promotions can proceed from the confirmed deployment. |
| Published on GitHub before acknowledgment | Compare the name and body, then acknowledge the existing release. |
| Acknowledged, Linear unavailable | Once service returns, verify the release and repair the original ticket by its stored ID. No new ticket or release is created. |

## Verify a release

Use a full trusted checkout with the deployed Git objects, Git read access to Vakwen origin, the GitHub CLI, and a read-only `GITHUB_TOKEN` with Actions and contents access. Run `node scripts/release/publication.mts verify v1.0.1` with the requested tag, or omit the version for the latest confirmation. The command reads protected history and tags, fetches Git objects, checks the original production attempt against the manifest and compares the GitHub Release with the expected notes and links. It makes no service or ref changes. Baseline verification uses its original successful deployment summary and approved notes.

On success report the version, SHA, ticket, deployment, manifest and release URL. A nonzero exit means the release could not be verified. Review missing, expired or conflicting logs and artifacts with the maintainer. Preserve deployment evidence under the project's retention policy. Never infer success from a tag, a branch tip or a GitHub Release alone.
