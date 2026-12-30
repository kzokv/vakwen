# Vakwen release activation

**Decision on 2026-12-30 — blocked for production.** The isolated rehearsal passed. No production ref, environment, credential, ticket, deployment or notification subscription was changed. This checklist accompanies [ADR-0004](../../docs/003-adr/0004-production-release-approval.md) and [KZO-281](https://linear.app/kzokv/issue/KZO-281).

## Live preflight

Read-only inspection found default branch `main` at `d5aacf00`, `dev` at `581a110e`, both reported unprotected. The only listed ruleset, `protected`, was disabled. No release-history branch or version tags were visible. Merge commits were allowed. The operator had repository admin access, which does not establish the writer's effective access. Production had no deployment branch policy or release-prefixed environment variables or secrets. The publication and review environments were absent, and the publication workflow was absent from the active workflow list. Operator notification delivery, host provenance and writer privileges remain unverified.

Repeat these reads before cutover and record the exact refs and policy IDs in the operator log. Do not record credentials.

```bash
gh api repos/kzokv/vakwen/rulesets --paginate --jq '.[] | [.id,.name,.target,.enforcement]'
for ref in main dev release-history; do
  gh api "repos/kzokv/vakwen/rules/branches/$ref" --jq '.[].type'
done
git ls-remote origin refs/heads/main refs/heads/dev refs/heads/release-history 'refs/tags/v*'
gh api repos/kzokv/vakwen/environments --jq '.environments[] | [.name,.deployment_branch_policy]'
gh workflow list --all
```

Inspect each applicable ruleset with `gh api repos/kzokv/vakwen/rulesets/ID`. Check inclusion, exclusions, enforcement and bypass actors. Investigate any inaccessible result. An absent history ref before baseline still needs a creation policy.

- Protect main and dev with PR and CI gates. Protect workflow changes and verifier pins. Only the maintainer personally merges main PRs. Disable auto-merge on them.
- Restrict history creation and fast-forward updates to the dedicated writer. Restrict version tag creation to that writer. Separately prohibit history force pushes and deletion and version tag replacement and deletion, including by the writer. Confirm the writer cannot change application branches. Test positive atomic history/tag creation and denied unauthorized, rewrite and deletion operations in a disposable repository with equivalent policies. Never probe destructive writes in production.
- Provision [baseline credentials and reader](README.md#before-live-preparation), [production environment and host restrictions](../../docs/002-operations/runbook.md#52-automated-production-deploy), [publication credentials](README.md#automatic-publication) and the review environment below. Check environment branch restrictions against the actual default branch and production dispatch ref. Validate narrowly scoped identities in rehearsal. Keep the production Git writer separate from the read-only reviewer. Verify the protected verifier SHA contains the compatible deploy script, approval, verification and recovery commands.

## Operator delivery settings

The [weekly workflow](../../.github/workflows/release-review.yml) runs Mondays at **09:00 Asia/Taipei** (01:00 UTC, subject to runner delays). It also accepts a manual run on the default branch. Open **Actions → Weekly Vakwen release review → run → Summary**. Report delivery stays in GitHub Actions. It uses the trusted workflow revision and full Git history. Candidate code is data. The job has only Actions, PR and contents read permissions, and no deployment, ticket creation, reservation or publication command. The usual [on-demand preparation](README.md#promotion-preparation) remains a separate explicit request.

Restrict the `release-review` environment to the trusted default branch. Set `LINEAR_REVIEW_READ_TOKEN` to an identity restricted to reading the intended KZO work. Keep write tokens out of this environment. Before setting `REVIEW_MODEL` and `REVIEW_API_KEY`, approve processing of private diffs, PR text, CI metadata and linked issue text with the [OpenAI Responses API](https://developers.openai.com/api/docs/guides/migrate-to-responses). Use a restricted project key and a JSON-capable model. The request disables storage and provides no tools. Confirm organizational data handling, cost limits and summary visibility first. Without approved access retain the blocked report and use the [manual read-only review](../../.agents/skills/vakwen-release/SKILL.md#review). Never put secrets in evidence.

Treat every recommendation as advisory. Check baseline, pending status, commit coverage, linked claims, migration and financial effects. Retain every confirmed deployment attempt and its log. Expired logs block automated review. Missing evidence, a binary or oversized change, uncertain semantics or incomplete CI require manual review. A missing baseline never starts its preparation. When the workflow lands, manually dispatch a dry review and compare refs, ticket counts and PRs before and after. Verify the Monday run and report with the operator.

For recovery use **GitHub Actions failure notifications and the publication job summary only**. In the intended operator account enable Actions failure notifications and confirm delivery for automation-triggered failures using a disposable repository. Check the failed run and original production attempt links in the summary. A summary alone does not prove notification delivery. Do not activate until the operator receives the failure notification. Follow [publication recovery](README.md#publication-recovery) with the original successful deployment attempt. Preserve a healthy deployment and its tag. The release ticket remains the audit record.

## Cutover and first release

1. Freeze production merges and dispatches. Drain outstanding runs. Record the running API and web revisions, main tip and successful production attempt. Resolve any difference, unconfirmed deployment or pending migration first. Verify backups and restore capability. Repeat the isolated rehearsal and close all protection and permission gaps.
2. Stage the reviewed tools and verifier pin from a trusted checkout. Check the workflows actually present on main. Prevent the old automatic deployment path from shipping an untracked commit during bootstrap. Coordinate the first promotion with the maintainer so its head includes the gated workflows. If the new gates are absent from main, disable the old production deployment workflow during the freeze and keep it disabled through the first promotion merge. Never bypass a missing or stale approval.
3. **Separate decision required.** After an explicit live request use [one-time baseline](README.md#one-time-production-baseline) for the current verified production SHA. The maintainer personally posts the exact approval text on the dedicated release ticket. Recheck production before atomic confirmation and tagging. Verify v1.0.0, release notes, tag, manifest and ticket before allowing any production change. Do not backfill, redeploy or take implementation approval as baseline consent.
4. Prepare the first normal dev-to-main proposal against that baseline. Verify scope, required checks, exact candidate CI, snapshot and operational evidence. Require personal merge. Verify the resulting main tree and successful main push CI. If the workflow was disabled for bootstrap, wait for CI completion while disabled, confirm no deployment is running or queued, and inspect the reviewed workflow on main. Re-enable it, check again for queued runs, then dispatch once on main with the exact successful push run ID as `ci_run` only if no deployment started. Check trusted approval and the deployment receipt on both services. Watch for one deployment only. If publication missed the workflow event, use publication recovery with that attempt. Verify the reviewed automatic paths are enabled before lifting the freeze.
5. Run `node scripts/release/publication.mts verify <version>` and repeat without the version. Match both results to the deployed SHA, immutable tag, first confirmation, approved notes, release URL and links on the same Linear ticket. Compare the running images and schema ledger with the receipt. Confirm the next review starts at the new confirmation. Stop and reconcile any gap before resuming normal traffic through the promotion process. Later publication outages can remain pending while subsequent versions use the latest confirmed deployment.

For failed deployments follow [rollback and database checks](../../docs/002-operations/runbook.md#91-automatic-rollback). For an urgent repair use [hotfix and synchronization](README.md#production-hotfix). Pause the review workflow independently if report delivery fails.

## Historical deployment check

The read-only KZO-282 recheck of [December 19, 2026, attempt 2](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2) verified `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2`, matching `main` at inspection. Job `155656331150` reported a successful remote deploy in step 9 from 05:08:00 to 05:24:01 UTC. The production/main summary appeared at 05:23:02 UTC under `UNKNOWN STEP`. Recheck the current attempt and independently verify both running images before baseline preparation.

## Isolated rehearsal evidence

Run `npx vitest run scripts/release infra/scripts/__tests__ --reporter=verbose` in a trusted checkout. On 2026-12-30 the KZO-281 rehearsal passed 110 tests in 11 files. These are separate disposable Git fixtures with simulated service responses, deployment receipts and SSH, not a live end-to-end deployment. The rows follow [KZO-272](https://linear.app/kzokv/issue/KZO-272) in order.

| Scenario | Observable result | Evidence |
| --- | --- | --- |
| 1. Review and preparation | Repeated review kept refs and worktree unchanged, issued only Linear queries and produced the same advisory. An older conflicting deployment, a binary diff and false PR attribution blocked review. Interrupted preparation reused one ticket and draft. | [Weekly](weekly.test.ts), [read-only checks](review.test.ts), [prepare](prepare.test.ts) |
| 2. Baseline | Missing, withdrawn or incorrect approval and mismatched evidence stopped tagging. Two valid publishes yielded one release and unchanged history without deployment. | [Baseline](baseline.test.ts) |
| 3. Compatibility and concurrency | Maintenance and agreed corrections selected patch, optional methods minor, mixed incompatible changes major. Invalid overrides failed. Competing writers retained distinct reservations. | [History](history.test.ts), [review](review.test.ts) |
| 4. Authorization | Matching merge and squash trees accepted the actual SHA. Edited proposals, unexpected merges and wrong CI stopped automatic and manual paths before deployment. | [Production](production.test.ts) |
| 5. Deployment and replay | Failure left no tag. Failed health, migration or mismatched receipt caused no publication. Replay and redeploy retained one release, first manifest and ticket links. | [History](history.test.ts), [publication](publication.test.ts) |
| 6. Interruption | Recovery resumed from deployment, pending tag and lost GitHub create response. A conflicting remote tag stayed unchanged. | [Publication](publication.test.ts) |
| 7. Delayed release and hotfix | Three failed attempts surfaced the original ticket and deployment. Pending v1.2.0 allowed isolated v1.2.1, one sync PR and renewed proposal review. Delayed recovery preserved latest v1.2.1. | [Hotfix](hotfix.test.ts), [publication](publication.test.ts) |
| 8. Trigger and tracker isolation | Trigger checks excluded history pushes. Linear outage recovery repaired only the original ticket, with unchanged refs and one release. | [History](history.test.ts), [publication](publication.test.ts) |
