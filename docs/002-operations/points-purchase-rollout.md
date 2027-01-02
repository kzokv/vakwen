# Reward purchase rollout and recovery

Use only synthetic portfolios in a disposable environment. This rehearsal covers software compatibility. It does not authorize deployment or historical account changes. See [the accounting model](../001-architecture/canonical-accounting-model.md#reward-funding) and [API contract](../001-architecture/backend-db-api.md).

## Release order

1. Inventory the old account grants and pause state before disabling the legacy writers. Keep funding off during the upgrade. Capture a restorable backup. Record user, account, trade, lot and cash entry IDs and counts, open quantities, cost and wallet balances by account and currency.
2. Run the normal migrator through 126 (purchase context), 127 (lot precision), 128 (points settlement) 129 (wallet precision) and 130 (reward funding policy). Drain writers first and allow time for an exclusive table lock and possible rewrite of `currency_wallet_snapshots`. Verify `balance_native` is `numeric(22,4)`. Run it again. Compare the snapshot before accepting writes. Old trades must have no invented purchase context or payment. Stop on drift, missing migration checksums for 126–130 or an unvalidated constraint.
3. Verify both `cash_ledger_entries_amount_check` and `ck_cash_ledger_entries_entry_type_amount_direction` and the enabled `check_points_settlement` trigger. A zero debit must belong to a matching BUY with confirmed evidence and zero cash. Reject wrong signs, unrelated zeros, currency mismatches and broken references.
4. Upgrade every reader, writer, worker and replay process before enabling funding. Drain all old processes. Remove `POINTS_PURCHASE_ACCOUNT_IDS`, `POINTS_PURCHASE_NEW_WRITES_PAUSED` and `NEXT_PUBLIC_POINTS_PURCHASES` from deployment environments and builds. The new binaries ignore them. An old API can still accept legacy grants, so do not run mixed writers.
5. Verify **Admin Settings → Reward funding** shows **Off**. Migration 130 inserts one policy and never overwrites an existing policy. No legacy grant is imported. Saving changes does not rewrite trades.

## Reconcile historical wallets before accepting writes

Migration 129 widens the column. It leaves existing snapshot amounts unchanged. Cash-only settlements since migration 100 can contain fractional cents even with funding off.

1. On an isolated restore, run the [read-only wallet check](../../db/checks/wallet-reconciliation.sql) before and after the upgrade. It follows active accounts and excludes both sides of reversals. Record each affected owner, account and currency, the first fractional date, and any missing, extra or unequal daily snapshots.
2. Stop for any `first_fx_overdraft`. A later credit may hide an earlier shortfall. Review the original transfer and account records before any correction. Never round up the balance or insert a balancing entry to force replay.
3. For each affected owner, run [generateCurrencyWalletSnapshots](../../apps/api/src/services/currencyWalletSnapshotGeneration.ts) from the upgraded application against the restored database. Rebuild the complete history twice. Compare ledger IDs and amounts, daily balances, weighted-average rates and realized FX gains. Review changes from the first fractional movement onward. Stop on any replay failure, ledger mutation, unexplained FX difference or disagreement between runs.
4. Recheck the report. Fractional histories remain listed after a successful rebuild. Require zero mismatched days and no FX overdrafts. This query checks cash, so verify FX rates and gains separately.

The managed KZO-301 rehearsal starts at migration 125 with a 100.0025 purchase and linked FX transfers. The old TWD balance of 100 becomes 99.9975, with weighted USD cost 0.03099999 and realized gain USD 0.30. It also checks that an overdrawn historical transfer cannot replace previously published snapshots.

## Review and migrate access

1. Map the saved brokerage IDs to owners using the authenticated account inventory for each portfolio. Review every other account belonging to that owner. Enabling one owner includes **all current and future brokerage accounts**. Leave ambiguous or account-only grants disabled until that broader scope is approved.
2. Open **Reward funding** (`/admin/settings?tab=reward-funding`), choose **Selected owners**, search by name or email and verify the displayed identity and ID. Add the approved owners. An empty selection grants nothing. To preserve a previous pause, check **Pause new funding** before saving. **All owners** includes future owners and needs a separate rollout decision.
3. Save once and check the admin audit history for the administrator, timestamp and before/after audience and pause state. On conflict or uncertain save, reload and compare the effective policy before retrying. A saved change applies across API replicas without a build, restart or redeployment. Reload open forms and refresh ChatGPT drafts. Delegates need existing permissions on the portfolio they are acting for.
4. In the disposable trial, sign in through OAuth and check the purchase form, ChatGPT draft widget and amendment controls for owner A. Post the 1,001 control and a split purchase in a newly created brokerage account. Confirm owner B is denied. Check contributions through MCP and compare the reconciliation below. Confirm a price of 10.004 fails even with a broker gross, while a charge of 0.0125 survives wallet replay and reload. Stop on discrepancies.

## Pause and recover

Save **Pause new funding** to reject direct posting, previously reviewed drafts and cash-to-points amendments with `points_paused`. Eligible owners retain audited corrections of funded purchases. Remove an owner or select **Off** to block both new funding and corrections with `points_disabled`. Existing holdings, settlement history, cash trades, replay and reports remain available. If the policy cannot be read, funding fails closed. Restore database connectivity and verify the persisted policy before retrying. Use the last audited settings to explicitly restore a reviewed audience.

Keep the forward schema and compatible binaries while any funded trades exist. If migration state is inconsistent, stop writers, preserve a snapshot and run the normal migrator on a restored copy first. Compare checksums, guards, identities, settlements, holdings and reports after two runs. The test simulates a missing ledger record only in its disposable database. Never delete migration records to force a repair. Escalate checksum or data differences for a reviewed forward fix. Restore a verified backup only with a plan to reconcile later writes. Resume by clearing the pause after reconciliation and a fresh review of pending changes.

## Reconciliation evidence

Run `npm run test:integration:full:host` on the host using the managed Postgres and Redis stack. The transaction atomicity suite covers a fresh database and the following upgrade scenario in `transactionAtomicityAcceptancePostgres.integration.test.ts`.

| Checkpoint | Expected result in TWD |
| --- | --- |
| Through 125, then twice through 130 | Same user and account IDs, one legacy purchase, one lot costing 100 and one debit of 100 |
| MCP review, retry, direct cash control, history and replay | Both purchases book 1,001 including commission. Each has one settlement, zero for the recurring purchase and −1,001 for the control |
| Fee recomputation and backdated sale | Exclude a 2 difference on the funded trade. Control debit becomes 1,003. Selling the first purchase realizes 200 |
| Additional 7,999 redemption and approved control correction | Control debit becomes 103. REST and MCP totals equal 9,900, including A 6,000, B 2,000, unknown 1,000 and unallocated 900 |
| Pause, allocate 600 and 300, retry and rebuild | A 6,600 and B 2,300. Unknown remains 1,000. Total stays 9,900. Wallet increases 1,098 from opening, realized FX stays zero, remaining test position has 38 shares costing 9,002 |
| Recover migration 128 and restart | Five trades retain payment facts and linked settlements. IDs, cost and balance match the pre-recovery snapshot |

The companion amendment tests cover failed commits, competing previews, owner checks and audit linkage. The upgraded scenario uses the MCP draft service and web history API. Browser and HTTP contract tests run separately against memory fixtures. The inbox browser test reloads the recurring reward and cash rows together after MCP draft review. The single-currency scenario has no FX movement. A second wallet replay adds synthetic FX transfers and checks that the existing USD 2 gain survives the correction. See the KZO-299 PR for actual suite outcomes and retries.
