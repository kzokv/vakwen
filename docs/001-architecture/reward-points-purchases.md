# Reward points purchases — v1 implementation plan

[ADR-0005](../003-adr/0005-redeemed-points-as-non-cash-contributions.md) records the accepted product decisions. The [glossary](../../CONTEXT.md#purchases) defines the terms. This plan proposes the engineering sequence and acceptance tests. All examples use synthetic data.

## First deliverable

Prove one purchase through the domain, memory store, and Postgres before exposing new writes. Use 37 shares at NT$27.05, broker gross NT$1,000, commission NT$1, no tax, confirmed reward points, and explicit cash NT$0. The preview must show calculated gross NT$1,000.85, a review warning, and a derived NT$1,001 redemption. After posting, reload, and replay, expect 37 shares, NT$1,001 cost, one NT$1,001 contribution on trade date, and **one linked settlement row for NT$0** with no balance change. Run a cash-only control with the same broker gross and fees. Its cost is identical and its one debit is NT$1,001.

The first proof exercises three existing failure points.

| Current behavior | Required change |
| --- | --- |
| [Booking](../../apps/api/src/services/portfolio.ts) always calls the cash entry builder. [Memory](../../apps/api/src/persistence/memory.ts) and [Postgres](../../apps/api/src/persistence/postgres.ts) require a linked entry, while the [schema](../../db/migrations/baseline_current_schema.sql) prohibits a zero amount. | Use the approved zero-value exception for fully points-funded purchases. Preserve a single linked settlement through replay. Change both database checks and keep other entry types protected. |
| [Draft previews](../../apps/api/src/services/mcpDrafts.ts), [position replay](../../apps/api/src/services/replayPositionHistory.ts), [snapshot generation](../../apps/api/src/services/snapshotGeneration.ts), and [reporting](../../apps/api/src/services/dashboardReportingCurrency.ts) compute trade value independently. | Resolve facts once and share the calculation across entry, replay, history, and valuation. Retain the original price and broker gross. |
| [MCP history](../../apps/api/src/services/mcpPortfolioRead.ts) and [ticker details](../../apps/api/src/services/tickerDetails.ts) use purchase settlement as booked cost. | Return distinct cash, redemption, and cost amounts. Treat confirmed zero as available in every view. |

## Proposed contracts

Keep deterministic calculations in `libs/domain` and wire types in `libs/shared-types`. API adapters validate input, ownership, and evidence. The domain returns either resolved amounts with provenance or specific review issues. A draft may be incomplete. A posted purchase must reconcile exactly.

| Fact | Input and storage | Read and validation behavior |
| --- | --- | --- |
| Trade details | Retain quantity, price, trade date, fees and tax. Add optional broker gross, actual settlement date and transaction note. Record purchase method as one-time, recurring or unknown. | Show calculated and effective gross separately in preview. Preserve a note on any trade, including sales. Keep raw evidence out of transaction notes and ordinary history. |
| Funding evidence | Record explicit broker evidence or user instruction separately from the final classification. For drafts retain the source reference and distinguish omitted, explicit zero, and supplied amounts. | A note, recurring status, or zero cash alone cannot assert points use. Ambiguous alternative funding requires review. Ordinary legacy purchases retain their existing cash behavior. |
| Cash paid | Accept a nonnegative amount in settlement currency. Track whether broker-provided, manually supplied, or derived. | Return actual cash in `settlementAmount`, including 0 with `settlementAvailable = true`. The signed purchase cash impact is its negative, with zero normalized to 0. |
| Redemptions | An ordered list with stable item identity, individual or aggregate kind, monetary value and provenance, optional free-text program and optional positive points count. Retain aggregate evidence separately. | Sum monetary values once into `pointsRedemptionAmount`. Derive a rate only for an individual redemption with a count. Never add point counts across programs or count an aggregate alongside its replacement. |
| Purchase totals | Compute `bookedCostAmount` from effective gross plus commission and tax. Derive cash-only, points-only, or split from the resolved amounts. | Cash paid plus redemption values must equal cost. Report the points total as the external contribution on trade date. Preserve settlement date separately. |

### Resolution order

1. Validate the account, market, instrument and currency using the existing trade guards. Apply points only to purchases, across all supported markets and instruments. Reject currency mismatches, invalid numeric inputs and unsupported funding sources. Preserve sale accounting.
2. Compute the existing fallback gross from quantity and price. Prefer supplied broker gross, including for cash purchases. Use the effective gross for suggested fees and retain explicit fees. Show discrepancies in preview. Do not impose broker-specific truncation globally.
3. Reconcile in exact decimal units. Proposed precision follows [migration 100](../../db/migrations/100_decimal_booked_charges.sql) for booked monetary amounts, up to four decimal places. Keep the current fallback gross rounding. Use exact scaled arithmetic, reject unsupported precision or overflow, and avoid comparing formatted totals. Preserve existing cash-only behavior with characterization tests.
4. With confirmed funding and exactly one missing monetary amount, derive the residual. Recompute derived draft values when inputs change. Block negative residuals, contradictory evidence, unresolved amounts, or any difference between supplied totals. Accept a confirmed aggregate when its breakdown is unavailable. Never allocate the aggregate by guessing.
5. Return a per-row preview with original, calculated and derived values, warnings, blocking reasons, full cost, signed cash impact and contribution. Group totals by account and currency. Revalidate on confirmation and reject stale inputs. After posting, changes to funding require an amendment.

## Delivery sequence

Review each step separately. Keep new funding inputs disabled until each deployed reader, writer and replay worker understands the new facts. Existing cash-only workflows remain available.

### 1. Domain and shared contracts

- Add a pure purchase resolver and a shared interpretation of posted trade facts. Export both from the [domain package](../../libs/domain/src/index.ts). Keep draft inference separate from reading immutable posted amounts.
- Extend [shared contracts](../../libs/shared-types/src/index.ts) for drafts, posting previews, history, mutation facts, impact summaries, recomputation exclusions and reporting. Cover replacements and explicit clears in patches. Preserve omitted fields on partial edits.
- **Exit check** — the calculation and validation cases in A1–A5, A7, A9 and A10 pass as domain tests. Existing cash-only and sale inputs still work without new fields. A confirmed zero survives serialization.

### 2. Durable facts and storage parity

Depends on step 1.

- Append the next numbered migration in `db/migrations`. Proposed storage uses nullable trade columns for the new purchase facts, note and settlement date, plus an ordered redemption child table keyed to the owning trade. Reuse its currency. Add ownership constraints, stable per-trade item keys, nonnegative amount checks, and an index supporting the trade join. Validate sums across rows inside the write transaction.
- Allow incomplete funding in `ai_transaction_draft_rows` using a versioned draft payload. Carry all evidence and provenance through row cloning, patching, version checks, posting and mutation snapshots. Do not infer historical points, notes or settlement dates from free text. Missing purchase method reads as unknown.
- Extend [store types](../../apps/api/src/types/store.ts), [persistence contracts](../../apps/api/src/persistence/types.ts), and both backends. Include `SnapshotTradeInput`, scoped and full-store loads, batch writes, fee snapshots, owner purge, and draft linkage restoration. Exercise `saveAccountingStoreTx` because it rewrites trade rows and could lose child records.
- **Zero-value settlement migration.** The approved exception changes the checked-in behavior. Inspect the actual constraint definitions on fresh and upgraded schemas. Replace the standalone nonzero check from the [baseline](../../db/migrations/baseline_current_schema.sql) and the negative-only purchase rule in [migration 124](../../db/migrations/124_cash_capital_reduction.sql) through a forward migration. Allow zero only for a linked `TRADE_SETTLEMENT_OUT` from trade settlement. Preserve nonzero, sign, ownership and link rules for every unrelated entry. Enforce the reconciled points-only BUY and matching account, currency and trade at the transactional write boundary. Update the exact constraint verification and recovery logic in `postgres.ts` for pre- and post-migration schemas. Test against malformed constraints.
- **Exit check** — fresh migration, upgrade with pre-existing trades, repeat migration run, round-trip, unrelated full-store save, failure rollback and cross-owner isolation pass. Legacy balances and record counts are unchanged.

### 3. Booking, replay and valuation

Depends on steps 1–2. Complete the first deliverable here.

- Use the resolver in `portfolio.ts`, `cashLedgerService.ts`, `accountingStore.ts` and `replayPositionHistory.ts`. Proposed convention for the approved zero-value exception is **one linked row per fully points-funded purchase**, preserving the existing writer contract. Replace the blanket zero skip with an explicit check for that case. Leave other zero-value behavior alone. Validate missing, duplicate, wrong-sign and wrong-owner entries in both stores.
- Cover `savePostedTrade`, `savePostedTradeTx` and scoped replay. Ensure replay replaces the old settlement instead of appending another one. Keep transaction locks, revision checks, source deduplication, and atomic commits for trades, redemption details, lots, cash and draft confirmations. The contribution is derived from active redemption facts. Never create a separate cash deposit.
- Use the same cost for all weighted-average lot builders and historical boundaries, including later sales, [realized P&L](../../apps/api/src/services/realizedPnlBreakdown.ts), corporate actions, snapshots and reporting-currency cost. Include resolved gross in the snapshot input loaders. Keep existing return formulas, which already subtract cost. Avoid subtracting contributions again.
- Make a zero trade entry a strict no-op in [wallet accounting](../../apps/api/src/services/currencyWalletAccounting.ts), including before balance rounding. Verify balances, currency cost, FX gains and cash-flow summaries stay unchanged.
- **Exit check** — the first deliverable passes across both stores, a complete rebuild, and a later sale. Cash-only control and existing dividend, FX and capital reduction scenarios still pass.

### 4. Corrections and fee safety

Depends on step 3. Complete before enabling writes.

- Extend [posted mutations](../../apps/api/src/services/postedTransactionMutations.ts) to preview and confirm funding changes in place. Bind evidence, all redemption lines and provenance, broker gross, dates and amounts to the existing version, fingerprint and confirmation checks. Include cash, contribution, cost and downstream position changes in the preview and audit. Preserve identity, reason, actor and draft link. Prevent direct PATCH or batch edits from bypassing confirmation.
- Replay from the earliest affected trade date across the original and revised scopes. Rebuild dependent lots, gains, wallet and holding snapshots using existing follow-up scheduling. Check capital reduction and dividend dependencies. Reject invalid dependent sales atomically. Approved deletions remove the active contribution. A sale leaves it intact.
- In [fee recomputation](../../apps/api/src/services/recompute.ts), identify funding conflicts during preview and recheck on confirm. Show excluded trades and differences. Only apply unaffected rows. Preserve the existing behavior of ordinary cash purchases without separately confirmed settlement facts.
- **Exit check** — a confirmed cash-to-points amendment replaces the debit with one zero entry. Repeating it returns the same outcome. Concurrent changes invalidate the preview. A failed write restores every prior fact and projection.

### 5. Entry, drafts and confirmation

Depends on step 3 for integration. Build alongside step 4 using the step 1 contracts.

- Wire estimate, preview, create and AI parse/preview/confirm in [HTTP routes](../../apps/api/src/routes/registerRoutes.ts). Cover [MCP schemas](../../apps/api/src/mcp/tools.ts), [dispatch](../../apps/api/src/mcp/registerMcpRoutes.ts), [by-name adapters](../../apps/api/src/services/mcpNameTools.ts), and draft preflight, creation, review, editing and post. Hold ambiguous rows for clarification. Preserve unsupported-item handling and existing approval boundaries.
- Include the full funding payload in candidate normalization, edit comparisons, review state, preview confirmation, and idempotency checks. Make any funding edit invalidate stale derived values and previews. Preserve the user-facing note for buys and sells. Restrict source excerpts to authorized review.
- In the web purchase form, show one redemption when points are selected, with controls to add or remove lines and enter an aggregate. Keep method independent. Show settlement date, broker gross, cash, contribution, and any difference before submission. Share preview semantics across the AI inbox, ChatGPT draft widget, amendment and deletion screens. Localize labels and accessible errors.
#### Draft review contract

`POST /ai/transactions/parse` accepts one structured JSON trade per line. Extra fields on a free-text trade require clarification. Send corrected proposals to `/ai/transactions/preview`. Return its preview ID, dependency digest and confirmation digest to `/ai/transactions/confirm` with the unchanged proposals for a broker or points purchase.

MCP draft candidates and inbox edits use `brokerGrossAmount` and `pointsFunding`. Omit a patch field to retain it. Use null to clear it. Replace the entire funding object when editing a line. Record `currency` and `evidence` (BROKER_STATEMENT or USER_INSTRUCTION). A zero `cashAmount` is explicit. Omit one monetary component for calculation. Use either single redemption fields or a `redemptions` array of individual lines or one aggregate. Preserve excerpts in authorized draft review only.

Review the posting preview after each edit. Each row shows effective gross, fees, signed cash, points and cost. Groups separate accounts and currencies. Submit current row and batch versions and the returned dependency digest. By-name calls use the exact summary and digest from the corresponding preview. On rejection, refresh and obtain a new approval.

- **Exit check** — identical inputs through direct entry, MCP by ID, and MCP by name give identical totals after editing, preview, posting and reload. Unauthorized scopes, stale requests, and retries cause no extra writes.

### 6. History and Points Contributions

Depends on step 3. Integrate with steps 4–5 for acceptance.

- Align the two web history tables, REST history, ticker details, recent transactions, mutation views and MCP reads. Preserve zero values, note, purchase method, trade and settlement dates, gross, booked cost and payment breakdown. Support filtering by funding and purchase method. Ensure authorized clients receive only their portfolio's records.
- Provide a shared server query for web and MCP. Proposed interfaces are `GET /portfolio/points-contributions` and a read-only `get_points_contributions` tool under existing portfolio access rules. Aggregate active posted purchases **before pagination**. Group by settlement currency and filter by trade date range, account, ticker and program. Keep the query independent of current holdings, price availability and recent-transaction page limits.
- Count a redemption once. A named program filter includes only that program's assigned amounts. Keep **Unknown program** and **Unallocated** separate. A later confirmed breakdown replaces its aggregate. Preserve history after sale and exclude voided or deleted purchases. Keep private notes and evidence out of public shares.
- **Exit check** — account-scoped web and MCP totals match across pages, currencies, corrections and closed positions. No inferred FX rate, duplicate contribution, or profit from the redemption appears.

## Acceptance matrix

Use the same synthetic inputs in domain, API, persistence and UI fixtures where applicable. Currency is TWD unless specified. Each row is an expected result for future implementation.

| Case | Inputs or action | Required observation |
| --- | --- | --- |
| A1 | First deliverable, trade on Jan 6, settle Jan 8 | Gross 1,000, cost 1,001, cash 0, one linked zero entry and 1,001 contribution on Jan 6. No repeat on Jan 8. |
| A2 | A1 as ordinary cash, then omit broker gross | Broker gross gives a 1,001 debit. With no broker gross, the fallback debit is 1,001.85. No points contribution. |
| A3 | Cost 1,001, redemption 1,000, cash omitted | Derive cash 1. Changing omitted cash to explicit zero blocks posting. A 1,002 redemption with zero cash also blocks. |
| A4 | Confirmed points, both amounts missing, or zero cash without evidence | Block. Explicit broker evidence or user instruction plus a known amount allows derivation. A note alone is insufficient. |
| A5 | Cost 1,000, cash 100, program A 600, program B omitted with confirmed participation | Derive 300 for B. A and B keep independent rates. An unknown count leaves its rate unknown. |
| A6 | Replace a confirmed aggregate of 900 with 600 and 300 | No change to contribution, cash or cost. The [ADR reporting fixture](../003-adr/0005-redeemed-points-as-non-cash-contributions.md#attribution-by-reward-program) still totals 9,900. Unknown program stays 1,000 and Unallocated falls to 0. |
| A7 | 3,000 points cover 1,000, then sell the whole position for net 1,200 | Contribution remains 1,000. Gain is 200. No rounding of the rate affects cost. |
| A8 | Recompute A1 commission from 1 to 3 alongside an unaffected trade | Show a 2 shortfall. Skip A1, allow the other trade, and keep the original zero entry. |
| A9 | Gross 10, fee 0.0125, cash 0.0125, points 10 | Exact balance. Cash of 0.0124 must fail. An unrelated zero dividend deduction or FX transfer must still fail. |
| A10 | USD purchase with TWD-only redemption evidence | Block for USD value. Run same-currency cases for every supported market and eligible instrument, plus sale and unsupported funding rejection. |
| A11 | Amend the cash control with broker gross from A2 to A1, retry confirmation, then change back with a new preview | One trade and one settlement per committed state. The first amendment restores 1,001 cash. The second reinstates the 1,001 debit and removes the contribution. Audit records two approved changes. |
| A12 | Attempt cross-owner access, stale preview, injected write failure and duplicate post | No partial or unauthorized state. A successful retry returns the original result. Draft linkage survives. |

## Verification and rollout

1. Start with `npm run test -w libs/domain`. Rebuild the libraries with `npm run build -w @vakwen/config -w libs/domain -w libs/shared-types` before downstream runs. Extend `cashLedgerService.test.ts`, `mcpDrafts.test.ts`, `postedTransactionMutations.test.ts`, `recompute.test.ts`, and `snapshotGeneration.test.ts`. Share fixtures using the [atomicity acceptance pattern](../../apps/api/test/helpers/transactionAtomicityAcceptance.ts).
2. Run memory and managed Postgres scenarios separately. Test fresh schema, existing data, migration recovery, both constraint definitions, duplicate requests, and actual transaction rollback. Add API HTTP coverage for the new contracts and web E2E for entry, amendment and reporting across authorization modes. Run the [eight repository suites](../../AGENTS.md#test-suites) before claiming full regression coverage. Use the managed host or Linux container command specified there.
3. Update the [accounting model](canonical-accounting-model.md), [cash ledger rules](cash-ledger-rules.md), [API notes](backend-db-api.md), web help and MCP descriptions with the implementation. Call out that clients must read booked cost independently of settlement. Verify existing clients with legacy purchases and a new zero-value response.
4. Exercise deployment on a disposable upgraded database. Coordinate schema checks and application versions before migration. Deploy compatible readers, workers, replay and correction paths before enabling new writes. Verify the first deliverable via web and MCP against the same test portfolio. Check for duplicate settlements, unsupported zeros, mismatched totals and changed legacy balances.
5. On regression, disable new funding writes and retain compatible readers and replay workers. Preserve posted facts, audit records and the additive schema. Avoid running an older writer that discards redemptions or recreates a debit. Repair forward and rerun the affected fixtures. Deployment never reclassifies historical purchases. A real correction requires its own reviewed amendment and explicit confirmation.
