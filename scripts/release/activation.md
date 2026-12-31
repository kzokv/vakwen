# Production activation · KZO-285

**Hold before the freeze.** The next step is a separately authorized maintenance window to [restrict the SSH reader](production-provenance.md#restricted-access-required-before-cutover). The operator's general login can inspect production but cannot enforce the reader's access boundary. Do not disable deployment while waiting for those prerequisites.

[Linear KZO-285](https://linear.app/kzokv/issue/KZO-285) coordinates activation. KZO-282, KZO-283 and KZO-284 were Done in Linear at inspection. Their operational prerequisites below remain open. No freeze, configuration change, baseline reservation, promotion, deployment or publication was performed during this preflight.

## Evidence collected on 2026-12-31 UTC

The production inspection was read-only. Repeat it during the freeze. The successful dev run below supersedes the failed run in the KZO-283 record only for this candidate.

### Production

Protected default branch `main` was `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2`. The historical verifier traced the latest successful [deployment, attempt 2](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2) to that SHA. The legacy attempt has no structured receipt. At 03:54 the read-only probe over the existing operator login saw two healthy containers unchanged across the inspection. Both image IDs, build records and attachment digests matched [KZO-284](production-provenance.md#observations-on-2026-12-31-utc) and both revisions matched main. The installed local reader and settings matched the reviewed files. The dedicated SSH configuration was absent.

### Database

All 115 migration names through `125_meta_muse_oauth_client.sql` and the running API's numbered SQL file digest matched the [recorded values](production-provenance.md#database-evidence). Zero invalid indexes and zero unvalidated constraints. All ledger checksums were null, so historical execution bytes remain unproven. At 03:57 the deployment dump matched the recorded 97,336,158 bytes and SHA-256 and passed gzip validation. The successful isolated restore at 02:28 was KZO-284 evidence. No new restore was performed over the unverified Docker TCP connection.

### Candidate

Protected `dev` was `465529c1184cefbc0b814b49be03425937424b6d`. [Push CI, attempt 1](https://github.com/kzokv/vakwen/actions/runs/52894713044/attempts/1) passed all nine CI checks. Optional Linear advisory sync was skipped. The merge base had the same tree as main. The 12 candidate commits included the new workflows and no migration changes. Recompute for the actual promotion head, including changes after this report.

### Bootstrap

No open PR targeting main or outstanding production deployment appeared in the reads. The legacy `deploy.yml` was active on main with automatic and manual triggers. Main lacked the new approval gate and active publisher. No `release-history`, version tags or GitHub Releases were visible. `node scripts/release/weekly.mts` returned `missing baseline`. This snapshot does not establish a freeze.

### Access

All six active [rulesets and environment branch policies](rollout.md#kzo-283-configuration-record) matched the recorded scopes and exceptions. Only `kzokv` had admin access. Auto-merge was off. The writer environments contained the expected App setting and secret names. Both `RELEASE_VERIFIER_SHA` values remained `9be58d11a31cc6439989b51a9934917e4b0c2299`. The deploy script and the production and publication commands matched dev, but that revision predates the App workflow changes and the reader. Personal GitHub credentials could not enumerate the installation. Secret names do not prove usable credentials.

### Rehearsal and delivery

Strict release typecheck passed. The delayed publication and hotfix fixture exceeded 60 seconds in the first run, passed alone, then all 133 tests in 13 files passed with `npx vitest run scripts/release infra/scripts/__tests__ --reporter=verbose --maxWorkers=2`. Rechecked the [synthetic failure](https://github.com/kzokv/vakwen-kzo-283-rehearsal/actions/runs/52875215298/attempts/1), successful operator alert step and matching GitHub email. This reused the [earlier synthetic evidence](rollout.md#github-rehearsal). No new delivery or production writer operations were tested.

### Weekly review

The Codex schedule was active for Monday 09:00 Asia/Taipei with no recorded runs. First run due 2027-01-04. The operator replaced the ticket's Monday Actions summary with [Codex delivery](rollout.md#operator-delivery-settings). Publication failures still use Actions notifications and job summaries.

## Evidence to collect before advancing

Use the [cutover sequence](rollout.md#cutover-and-first-release) in order. Record timestamps, full SHAs, rule IDs, attempt URLs and decisions in the operator log. Stop on missing or inconsistent evidence. Keep credentials, private keys and database contents out of the log.

1. **Close the access gaps.** Verify the restricted key accepts the challenge and denies arbitrary commands, shells, PTYs and forwarding. Reconfirm App 6473129 is installed only on Vakwen with Contents write and Metadata read. Recheck effective permissions against equivalent disposable policies and notification delivery. Stage the reviewed verifier and workflows from a trusted checkout. Verify both environment pins against the final protected revision. Confirm the scheduled Codex run and delivery identity.
2. **Coordinate the freeze.** Record the maintainer's freeze on production merges and dispatches. Drain outstanding runs and inspect the workflows now on main. If main still lacks the new gates, disable the legacy deployment workflow while frozen, recheck the queue and keep it disabled through the first promotion merge and its main push CI. Repeat the live preflight, restricted reader, attempt verification, migration and backup checks. Repeat the isolated restore on a trusted local or authenticated encrypted Docker connection. Account for writes since the snapshot. If the window must end early, reconcile queued work, refs and workflow state with the maintainer before resuming production changes.
3. **Stop for live authorization.** Only on an explicit request, [prepare the baseline](README.md#one-time-production-baseline) on one dedicated Linear ticket with the verified running SHA and exact notes. The maintainer personally posts the returned approval text. Recheck evidence before atomic confirmation and tagging. Match v1.0.0, manifest, immutable tag, release notes and original ticket without redeployment or backfill.
4. **Promote once.** After the baseline is verified, review the exact dev candidate and its push CI. On explicit request, [prepare the dev-to-main proposal](README.md#promotion-preparation). Verify the reservation, reviewed snapshot, PR gates and operational risks before merge. Only the maintainer personally merges into main. Never enable auto-merge. Verify the merged tree and successful push CI for that exact main SHA. If deployment stayed enabled, monitor the automatic run. Only if disabled for bootstrap, inspect the new workflows on main and check the queue before and after re-enabling. In that case dispatch once with the exact push CI run ID as `ci_run` only if no deployment started or is queued.
5. **Reconcile before lifting the freeze.** Record exactly one healthy deployment, migration and receipt. [Verify publication](README.md#verify-a-release) by explicit version and latest confirmation against both running services, SHA, tag, manifest, release and ticket. If publication is interrupted, [recover publication](README.md#publication-recovery) from the original attempt without redeploying. Verify the next review starts at the new confirmation, notification delivery works and both automatic workflows are enabled. Escalate any gap and keep [KZO-272](https://linear.app/kzokv/issue/KZO-272) open for maintainer sign-off.
