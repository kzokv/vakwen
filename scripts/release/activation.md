# Production activation · KZO-285

**Production freeze completed on 2026-12-31 UTC.** The [first production promotion](#first-production-promotion) succeeded. Both automated workflows are enabled and the [temporary SSH reader](#restricted-reader-retirement) remains retired. [KZO-272](https://linear.app/kzokv/issue/KZO-272) stays open for the [first scheduled Codex review and final maintainer sign-off](rollout.md#activation-outcome).

[Linear KZO-285](https://linear.app/kzokv/issue/KZO-285) coordinates activation. KZO-282, KZO-283 and KZO-284 were Done in Linear at inspection. The dedicated baseline ticket is [KZO-286](https://linear.app/kzokv/issue/KZO-286/vakwen-release-v100).

## Freeze record on 2026-12-31 UTC

### Release controls

No main PR or production run was outstanding. Main still contained the legacy deployment triggers without the new gate or publisher. At 05:44:03 the operator added temporary ruleset `30955876`, restricting updates to `refs/heads/main` with no bypass actors. At 05:44:10 the operator disabled only [production deployment](https://github.com/kzokv/vakwen/actions/workflows/deploy.yml) (workflow 239820694). GitHub reported `disabled_manually` and an empty deployment queue. Dev deployment stayed active.

The six permanent [policies](rollout.md#kzo-283-configuration-record) matched rehearsal. Both main-only writer environments retained verifier `465529c1184cefbc0b814b49be03425937424b6d`, the protected dev revision with successful [push CI](https://github.com/kzokv/vakwen/actions/runs/52894713044/attempts/1). The local release tools and workflows matched that revision. The App scope check again found only Vakwen. Each key obtained only Contents write and Metadata read. GitHub confirmed all three test tokens were revoked. The [credential limits](#credential-and-notification-recheck) still apply.

### Live production checks

At 05:44:54 the restricted SSH challenge matched both healthy running services to protected main `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2` and [deployment 50445473387, attempt 2](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2). There were no pending migrations. The 115 live migration names and running API SQL digest matched [KZO-284](production-provenance.md#database-evidence). No invalid indexes or unvalidated constraints were found. The live ledger still had no historical checksums.

### Recovery evidence

The deployment log identified `vakwen_20261219_050814.sql.gz`. Its size, SHA-256 and gzip integrity matched the earlier record. At 05:52:11 the [isolated restore](production-provenance.md#repeat-the-isolated-restore) passed. Of 61 public tables, 14 differed in row count from a read-only production snapshot at 05:50 UTC, including trades, cash-ledger entries and both snapshot tables. The database also showed user activity since December 19. Restoring the deployment backup alone would lose later changes.

With separate permission the operator started an additional PostgreSQL 16.12 dump at 05:50:14 and verified it by 05:51:24. The new file is in the production backup directory on QNAP. Mode was `0600` and owner and group were `1000:1000`. All ten prior deployment backups retained their names, inodes, sizes and modification times. No pruning ran.

| Backup | Bytes | SHA-256 |
| --- | ---: | --- |
| `kzo285-freeze-20261231_055014UTC.sql.gz` | 97,158,143 | `ba564f446b5d224b3af9bfab14dd07c3f2440a4d08698029cc0c42fb1b96841c` |

At 05:58:17 the fresh backup passed the same isolated restore. Both restores ran on PostgreSQL 16.13 through the [pinned SSH tunnel](#trusted-restore-rehearsal) with network-disabled containers and memory-backed storage. Each in-container size, SHA-256 and gzip check passed. Both single-transaction restores and both gzip processes exited 0. Each restored ledger matched all 115 migration names. Both databases had readable, nonempty representative tables, zero invalid indexes and zero unvalidated constraints.

The fresh restore matched the 05:50 production row counts across all 61 public tables. Counts cannot establish row-level equality or cover later writes. The disposable containers were removed, the tunnel closed and the temporary comparison files deleted. No production database was restored.

The separate name keeps the additional backup outside the deployment script's `vakwen_*.sql.gz` retention pattern. Manage its retention explicitly. Production reported WAL archiving off and no streaming replicas or replication slots. External recovery coverage was unverified. Account for later writes before any rollback. See the [database rollback procedure](../../docs/002-operations/runbook.md#91-automatic-rollback).

### Final readback

At 05:56 the saved backup still passed integrity checks and the live database evidence was unchanged. Strict release typechecking and all 133 isolated release and infrastructure tests passed in the freeze window. At 05:57:59 a second restricted challenge matched both services to main and the same deployment attempt. By 05:58:04 GitHub showed unchanged branch tips, the temporary restriction active, production deployment disabled and no open main PR or outstanding production run. No release history branch, version tags or GitHub Releases existed. The weekly check returned `missing baseline` as expected.

### Baseline reservation

After separate authorization, the operator ran only the [baseline preparation](README.md#one-time-production-baseline). At 06:36:58 UTC the sole protected [history entry](https://github.com/kzokv/vakwen/commit/c140d854a1164afd05412075c3724e388923b0c4) reserved v1.0.0 revision 1 on [KZO-286](https://linear.app/kzokv/issue/KZO-286/vakwen-release-v100). Fresh API and web readings matched `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2` and [attempt 2](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2). The reserved notes matched the ticket.

> Vakwen v1.0.0 establishes the compatibility baseline for the version already running in production. It introduces no changes to the application, APIs, financial calculations or stored data. No user action is required.

The preparation token was revoked. No approval, tag, release, promotion or deployment was created during preparation.

The original verifier rejected Linear's automatic links. The revised [approval check](README.md#approval-and-recovery) accepts matching links in the approval sentence and deployment URL. The comment checked at 06:42 UTC contained only the first sentence. The updated verifier continued to reject it.

### Baseline publication

At 06:55:33 UTC the maintainer posted [the complete approval](https://linear.app/kzokv/issue/KZO-286/vakwen-release-v100#comment-4c550794-3dec-46c6-80b9-c0161021e3eb). Two full comments matched revision 1. The operator used the newest one after explicit publication authorization. Local verifier `f9a6093409046d241d3315677eb4db4f89fc1851` accepted the ticket and deployment links. The GitHub environment pins remained at `465529c1184cefbc0b814b49be03425937424b6d`.

At 06:56:59 UTC both live services matched the approved SHA. All 115 migration names, the running SQL digest and the freeze backup integrity checks matched the earlier record. The protected history recorded the approval, the [atomic confirmation and tag](https://github.com/kzokv/vakwen/blob/085aba9dea91af40f2c923ad50883e74e8b029df/history.json) and the [publication acknowledgment](https://github.com/kzokv/vakwen/blob/a52460a648681a807e5051da6332ed2eb5c25bb5/history.json).

GitHub published [v1.0.0](https://github.com/kzokv/vakwen/releases/tag/v1.0.0) at 06:59:11 UTC. Both explicit and latest verification matched KZO-286, the approved notes, the original [production attempt](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2) and `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2`. Ruleset 30929962 blocked tag updates and deletion with no bypass. GitHub reported the separate release immutability flag as false.

The publication wrapper exited with a network error during token revocation after the publisher returned success. Immediate revocation of the repository-scoped App token was unconfirmed. The process exited without persisting the token. Treat it as potentially valid until approximately 07:59 UTC under GitHub's [one-hour installation token lifetime](https://docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app). Do not retry publication for this cleanup error.

At 07:00:06 UTC both running services still matched the tag. No deployment or backfill ran. The temporary main restriction and disabled deployment workflow remained in place. At 07:00:38 UTC the manual weekly preflight recognized v1.0.0 as the published baseline and reported that dev requires review.

### Restricted reader retirement

On 2026-12-31 at 07:06:40 UTC a final restricted challenge matched both services to the baseline. At 07:07:20 the operator removed only the forced-command entry. The entire QNAP `authorized_keys` file matched its pre-installation digest, including both original public keys in their original order. Owner, group and mode were unchanged. A fresh connection offering only the retired identity failed with SSH permission denied while the probe still existed.

The administrator removed the verified root-owned probe. At 07:10:09 the operator confirmed its absence and repeated the denial test. The temporary local key pair, dedicated host pin and configuration, installed reader and settings were removed. A fresh original login still succeeded after cleanup.

GitHub reported the same production `DEPLOY_SSH_KEY` update time before and after retirement (2026-02-28 at 18:47:13 UTC). The secret value was inaccessible. Verification covered the server's exact public keys and GitHub metadata without dispatching a deployment. At 07:10:50 the main freeze remained active, production deployment was disabled, its queue was empty and the most recent run was still 50445473387, attempt 2.

## First production promotion

All times below are UTC on 2026-12-31. The operator removed only temporary ruleset `30955876` before the personal merge. All six [permanent rulesets](rollout.md#kzo-283-configuration-record) remained active. Production deployment stayed disabled through the merge and main push CI.

| Time | Verified event |
| --- | --- |
| 12:06:12 | The maintainer merged [PR #344](https://github.com/kzokv/vakwen/pull/344) without auto-merge. The signed [main commit](https://github.com/kzokv/vakwen/commit/f42d45c528bf2864d9c679f89a7e8fda1eda46d6) was `f42d45c528bf2864d9c679f89a7e8fda1eda46d6`. Its tree matched [revision 2](https://github.com/kzokv/vakwen/blob/887ed0f2fa6d1db04670b17995fdc51ff3651de5/history.json) and reviewed dev commit `e4f0caa41dbaa412d7daefea2e06f2b3a7a20f9d`, the verifier pin in both writer environments. |
| 12:21 | [Push CI 52961551594](https://github.com/kzokv/vakwen/actions/runs/52961551594) passed on the exact main commit. |
| 12:24–12:25 | The deployment queue was empty before and after enabling the workflow and immediately before dispatch. One dispatch on main supplied `ci_run=52961551594`. The verifier [recorded approval](https://github.com/kzokv/vakwen/commit/41d77297a75987f801fa19104b4ef4a817f6c0b4) before the remote deploy. |
| 12:39 | [Deployment 52964179631, attempt 1](https://github.com/kzokv/vakwen/actions/runs/52964179631/attempts/1) succeeded. The job verified the API and web image revisions, both health checks and `125_meta_muse_oauth_client.sql` in `schema_migrations`. The single receipt `production-deployment-52964179631-1` matched the approved snapshot, deployed SHA and CI attempt. |
| 12:40 | [Automatic publication 52966277945, attempt 1](https://github.com/kzokv/vakwen/actions/runs/52966277945/attempts/1) succeeded. The writer [confirmed and tagged v1.0.1](https://github.com/kzokv/vakwen/blob/06ae9979ca5272654131cbe35b42102857671677/history.json), [acknowledged publication](https://github.com/kzokv/vakwen/commit/ee65f531e4bf50cf97531965d22e0f3989acab2d) and linked the release, manifest and deployment on [KZO-287](https://linear.app/kzokv/issue/KZO-287). |

[Verification](README.md#verify-a-release) by explicit version and by latest confirmation returned the same [v1.0.1 release](https://github.com/kzokv/vakwen/releases/tag/v1.0.1), commit, ticket, manifest and attempt. Both queues drained with one deployment and one publication. The manual weekly preflight verified both confirmed releases and exited successfully without output because dev and v1.0.1 had the same tree. The first scheduled execution remains pending.

## Earlier evidence on 2026-12-31 UTC

The following observations predate the freeze. The successful dev run below supersedes the failed run in the KZO-283 record only for this candidate.

### Production

Protected default branch `main` was `d5aacf005582c4e159a013c61a8c1e8b92d4aeb2`. The historical verifier traced the latest successful [deployment, attempt 2](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2) to that SHA. The legacy attempt has no structured receipt. At 03:54 the read-only probe over the existing operator login saw two healthy containers unchanged across the inspection. Both image IDs, build records and attachment digests matched [KZO-284](production-provenance.md#observations-on-2026-12-31-utc) and both revisions matched main. The installed local reader and settings matched the reviewed files.

### Restricted SSH verified

By 05:14 UTC, two fresh challenges through the dedicated Ed25519 key returned the same healthy API and web revisions as main and deployment 50445473387, attempt 2. The QNAP administrator installed the [reviewed probe](baseline-probe.sh) with owner and group 0 and mode `0555`. Its SHA-256 matched `bfb7c4cc3a0d24285ffa3894d2872f6984f74bbe07def5932dd943299023203e` at commit `465529c1184cefbc0b814b49be03425937424b6d`.

The client pins the host key. The server limits this key to one source IP and the forced probe command. It refused a benign command, shell, PTY, SFTP, legacy SCP and both directions of TCP forwarding. The original login still worked and both existing public keys were byte-for-byte unchanged. The GitHub deployment key and SSH daemon settings were untouched.

The restriction applies to this key on an existing account. The account home reported mode `0777`, with `.ssh` at `0700` and `authorized_keys` at `0600`. Review parent-directory access with the host administrator. Revalidate the source if it changes and use the [restricted reader](production-provenance.md#restricted-access-required-before-cutover) for the freeze check. Never fall back to the operator login.

### Database

All 115 migration names through `125_meta_muse_oauth_client.sql` and the running API's numbered SQL file digest matched the [recorded values](production-provenance.md#database-evidence). Zero invalid indexes and zero unvalidated constraints. All ledger checksums were null, so historical execution bytes remain unproven. At 03:57 the deployment dump matched the recorded 97,336,158 bytes and SHA-256 and passed gzip validation. The 02:28 isolated restore was KZO-284 evidence.

### Trusted restore rehearsal

At 05:27 UTC, the source snapshot from [attempt 2](https://github.com/kzokv/vakwen/actions/runs/50445473387/attempts/2) passed the size, SHA-256 and gzip checks again. The live ledger matched the 115 numbered migration names in the deployed Git revision. The operator independently confirmed the physical Mac's SSH host fingerprint and Docker Desktop socket. The VM forwarded a private Unix socket over host-key-pinned SSH and used an isolated Docker client configuration. The default TCP relay stayed unchanged and carried no backup data.

An empty PostgreSQL 16.13 container passed the isolation checks before transfer. A separate temporary container received the compressed backup directly into tmpfs. Networking was disabled, PostgreSQL listened only on a Unix socket, the root filesystem was read-only and there were no host mounts. Swap was disabled for the container. The in-container size, SHA-256 and gzip checks passed at 05:34 UTC.

At 05:35 UTC, gzip and the single-transaction psql restore each exited 0. The restored ledger matched the deployed Git revision and live database through `125_meta_muse_oauth_client.sql` with the [same digest](production-provenance.md#database-evidence). Users, accounts, daily holding snapshots and currency wallet snapshots were readable and nonempty. There were no invalid indexes or unvalidated constraints. Both disposable containers were removed and the temporary tunnel was closed. This proves recovery of the December 19 snapshot only. See the [freeze record](#recovery-evidence) for the newer backup and restore checks.

### Candidate

Protected `dev` was `465529c1184cefbc0b814b49be03425937424b6d`. [Push CI, attempt 1](https://github.com/kzokv/vakwen/actions/runs/52894713044/attempts/1) passed all nine CI checks. Optional Linear advisory sync was skipped. The merge base had the same tree as main. The 12 candidate commits included the new workflows and no migration changes. Recompute for the actual promotion head, including changes after this report.

### Bootstrap

No open PR targeting main appeared in the initial inspection. At 05:16 UTC GitHub still showed both recorded branch tips and no outstanding production deployment. The legacy `deploy.yml` was active on main with automatic and manual triggers. Main lacked the new approval gate and active publisher. No `release-history`, version tags or GitHub Releases were visible. `node scripts/release/weekly.mts` returned `missing baseline`. This snapshot does not establish a freeze.

### Access

All six active [rulesets](rollout.md#kzo-283-configuration-record) matched the [synthetic rehearsal](rollout.md#github-rehearsal) on target, enforcement, conditions, bypass actors and rules. Only App 6473129 has the history creation and fast-forward exception and the version tag creation exception. The App has no bypass for application gates, merge authority, history integrity or tag integrity. Contents write applies across the selected repository. These rules protect the named refs.

GitHub reported one active installation (199629147) on the owner account. A read token with no repository filter listed only `kzokv/vakwen`. Both distinct local App keys separately obtained Vakwen-only tokens with Contents write and Metadata read. Each read the protected dev tip. GitHub confirmed revocation of all three tokens. This checked effective grants and policy configuration without production write probes. The positive and denied Git operation evidence remains the earlier synthetic rehearsal.

Both writer environments restrict deployments to main with admin bypass disabled. The Client IDs matched and both private key secret names were present. No writer settings appeared at repository scope or in `release-review`. The environment secret values are opaque. The checks used the local keys and did not exercise workflow token minting from the stored secrets.

### Verifier pins

At 05:20:45 UTC for `release-publication` and 05:20:48 UTC for `production`, the operator changed only `RELEASE_VERIFIER_SHA` from `9be58d11a31cc6439989b51a9934917e4b0c2299` to `465529c1184cefbc0b814b49be03425937424b6d`. Both values matched on independent readback. The protected dev commit had the same tree as [PR #342](https://github.com/kzokv/vakwen/pull/342)'s reviewed head and passed [push CI](https://github.com/kzokv/vakwen/actions/runs/52894713044/attempts/1). Strict release typechecking and all 34 focused governance, production and publication tests passed. Main, dev and the latest production attempt remained unchanged. No history branch or version tags appeared.

### Rehearsal and delivery

Strict release typecheck passed. The delayed publication and hotfix fixture exceeded 60 seconds in the first run, passed alone, then all 133 tests in 13 files passed with `npx vitest run scripts/release infra/scripts/__tests__ --reporter=verbose --maxWorkers=2`. Rechecked the [synthetic failure](https://github.com/kzokv/vakwen-kzo-283-rehearsal/actions/runs/52875215298/attempts/1), successful operator alert step and matching GitHub email. This reused the [earlier synthetic evidence](rollout.md#github-rehearsal). No new delivery or production writer operations were tested.

### Credential and notification recheck

On 2026-12-31 at 05:39 UTC, the GitHub operator authenticated as the configured maintainer with repository push and admin access. The operator could read the pinned production attempt and deployment job. The separate Mac Keychain operator key read the active human approver, KZO team, KZO-285 and its comments through the Linear release client. The team matched the publication environment. The local reader and settings matched their reviewed copies.

Both writer environments still allowed only main, with admin bypass disabled and the reviewed pins and App client IDs intact. Only `release-publication` contained the Linear updater secret. The reviewer had only the separate read token. No release or Linear settings appeared at repository scope. The operator made no live Linear mutations. The current main branch has no publication workflow to exercise the updater secret. Do not copy it to a test environment, relax branch policies or use a production deployment as a credential test. Stop if an authorized operation later reports a permission failure.

The [private synthetic success, attempt 2](https://github.com/kzokv/vakwen-kzo-283-rehearsal/actions/runs/52875180515/attempts/2) triggered a [new intentional publication failure](https://github.com/kzokv/vakwen-kzo-283-rehearsal/actions/runs/52910031069/attempts/1) via `workflow_run`. The [alert step](https://github.com/kzokv/vakwen-kzo-283-rehearsal/actions/runs/52910031069/job/163804995536) succeeded. Its summary linked to the failed attempt and the correct original attempt. The job finished at 05:39:21 UTC. The operator inbox received the authenticated GitHub notification for that exact run and recipient `kzokv` at 05:39:42 UTC. The synthetic workflows had empty permissions and used no release credentials.

Strict release typechecking and the repeated isolated suite passed all 133 tests in 13 files. The pinned production alert script also passed three local checks with synthetic inputs. Automatic and manual events linked to the correct attempts and recovery guide. An invalid deployment URL was excluded. The live production workflow remained active with the same December 19 deployment as its most recent run.

### Weekly review

The Codex schedule was active for Monday 09:00 Asia/Taipei with no recorded runs. First run due 2027-01-04. The operator replaced the ticket's Monday Actions summary with [Codex delivery](rollout.md#operator-delivery-settings). Publication failures still use Actions notifications and job summaries.

## Before establishing v1.0.0

Completed for [v1.0.0](#baseline-publication). Do not repeat preparation or publication.

Use the [cutover sequence](rollout.md#cutover-and-first-release) in order. Record timestamps, full SHAs, rule IDs, attempt URLs and decisions in the operator log. Stop on missing or inconsistent evidence. Keep credentials, private keys and database contents out of the log.

1. **Maintain the freeze.** Before proceeding, verify both [release controls](#release-controls), empty queues, approved verifier pins, writer scope and the protected branch tips. Refresh the restricted read and deployment evidence. Check for migration, backup or workflow changes. Repeat the relevant rehearsals on drift. If the window must end early, reconcile queues, refs and workflow state with the maintainer before restoring the prior controls.
2. **Wait for personal approval and publication authorization.** The maintainer personally posts the exact returned approval text as a new comment on KZO-286. Leave the managed description alone. On explicit authorization, follow [approval and recovery](README.md#approval-and-recovery) using the comment ID. Recheck the author, ticket, full text and live evidence immediately before atomic confirmation and tagging. A changed SHA, deployment attempt or notes requires a fresh revision and approval on the same ticket. Match v1.0.0, manifest, immutable tag, release notes and original ticket without redeployment or backfill.

The [one-time reader retirement](#restricted-reader-retirement) is complete. Keep it retired during normal releases.

## After establishing v1.0.0

The one-time promotion and reconciliation below are complete. Follow the [remaining sign-off steps](rollout.md#activation-outcome) for KZO-272.

1. **Promote once.** After the baseline is verified, review the exact dev candidate and its push CI. On explicit request, [prepare the dev-to-main proposal](README.md#promotion-preparation). Verify the reservation, reviewed snapshot, PR gates and operational risks before merge. Immediately before the maintainer personally merges the approved PR, obtain authorization to remove only temporary ruleset 30955876. Recheck all six permanent policies and keep production deployment disabled through the merge and main push CI. Never enable auto-merge. Verify the merged tree and successful push CI for that exact main SHA. Inspect the new workflows on main and check the queue before and after re-enabling deployment. Dispatch once with the exact push CI run ID as `ci_run` only if no deployment started or is queued.
2. **Reconcile before lifting the freeze.** Record exactly one healthy deployment, migration and receipt. [Verify publication](README.md#verify-a-release) by explicit version and latest confirmation against both running services, SHA, tag, manifest, release and ticket. If publication is interrupted, [recover publication](README.md#publication-recovery) from the original attempt without redeploying. Verify the next comparison starts at the new confirmation. Check the first scheduled Codex run, its identity and delivery, operator notifications and both automatic workflows before closing activation. Escalate any gap and keep [KZO-272](https://linear.app/kzokv/issue/KZO-272) open for maintainer sign-off.
