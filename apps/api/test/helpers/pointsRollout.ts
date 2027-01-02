import { setRewardFunding } from "./rewardFunding.js";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import type { SubmittedPointsFunding } from "@vakwen/shared-types";
import type { buildApp } from "../../src/app.js";
import { buildCurrencyWalletSnapshots } from "../../src/services/currencyWalletSnapshotBuilder.js";
import { getPointsContributions } from "../../src/services/mcpPortfolioRead.js";
import { createTransactionDraftBatch, getTransactionDraftPostingPreview, postTransactionDraftRows } from "../../src/services/mcpDrafts.js";
import { replayPositionHistory } from "../../src/services/replayPositionHistory.js";
import { draftContext } from "./draftContext.js";
import { rewardPurchaseFixture } from "./fixtures.js";

type App = Awaited<ReturnType<typeof buildApp>>;
const userId = "user-1";
const ticker = "8477";

// Replay persisted settlements with an independent FX gain as a regression control.
async function verifyWalletGain(app: App, accountId: string, balance: number) {
  const entries = await app.persistence.getCashLedgerEntriesForWalletReplay(userId);
  const snapshots = buildCurrencyWalletSnapshots([
    { id: "in", accountId, currency: "TWD", entryDate: "2025-12-30", entryType: "FX_TRANSFER_IN", amount: 5000, fxRateToUsd: 0.03 },
    { id: "out", accountId, currency: "TWD", entryDate: "2025-12-31", entryType: "FX_TRANSFER_OUT", amount: -1000, fxRateToUsd: 0.032 },
    ...entries,
  ], { userId, generatedAt: new Date().toISOString(), generationRunId: randomUUID() });
  expect(snapshots.at(-1)).toMatchObject({ balanceNative: balance + 4000, realizedFxPnlLifetime: 2 });
}

