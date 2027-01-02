# Reward purchase rollout and recovery

Use only synthetic portfolios in a disposable environment. This rehearsal covers software compatibility. It does not authorize deployment or historical account changes. See [the accounting model](../001-architecture/canonical-accounting-model.md#reward-funding) and [API contract](../001-architecture/backend-db-api.md).

## Release order

1. Keep the API allowlist empty and the web control disabled. Capture a restorable backup. Record user, account, trade, lot and cash entry IDs and counts, open quantities, cost and wallet balances by account and currency.
2. Run the normal migrator through 126 (purchase context), 127 (lot precision), 128 (points settlement) and 129 (wallet precision). Drain writers first and allow time for an exclusive table lock and possible rewrite of `currency_wallet_snapshots`. Verify `balance_native` is `numeric(22,4)`. Run it again. Compare the snapshot before accepting writes. Old trades must have no invented purchase context or payment. Stop on drift, missing migration checksums for 126–129 or an unvalidated constraint.
3. Verify both `cash_ledger_entries_amount_check` and `ck_cash_ledger_entries_entry_type_amount_direction` and the enabled `check_points_settlement` trigger. A zero debit must belong to a matching BUY with confirmed evidence and zero cash. Reject wrong signs, unrelated zeros, currency mismatches and broken references.
4. Upgrade every reader, writer, worker and replay process before enabling funding. Drain old processes. Build the web client with `NEXT_PUBLIC_POINTS_PURCHASES=true` for the trial. Set `POINTS_PURCHASE_ACCOUNT_IDS` on every API replica to the synthetic account ID only. Confirm that other accounts still reject funding.
5. Check the reconciliation below before expanding access. Stop on any discrepancy. A client flag alone cannot prevent API or MCP writes.

## Docker trial

Use the same environment file for Compose interpolation (`--env-file`) and the API service (`APP_ENV_FILE`, absolute path). Local, dev and production Compose pass `NEXT_PUBLIC_POINTS_PURCHASES` to both web build and runtime. The flag defaults to `false`. Changing it requires rebuilding and recreating the web container. Account IDs and pause settings belong only in the API environment. Recreate every API replica after changing them. A restart alone retains the old container environment.

For a disposable trial, obtain the brokerage account ID from authenticated `GET /accounts`. Set the web flag to `true`, allow only that ID and set the pause flag to `false`. Sign in through OAuth and verify the purchase form, ChatGPT draft widget and amendment controls against the same upgraded portfolio. Post the 1,001 control, verify the contribution through MCP and confirm a second account is denied. Check the supported market and instrument combinations before expanding access. Confirm a price of 10.004 fails even with a broker gross, while a charge of 0.0125 survives wallet replay and reload. Record the image versions and results separately from the memory and managed database suites.

## Pause and recover

Drain in-flight writes and set `POINTS_PURCHASE_NEW_WRITES_PAUSED=true` across API instances. Recreate containers or restart host processes with the new environment and verify direct posting, a previously reviewed draft and a cash-to-points amendment all fail with `points_paused`. Keep the allowlist and web controls for audited corrections on existing funded purchases. Reads, replay and reporting must continue. Clearing the allowlist also blocks funding corrections with `points_disabled`.

Keep the forward schema and compatible binaries while any funded trades exist. If migration state is inconsistent, stop writers, preserve a snapshot and run the normal migrator on a restored copy first. Compare checksums, guards, identities, settlements, holdings and reports after two runs. The test simulates a missing ledger record only in its disposable database. Never delete migration records to force a repair. Escalate checksum or data differences for a reviewed forward fix. Restore a verified backup only with a plan to reconcile later writes. Resume by clearing the pause after reconciliation and a fresh review of pending changes.

## Reconciliation evidence

Run `npm run test:integration:full:host` on the host using the managed Postgres and Redis stack. The transaction atomicity suite covers a fresh database and the following upgrade scenario in `transactionAtomicityAcceptancePostgres.integration.test.ts`.

| Checkpoint | Expected result in TWD |
| --- | --- |
| Through 125, then twice through 129 | Same user and account IDs, one legacy purchase, one lot costing 100 and one debit of 100 |
| MCP review, retry, direct cash control, history and replay | Both purchases book 1,001 including commission. Each has one settlement, zero for the recurring purchase and −1,001 for the control |
| Fee recomputation and backdated sale | Exclude a 2 difference on the funded trade. Control debit becomes 1,003. Selling the first purchase realizes 200 |
| Additional 7,999 redemption and approved control correction | Control debit becomes 103. REST and MCP totals equal 9,900, including A 6,000, B 2,000, unknown 1,000 and unallocated 900 |
| Pause, allocate 600 and 300, retry and rebuild | A 6,600 and B 2,300. Unknown remains 1,000. Total stays 9,900. Wallet increases 1,098 from opening, realized FX stays zero, remaining test position has 38 shares costing 9,002 |
| Recover migration 128 and restart | Five trades retain payment facts and linked settlements. IDs, cost and balance match the pre-recovery snapshot |

The companion amendment tests cover failed commits, competing previews, owner checks and audit linkage. The upgraded scenario uses the MCP draft service and web history API. Browser and HTTP contract tests run separately against memory fixtures. The inbox browser test reloads the recurring reward and cash rows together after MCP draft review. The single-currency scenario has no FX movement. A second wallet replay adds synthetic FX transfers and checks that the existing USD 2 gain survives the correction. See the KZO-299 PR for actual suite outcomes and retries.