export async function verifyPointsRollout(app: App, replica = app.persistence) {
  const { persistence } = app;
  await persistence.upsertInstruments(userId, [{ ticker, marketCode: "TW", type: "STOCK", name: "Synthetic rollout" }]);
  const load = () => persistence.loadStore(userId);
  const store = await load();
  const account = store.accounts[0]!;
  const accountId = account.id;
  const opening = store.accounting.facts.cashLedgerEntries.reduce((total, row) => total + row.amount, 0);
  const profile = store.feeProfiles.find(item => item.id === account.feeProfileId)!;
  profile.boardCommissionRate = 0;
  profile.minimumCommissionAmount = 1;
  await persistence.saveStore(store);
  await persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
  const deps = { app, requestContext: draftContext(app), tradingCalendar: app.tradingCalendarCache };
  const post = (url: string, payload: object) => app.inject({ method: "POST", url, payload, headers: { "idempotency-key": randomUUID() } });
  const buy = { accountId, ticker, marketCode: "TW", type: "BUY", quantity: 37, unitPrice: 27.05,
    priceCurrency: "TWD", brokerGrossAmount: 1000, tradeDate: "2026-01-06" } as const;
  const pointsFunding = { evidence: "BROKER_STATEMENT", currency: "TWD", program: "A", cashAmount: 0 } as const;
  const report = async () => {
    const rest = (await app.inject({ method: "GET", url: "/portfolio/points-contributions?limit=1" })).json();
    const mcp = await getPointsContributions(deps, { limit: 1, offset: 0 });
    expect(mcp).toMatchObject(rest);
    return rest.totals;
  };
  expect(await replica.getRewardFundingPolicy()).toMatchObject({ mode: "off", version: 0 });
  await setRewardFunding(app.persistence);
  try {
    const { batch } = await createTransactionDraftBatch(deps, { candidates: [{ ...buy, rowNumber: 1, recordType: "trade",
      pointsFunding, purchaseMethod: "RECURRING", settlementDate: "2026-01-08", note: "Synthetic recurring order" }] });
    const [saved] = await persistence.listAiTransactionDraftRows(batch.id);
    for (const amount of [undefined, 1001.4]) {
      const invalid = await app.inject({ method: "PATCH", url: "/ai/transaction-drafts/" + batch.id + "/rows/" + saved!.id,
        payload: { expectedVersion: saved!.version, patch: { quantity: 100, unitPrice: 10.004, brokerGrossAmount: null,
          pointsFunding: { ...pointsFunding, amount } } } });
      expect(invalid.statusCode, invalid.body).toBe(400);
    }
    const preview = await getTransactionDraftPostingPreview(deps, { batchId: batch.id });
    expect(preview.rows).toMatchObject([{ bookedCostAmount: 1001, netCashImpactAmount: 0, pointsRedemptionAmount: 1001 }]);
    const row = (await persistence.listAiTransactionDraftRows(batch.id))[0]!;
    const confirm = () => postTransactionDraftRows(deps, { batchId: batch.id, expectedBatchVersion: preview.batchVersion,
      rowIds: [row.id], expectedRowVersions: [{ rowId: row.id, expectedVersion: row.version }],
      capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, idempotencyKey: "synthetic-rollout" });
    await setRewardFunding(replica, ["user-1"], true);
    await expect(confirm()).rejects.toMatchObject({ code: "points_paused" });
    await setRewardFunding(app.persistence, ["user-1"], false);
    const posted = await confirm();
    expect(await confirm()).toEqual(posted);
    const fundedId = posted.createdTransactionIds[0]!;
    const control = await post("/portfolio/transactions", { ...buy, tradeDate: "2026-01-08" });
    expect(control.statusCode, control.body).toBe(200);
    const cashId = control.json().id;
    const replay = () => replayPositionHistory(persistence, userId, accountId, ticker, { marketCode: "TW" });
    await replay();
    const history = (await app.inject({ method: "GET", url: "/transactions/history?ticker=" + ticker })).json();
    expect(history.items).toMatchObject([
      { id: cashId, bookedCostAmount: 1001, cashImpactAmount: -1001 },
      { id: fundedId, bookedCostAmount: 1001, cashImpactAmount: 0, purchaseMethod: "RECURRING", settlementDate: "2026-01-08" },
    ]);
    const verifyCash = async (amount: number) => {
      const ledger = (await load()).accounting.facts.cashLedgerEntries;
      expect(ledger.filter(item => item.relatedTradeEventId === fundedId)).toMatchObject([{ amount: 0 }]);
      expect(ledger.filter(item => item.relatedTradeEventId === cashId)).toMatchObject([{ amount }]);
    };
    await verifyCash(-1001);
    const fees = await load();
    fees.feeProfiles.find(item => item.id === profile.id)!.minimumCommissionAmount = 3;
    await persistence.saveStore(fees);
    const estimate = await post("/portfolio/recompute/preview", { accountId, mode: "RECALCULATE_CALCULATED", ticker });
    expect(estimate.json()).toMatchObject({ fundingExclusions: [{ tradeEventId: fundedId, differenceAmount: 2 }], counts: { changed: 1 } });
    const { jobId, fingerprint } = estimate.json();
    const recomputed = await post("/portfolio/recompute/confirm", { jobId, fingerprint });
    expect(recomputed.statusCode, recomputed.body).toBe(200);
    await expect.poll(async () => (await persistence.getCurrencyWalletSnapshotsForAccount(userId, accountId, "2026-01-08", "2026-01-08"))[0]?.balanceNative,
      { timeout: 10_000 }).toBe(opening - 1003);
    await verifyCash(-1003);
    await verifyWalletGain(app, accountId, opening - 1003);
    const sale = await post("/portfolio/transactions", { ...buy, type: "SELL", tradeDate: "2026-01-07",
      brokerGrossAmount: undefined, unitPrice: 33, commissionAmount: 20, taxAmount: 0 });
    expect(sale.statusCode, sale.body).toBe(200);
    const extra = await post("/portfolio/transactions", { ...buy, tradeDate: "2026-01-09", quantity: 1, unitPrice: 7999,
      brokerGrossAmount: undefined, commissionAmount: 0, taxAmount: 0, pointsFunding: {
        evidence: "USER_INSTRUCTION", currency: "TWD", cashAmount: 0, redemptions: [
          { kind: "INDIVIDUAL", id: "a", amount: 4999, program: "A" }, { kind: "INDIVIDUAL", id: "b", amount: 2000, program: "B" },
          { kind: "INDIVIDUAL", id: "unknown", amount: 1000 },
        ],
      } });
    expect(extra.statusCode, extra.body).toBe(200);
    const mutate = (action: string, payload: object) => post("/portfolio/transactions/mutations/" + action, payload);
    const amend = async (funding: SubmittedPointsFunding) => {
      const build = () => mutate("update-preview", { reason: "Synthetic statement correction", items: [{ transactionId: cashId, patch: { pointsFunding: funding } }] });
      const review = await build();
      expect(review.statusCode, review.body).toBe(200);
      const { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest } = review.json();
      const proof = { previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest };
      const approve = () => mutate("previews/" + previewId + "/confirm", proof);
      expect((await mutate("previews/" + previewId + "/confirm", { ...proof, confirmationDigest: "stale" })).statusCode).toBe(409);
      const result = await approve();
      expect(result.statusCode, result.body).toBe(200);
      const { runId } = result.json();
      expect((await approve()).json().runId).toBe(runId);
      expect(await persistence.getPostedTransactionMutationRun(runId)).toMatchObject({ actorUserId: userId, confirmationDigest });
      await verifyCash(-103);
    };
    await amend(rewardPurchaseFixture().pointsFunding);
    expect(await report()).toMatchObject([{ amount: 9900, unknownAmount: 1000, unallocatedAmount: 900,
      programs: [{ program: "A", amount: 6000 }, { program: "B", amount: 2000 }] }]);
    await setRewardFunding(replica, ["user-1"], true);
    expect((await post("/portfolio/transactions", { ...buy, tradeDate: "2026-01-10", pointsFunding })).statusCode).toBe(403);
    await amend({ evidence: "BROKER_STATEMENT", currency: "TWD", redemptions: [
      { kind: "INDIVIDUAL", id: "a", amount: 600, program: "A" }, { kind: "INDIVIDUAL", id: "b", amount: 300, program: "B" },
    ] });
    await replay();
    await verifyCash(-103);
    expect(await report()).toMatchObject([{ amount: 9900, unknownAmount: 1000, unallocatedAmount: 0,
      programs: [{ program: "A", amount: 6600 }, { program: "B", amount: 2300 }] }]);
    const final = await load();
    const daily = await persistence.getHoldingSnapshotsForTicker(userId, accountId, ticker, "2026-01-09", "2026-01-09");
    expect(daily).toMatchObject([{ quantity: 38, costBasisNative: 9002 }]);
    expect(final.accounting.facts.tradeEvents.find(item => item.id === sale.json().id)?.realizedPnlAmount).toBe(200);
    expect(final.accounting.projections.holdings.find(item => item.ticker === ticker)).toMatchObject({ quantity: 38, costBasisAmount: 9002 });
    expect(await persistence.listAiTransactionDraftRows(batch.id)).toMatchObject([{ confirmedTradeEventId: fundedId }]);
    const wallets = await persistence.getCurrencyWalletSnapshotsForAccount(userId, accountId, "2026-01-09", "2026-01-09");
    expect(wallets.find(item => item.currency === "TWD")).toMatchObject({ balanceNative: opening + 1098, realizedFxPnlLifetime: 0 });
    await verifyWalletGain(app, accountId, opening + 1098);
    return { fundedId, cashId };
  } finally { await setRewardFunding(replica, []); }
}
