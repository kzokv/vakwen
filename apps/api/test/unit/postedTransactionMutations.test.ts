import { setRewardFunding } from "../helpers/rewardFunding.js";
import { describe, expect, it, vi } from "vitest";
import * as wallets from "../../src/services/currencyWalletSnapshotGeneration.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import type { TransactionWriteContext } from "../../src/persistence/types.js";
import {
  confirmPostedTransactionMutation,
  dispatchPostedTransactionMutationRebuild,
  getPostedTransactionMutationPreview,
  getPostedTransactionMutationRun,
  previewPostedTransactionDeleteBatch,
  previewPostedTransactionUpdateBatch,
  simulatePostedTransactionDeleteBatch,
} from "../../src/services/postedTransactionMutations.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { createDividendEvent } from "../../src/services/dividends.js";

async function seedTrade(persistence: MemoryPersistence, userId = "user-1", brokerGrossAmount?: number): Promise<string> {
  const store = await persistence.loadStore(userId);
  createTransaction(store, userId, {
    id: "trade-1",
    accountId: "acc-1",
    ticker: "2330",
    marketCode: "TW",
    quantity: 10,
    unitPrice: 100,
    brokerGrossAmount,
    priceCurrency: "TWD",
    tradeDate: "2026-01-02",
    commissionAmount: 0,
    taxAmount: 0,
    feesSource: "MANUAL",
    type: "BUY",
    isDayTrade: false,
  });
  await persistence.saveStore(store);
  return "trade-1";
}

async function seedConfirmedDraftRow(persistence: MemoryPersistence, tradeId: string): Promise<void> {
  await persistence.ensureDevBypassUser();
  await persistence.saveAiTransactionDraftBatch({
    id: "batch-1",
    ownerUserId: "user-1",
    createdByUserId: "user-1",
    sourceChannel: "mcp",
    status: "open",
    version: 1,
    rowCount: 1,
    unsupportedCount: 0,
  });
  await persistence.saveAiTransactionDraftRow({
    id: "row-1",
    batchId: "batch-1",
    ownerUserId: "user-1",
    rowNumber: 1,
    state: "confirmed",
    version: 1,
    accountId: "acc-1",
    accountNameInput: "Main",
    tradeType: "BUY",
    ticker: "2330",
    marketCode: "TW",
    quantity: 10,
    unitPrice: 100,
    priceCurrency: "TWD",
    tradeDate: "2026-01-02",
    tradeTimestamp: "2026-01-02T00:00:00.000Z",
    bookingSequence: 1,
    isDayTrade: false,
    commissionAmount: 0,
    taxAmount: 0,
    feesSource: "MANUAL",
    confirmedTradeEventId: tradeId,
    confirmedAt: "2026-01-02T00:00:00.000Z",
    confirmedByUserId: "user-1",
  });
}

describe("posted transaction mutation service", () => {
  it("broker gross: update commission → preview preserves source cost and exact debit", async () => {
    const persistence = new MemoryPersistence();
    const transactionId = await seedTrade(persistence, "user-1", 999.9);
    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1", actorUserId: "user-1", reason: "Correct commission",
      appBaseUrl: "http://localhost", items: [{ transactionId, patch: { commissionAmount: 1.2345 } }],
    });
    expect(preview.page.items[0]?.after).toMatchObject({
      grossTradeValueAmount: 999.9, bookedCostAmount: 1001.1345, settlementAmount: 1001.1345,
    });
    expect(preview.summary).toMatchObject({ cashDelta: -1.2345, costBasisDelta: 1.2345 });
  });

  it("reports signed holding and cash effects for BUY updates and SELL deletions", async () => {
    const persistence = new MemoryPersistence();
    const buyId = await seedTrade(persistence);

    const buyUpdate = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Increase booked purchase",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: buyId, patch: { quantity: 12 } }],
    });
    expect(buyUpdate.summary).toMatchObject({
      quantityDelta: 2,
      cashDelta: -200,
    });
    expect(buyUpdate.page.items[0]?.impacts).toMatchObject({
      quantityDelta: 2,
      cashDelta: -200,
    });

    const store = await persistence.loadStore("user-1");
    createTransaction(store, "user-1", {
      id: "trade-sell",
      accountId: "acc-1",
      ticker: "2330",
      marketCode: "TW",
      quantity: 4,
      unitPrice: 110,
      priceCurrency: "TWD",
      tradeDate: "2026-01-03",
      commissionAmount: 0,
      taxAmount: 0,
      feesSource: "MANUAL",
      type: "SELL",
      isDayTrade: false,
    });
    await persistence.saveStore(store);

    const sellDelete = await previewPostedTransactionDeleteBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Remove booked sale",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: "trade-sell" }],
    });
    expect(sellDelete.summary).toMatchObject({
      quantityDelta: 4,
      cashDelta: -440,
    });
    expect(sellDelete.page.items[0]?.impacts).toMatchObject({
      quantityDelta: 4,
      cashDelta: -440,
    });
  });

  it("can simulate deletion impact without persisting a durable preview", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);

    const simulated = await simulatePostedTransactionDeleteBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Read-only impact simulation",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId }],
    });

    await expect(persistence.getPostedTransactionMutationPreview(simulated.previewId)).resolves.toBeNull();
  });

  it("clears stale realized P&L when changing a posted sell to a buy", async () => {
    const persistence = new MemoryPersistence();
    await seedTrade(persistence);
    const store = await persistence.loadStore("user-1");
    createTransaction(store, "user-1", {
      id: "trade-sell-to-buy",
      accountId: "acc-1",
      ticker: "2330",
      marketCode: "TW",
      quantity: 4,
      unitPrice: 110,
      priceCurrency: "TWD",
      tradeDate: "2026-01-03",
      commissionAmount: 0,
      taxAmount: 0,
      feesSource: "MANUAL",
      type: "SELL",
      isDayTrade: false,
    });
    const persistedSell = store.accounting.facts.tradeEvents.find(({ id }) => id === "trade-sell-to-buy");
    if (!persistedSell) throw new Error("Expected seeded sell");
    persistedSell.realizedPnlAmount = 40;
    persistedSell.realizedPnlCurrency = "TWD";
    await persistence.saveStore(store);

    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct sell side to buy",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: "trade-sell-to-buy", patch: { side: "BUY" } }],
    });
    expect(preview.summary.realizedPnlDelta).toBe(-40);

    await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });

    const committed = await persistence.loadStore("user-1");
    const committedTrade = committed.accounting.facts.tradeEvents.find(({ id }) => id === "trade-sell-to-buy");
    expect(committedTrade?.type).toBe("BUY");
    expect(committedTrade).not.toHaveProperty("realizedPnlAmount");
    expect(committedTrade).not.toHaveProperty("realizedPnlCurrency");
  });

  it("rejects a preview when accounting changes while its store snapshot is loading", async () => {
    class RacingMemoryPersistence extends MemoryPersistence {
      private armed = false;
      private revisionReadCount = 0;

      arm(): void {
        this.armed = true;
        this.revisionReadCount = 0;
      }

      override async getAccountAccountingRevision(userId: string, accountId: string): Promise<number> {
        const revision = await super.getAccountAccountingRevision(userId, accountId);
        if (!this.armed) return revision;
        this.revisionReadCount += 1;
        if (this.revisionReadCount < 2) return revision;
        this.armed = false;
        return revision + 1;
      }
    }

    const persistence = new RacingMemoryPersistence();
    const tradeId = await seedTrade(persistence);
    persistence.arm();

    await expect(previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct booked quantity",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId, patch: { quantity: 12 } }],
    })).rejects.toMatchObject({
      code: "posted_transaction_mutation_preview_stale",
    });
  });

  it("returns an unconfirmable blocked preview when deleting a BUY would create a negative position", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    const store = await persistence.loadStore("user-1");
    createTransaction(store, "user-1", {
      id: "trade-2",
      accountId: "acc-1",
      ticker: "2330",
      marketCode: "TW",
      quantity: 8,
      unitPrice: 110,
      priceCurrency: "TWD",
      tradeDate: "2026-01-03",
      commissionAmount: 0,
      taxAmount: 0,
      feesSource: "MANUAL",
      type: "SELL",
      isDayTrade: false,
    });
    await persistence.saveStore(store);

    const preview = await previewPostedTransactionDeleteBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Remove consumed purchase",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId }],
    });

    expect(preview).toMatchObject({
      status: "failed",
      page: {
        items: [{
          transactionId: tradeId,
          status: "blocked",
        }],
      },
    });
    expect(preview.blockers.join(" ")).toMatch(/negative position/i);
    expect(preview.page.items[0]?.blockers.join(" ")).toMatch(/negative position/i);
    await expect(confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: preview.operation,
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    })).rejects.toMatchObject({ code: "posted_transaction_mutation_inventory_conflict" });
  });

  it("mixed account amendments: opposing cash deltas → preserve currency groups and contributions through approval", async () => {
    const persistence = new MemoryPersistence();
    const transactionId = await seedTrade(persistence);
    await persistence.upsertInstruments("user-1", [{ ticker: "SYN", marketCode: "US", type: "STOCK", name: "Synthetic" }]);
    const store = await persistence.loadStore("user-1");
    store.accounts.push({ ...store.accounts[0]!, id: "usd", name: "US wallet", feeProfileId: "us-fees", defaultCurrency: "USD" });
    store.feeProfiles.push({ ...store.feeProfiles[0]!, id: "us-fees", accountId: "usd", commissionCurrency: "USD" });
    const evidence = "USER_INSTRUCTION" as const;
    createTransaction(store, "user-1", { id: "us", accountId: "usd", ticker: "SYN", marketCode: "US",
      quantity: 1, unitPrice: 100, commissionAmount: 0, taxAmount: 0, tradeDate: "2026-01-06", type: "BUY",
      priceCurrency: "USD", isDayTrade: false, pointsFunding: { currency: "USD", cashAmount: 0, evidence } });
    await persistence.saveStore(store);
    const identity = { ownerUserId: "user-1", actorUserId: "user-1", appBaseUrl: "http://localhost" };
    await setRewardFunding(persistence);
    try {
      const preview = await previewPostedTransactionUpdateBatch(persistence, {
        ...identity, reason: "Correct reward attribution", items: [
          { transactionId, patch: { pointsFunding: { currency: "TWD", amount: 100, evidence } } },
          { transactionId: "us", patch: { pointsFunding: null } },
        ],
      });
      expect(preview.summary).toMatchObject({ cashDelta: null, byAccountCurrency: [
        { accountId: "acc-1", currency: "TWD", cashDelta: 100, pointsDelta: 100 },
        { accountId: "usd", currency: "USD", cashDelta: -100, pointsDelta: -100 },
      ] });
      const { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest } = preview;
      const run = await confirmPostedTransactionMutation(persistence, { ...identity,
        confirmation: { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest } });
      expect(run.summary).toEqual(preview.summary);
    } finally { await setRewardFunding(persistence, []); }
  });

  it("broker gross: change BUY to SELL → reject incompatible purchase facts", async () => {
    const persistence = new MemoryPersistence();
    const transactionId = await seedTrade(persistence, "user-1", 999);
    await expect(previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1", actorUserId: "user-1", reason: "Correct side",
      appBaseUrl: "http://localhost", items: [{ transactionId, patch: { side: "SELL" } }],
    })).rejects.toMatchObject({ code: "incompatible_purchase_facts" });
  });

  it("returns a blocked preview when changing a lone BUY into a SELL", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);

    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct transaction side",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId, patch: { side: "SELL" } }],
    });

    expect(preview.status).toBe("failed");
    expect(preview.page.items[0]).toMatchObject({
      transactionId: tradeId,
      status: "blocked",
    });
    expect(preview.page.items[0]?.blockers.join(" ")).toMatch(/negative position/i);
  });

  it("recalculates booked fees on an explicit recalc-only update preview", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);

    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Recalculate booked fees only",
      appBaseUrl: "http://localhost",
      items: [{
        transactionId: tradeId,
        patch: {
          feeOverrideMode: "recalculate",
        },
      }],
    });

    expect(preview.page.items).toHaveLength(1);
    expect(preview.page.items[0]?.before?.feesSource).toBe("MANUAL");
    expect(preview.page.items[0]?.after?.feesSource).toBe("CALCULATED");
    expect(preview.page.items[0]?.after?.commissionAmount).toBeGreaterThan(0);
  });

  it("funding amendment: require enabled account and exact proof → retain actor, lineage and confirmed facts", async () => {
    const persistence = new MemoryPersistence();
    const transactionId = await seedTrade(persistence);
    await seedConfirmedDraftRow(persistence, transactionId);
    const identity = { ownerUserId: "user-1", actorUserId: "delegate-user", appBaseUrl: "http://localhost" };
    const pointsFunding = { currency: "TWD", evidence: "USER_INSTRUCTION" as const, amount: 1000, program: "A" };
    const request = { ...identity, reason: "Correct redemption", items: [{ transactionId, patch: { pointsFunding } }] };
    await setRewardFunding(persistence, []);
    try {
      await expect(previewPostedTransactionUpdateBatch(persistence, request)).rejects.toMatchObject({ code: "points_disabled" });
      await setRewardFunding(persistence);
      const { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest } =
        await previewPostedTransactionUpdateBatch(persistence, request);
      const confirmation = { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest };
      await expect(confirmPostedTransactionMutation(persistence, { ...identity, ownerUserId: "other", confirmation }))
        .rejects.toMatchObject({ code: "posted_transaction_mutation_unauthorized_or_missing" });
      await setRewardFunding(persistence, []);
      await expect(confirmPostedTransactionMutation(persistence, { ...identity, confirmation })).rejects.toMatchObject({ code: "points_disabled" });
      await setRewardFunding(persistence);
      await setRewardFunding(persistence, ["user-1"], true);
      await expect(confirmPostedTransactionMutation(persistence, { ...identity, confirmation })).rejects.toMatchObject({ code: "points_paused" });
      await setRewardFunding(persistence, ["user-1"], false);
      const altered = await persistence.getPostedTransactionMutationPreview(previewId);
      altered!.items[0]!.after!.pointsFunding = { ...pointsFunding, program: "B" };
      vi.spyOn(persistence, "getPostedTransactionMutationPreview").mockResolvedValueOnce(altered);
      await expect(confirmPostedTransactionMutation(persistence, { ...identity, confirmation }))
        .rejects.toMatchObject({ code: "posted_transaction_mutation_confirmation_conflict" });
      const run = await confirmPostedTransactionMutation(persistence, { ...identity, confirmation });
      expect(await persistence.getPostedTransactionMutationRun(run.runId)).toMatchObject({
        actorUserId: identity.actorUserId, reason: request.reason, confirmationDigest,
      });
      expect(await persistence.listAiTransactionDraftRows("batch-1")).toMatchObject([{ confirmedTradeEventId: transactionId }]);
      expect(await persistence.getTradeEvent("user-1", transactionId)).toMatchObject({ pointsFunding });
      await expect(previewPostedTransactionUpdateBatch(persistence, request))
        .rejects.toMatchObject({ code: "posted_transaction_mutation_no_changes" });
    } finally {
      await setRewardFunding(persistence, []);
    }
  });

  it("posted update: wallet publication fails → flag the incomplete rebuild", async () => {
    const persistence = new MemoryPersistence();
    const transactionId = await seedTrade(persistence);
    const identity = { ownerUserId: "user-1", appBaseUrl: "http://localhost" };
    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ...identity, reason: "Fix charges", items: [{ transactionId, patch: { commissionAmount: 1 } }],
    });
    const run = await confirmPostedTransactionMutation(persistence, { ...identity, confirmation: preview });
    const fault = vi.spyOn(wallets, "generateCurrencyWalletSnapshots").mockRejectedValue(new Error("offline"));
    try {
      await dispatchPostedTransactionMutationRebuild(persistence, { ownerUserId: "user-1", runId: run.runId });
      expect(await getPostedTransactionMutationRun(persistence, { ...identity, runId: run.runId })).toMatchObject({
        rebuildStatus: "partially_failed", errors: [{ message: expect.stringMatching(/wallet/i) }],
      });
    } finally {
      fault.mockRestore();
    }
  });

  it("keeps delegated actor ownership on confirmed runs", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    await seedConfirmedDraftRow(persistence, tradeId);
    const publishEvent = vi.fn().mockResolvedValue(undefined);

    const preview = await previewPostedTransactionDeleteBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "delegate-user",
      reason: "Delete confirmed trade",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId }],
    });

    const confirmed = await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "delegate-user",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "delete",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    }, { eventBus: { publishEvent } });

    await expect(getPostedTransactionMutationRun(persistence, {
      ownerUserId: "user-1",
      actorUserId: "delegate-user",
      runId: confirmed.runId,
      appBaseUrl: "http://localhost",
    })).resolves.toMatchObject({
      runId: confirmed.runId,
      previewId: preview.previewId,
    });

    const replayRun = await persistence.getMcpReplayRun(confirmed.runId);
    expect(replayRun?.scopes[0]).toMatchObject({
      earliestReplayDate: "2026-01-02",
      deletedTradeEventIds: [tradeId],
    });
    await expect(persistence.listPostedTransactionMutationDeletedDraftLineage("user-1", [tradeId])).resolves.toMatchObject([{
      tradeEventId: tradeId,
      batchId: "batch-1",
      rowId: "row-1",
      deletedByUserId: "delegate-user",
      mutationRunId: confirmed.runId,
    }]);
    expect(publishEvent).toHaveBeenCalledWith("user-1", "portfolio_transactions_changed", expect.objectContaining({
      runId: confirmed.runId,
      previewId: preview.previewId,
      operation: "delete",
    }));
    expect(publishEvent).toHaveBeenCalledWith("user-1", "portfolio_holdings_changed", expect.any(Object));
    expect(publishEvent).toHaveBeenCalledWith("user-1", "portfolio_dividends_changed", expect.any(Object));
    expect(publishEvent).toHaveBeenCalledWith("user-1", "audit_log_changed", expect.objectContaining({
      runId: confirmed.runId,
      action: "delegated_portfolio_write",
    }));
    expect(publishEvent).toHaveBeenCalledWith("user-1", "posted_transaction_mutation_rebuild", expect.objectContaining({
      runId: confirmed.runId,
      status: "queued",
    }));
  });

  it("allows the portfolio owner to inspect and confirm a delegate-created preview", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    const preview = await previewPostedTransactionDeleteBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "delegate-user",
      reason: "Remove delegated duplicate",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId }],
    });

    await expect(getPostedTransactionMutationPreview(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      previewId: preview.previewId,
      appBaseUrl: "http://localhost",
    })).resolves.toMatchObject({ previewId: preview.previewId });
    await expect(getPostedTransactionMutationPreview(persistence, {
      ownerUserId: "user-1",
      actorUserId: "other-delegate",
      previewId: preview.previewId,
      appBaseUrl: "http://localhost",
    })).rejects.toMatchObject({ statusCode: 404 });

    const confirmed = await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "delete",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });

    await expect(getPostedTransactionMutationRun(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      runId: confirmed.runId,
      appBaseUrl: "http://localhost",
    })).resolves.toMatchObject({ runId: confirmed.runId });
    await expect(persistence.getPostedTransactionMutationRun(confirmed.runId)).resolves.toMatchObject({
      actorUserId: "user-1",
    });
    await expect(getPostedTransactionMutationRun(persistence, {
      ownerUserId: "user-1",
      actorUserId: "other-delegate",
      runId: confirmed.runId,
      appBaseUrl: "http://localhost",
    })).rejects.toMatchObject({ statusCode: 404 });
  });

  it("persists synchronous rebuild completion on the mutation run and publishes lifecycle events", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    const publishEvent = vi.fn().mockResolvedValue(undefined);
    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct booked quantity",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId, patch: { quantity: 12 } }],
    });
    const confirmed = await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });
    await persistence.bulkUpsertCurrencyWalletSnapshots("user-1", [{ userId: "user-1", accountId: "acc-1", currency: "TWD", date: "2026-01-02", balanceNative: 999, wacFxToUsd: null, realizedFxPnlLifetime: 0, providerSource: "synthetic-obsolete", generatedAt: "2026-01-02T00:00:00.000Z", generationRunId: "synthetic-obsolete-wallet" }]);
    const originalLock = persistence.withTransactionWriteLock.bind(persistence);
    const published: Array<{ batch: Parameters<TransactionWriteContext["commitCapitalReductionGeneration"]>[1]; committed: boolean }> = [];
    const replayLock = vi.spyOn(persistence, "withTransactionWriteLock").mockImplementation((owner, execute) => originalLock(owner, writer => execute({ ...writer, commitCapitalReductionGeneration: async (userId, batch) => { const committed = await writer.commitCapitalReductionGeneration(userId, batch); published.push({ batch: structuredClone(batch), committed }); return committed; } })));

    await dispatchPostedTransactionMutationRebuild(persistence, {
      ownerUserId: "user-1",
      runId: confirmed.runId,
      eventBus: { publishEvent },
    });

    await expect(persistence.getPostedTransactionMutationRun(confirmed.runId)).resolves.toMatchObject({
      status: "completed",
      rebuildStatus: "completed",
      startedAt: expect.any(String),
      completedAt: expect.any(String),
      scopes: [expect.objectContaining({ status: "completed" })],
    });
    expect(publishEvent).toHaveBeenCalledWith("user-1", "posted_transaction_mutation_rebuild", expect.objectContaining({
      runId: confirmed.runId,
      status: "running",
    }));
    expect(publishEvent).toHaveBeenCalledWith("user-1", "posted_transaction_mutation_rebuild", expect.objectContaining({
      runId: confirmed.runId,
      status: "completed",
    }));
    expect(replayLock).toHaveBeenCalledWith("user-1", expect.any(Function));
    expect(published.some(result => result.committed)).toBe(true);
    const holdings = await persistence.listHoldingSnapshots("user-1", { accountIds: ["acc-1"], startDate: "2026-01-02", endDate: "2026-01-02", includeProvisional: true, limit: 100, offset: 0 });
    expect(holdings.rows).toEqual([expect.objectContaining({ ticker: "2330", quantity: 12, costBasis: 1200 })]);
    const wallets = await persistence.getCurrencyWalletSnapshotsForAccount("user-1", "acc-1", "2026-01-02", "2026-01-02");
    expect(wallets).toEqual([expect.objectContaining({ currency: "TWD", balanceNative: -1200 })]);
    expect(wallets[0]!.generationRunId).not.toBe("synthetic-obsolete-wallet");
    const holdingBatch = published.find(result => result.committed && result.batch.holdingSnapshots.some(row => row.generationRunId === holdings.rows[0]!.generationRunId))?.batch;
    const walletBatch = published.find(result => result.committed && result.batch.walletSnapshots.some(row => row.generationRunId === wallets[0]!.generationRunId))?.batch;
    if (!holdingBatch || !walletBatch) throw new Error("Expected stored holding and wallet rows to originate from committed generation batches");
    for (const stored of holdings.rows) {
      const raw = holdingBatch.holdingSnapshots.find(row => row.snapshotDate === stored.snapshotDate && row.accountId === stored.accountId && row.ticker === stored.ticker);
      if (!raw) throw new Error("Expected the stored dated holding to exist in its committed batch");
      expect(stored).toEqual(expect.objectContaining(raw));
    }
    expect(walletBatch.walletSnapshots).toEqual(expect.arrayContaining(wallets));
    expect(holdingBatch.sourceDigest).toBe(walletBatch.sourceDigest);
    expect(holdingBatch.projectionDigest).toBe(walletBatch.projectionDigest);
  });

  it("returns the original run for identical confirmation retries and rejects conflicting reuse", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);

    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct booked quantity",
      appBaseUrl: "http://localhost",
      items: [{
        transactionId: tradeId,
        patch: { quantity: 12 },
      }],
    });

    const confirmed = await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });

    await expect(confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    })).resolves.toMatchObject({
      runId: confirmed.runId,
      previewId: preview.previewId,
    });

    await expect(confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: `${preview.fingerprint.slice(0, -1)}0`,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    })).rejects.toMatchObject({
      statusCode: 409,
      code: "posted_transaction_mutation_confirmation_conflict",
    });
  });

  it("marks the durable run failed when queue dispatch fails after commit", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct booked quantity",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId, patch: { quantity: 12 } }],
    });
    const confirmed = await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });

    await dispatchPostedTransactionMutationRebuild(persistence, {
      ownerUserId: "user-1",
      runId: confirmed.runId,
      boss: { send: vi.fn().mockRejectedValue(new Error("queue unavailable")) },
    });

    await expect(getPostedTransactionMutationRun(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      runId: confirmed.runId,
      appBaseUrl: "http://localhost",
    })).resolves.toMatchObject({
      status: "failed",
      rebuildStatus: "failed",
      warnings: [expect.stringContaining("preview_replay_portfolio_positions")],
      errors: [{
        code: "posted_transaction_mutation_enqueue_failed",
        message: "queue unavailable",
      }],
    });
  });

  it("returns the committed run when post-commit event delivery fails", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    const preview = await previewPostedTransactionUpdateBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct booked quantity",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId, patch: { quantity: 12 } }],
    });

    await expect(confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    }, {
      eventBus: { publishEvent: vi.fn().mockRejectedValue(new Error("event transport unavailable")) },
    })).resolves.toMatchObject({
      previewId: preview.previewId,
      status: "queued",
    });
    const committed = await persistence.loadStore("user-1");
    expect(committed.accounting.facts.tradeEvents.find((trade) => trade.id === tradeId)?.quantity).toBe(12);
  });

  it("filters warning items and purges posted dividend artifacts with explicit re-entry guidance", async () => {
    const persistence = new MemoryPersistence();
    const tradeId = await seedTrade(persistence);
    const store = await persistence.loadStore("user-1");
    createDividendEvent(store, {
      id: "dividend-1",
      ticker: "2330",
      marketCode: "TW",
      eventType: "CASH",
      exDividendDate: "2026-01-10",
      paymentDate: "2026-01-20",
      cashDividendPerShare: 1,
      cashDividendCurrency: "TWD",
      stockDividendPerShare: 0,
      stockDistributionAmountRaw: 0,
      stockDistributionRatio: null,
      stockDistributionRatioState: "unresolved",
      stockParValueAmount: null,
      stockParValueCurrency: null,
      source: "test",
    });
    store.accounting.facts.dividendLedgerEntries.push({
      id: "posted-ledger-1",
      accountId: "acc-1",
      dividendEventId: "dividend-1",
      eligibleQuantity: 10,
      expectedCashAmount: 10,
      expectedStockQuantity: 0,
      receivedCashAmount: 10,
      receivedStockQuantity: 0,
      postingStatus: "posted",
      reconciliationStatus: "matched",
      version: 1,
      sourceCompositionStatus: "provided",
      bookedAt: "2026-01-20T00:00:00.000Z",
    });
    store.accounting.facts.cashLedgerEntries.push({
      id: "dividend-cash-1",
      userId: "user-1",
      accountId: "acc-1",
      entryDate: "2026-01-20",
      entryType: "DIVIDEND_RECEIPT",
      amount: 10,
      currency: "TWD",
      relatedDividendLedgerEntryId: "posted-ledger-1",
      source: "manual",
      sourceReference: "posted-ledger-1",
      bookedAt: "2026-01-20T00:00:00.000Z",
    });
    await persistence.saveStore(store);

    const preview = await previewPostedTransactionDeleteBatch(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Remove duplicate posted trade",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId }],
    });
    expect(preview.warnings.join(" ")).toContain("posted-ledger-1");
    expect(preview.warnings.join(" ")).toContain("entered again");
    await expect(getPostedTransactionMutationPreview(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      previewId: preview.previewId,
      appBaseUrl: "http://localhost",
      query: { status: "warning" },
    })).resolves.toMatchObject({ page: { total: 1 } });

    await confirmPostedTransactionMutation(persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "delete",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });
    const committed = await persistence.loadStore("user-1");
    expect(committed.accounting.facts.dividendLedgerEntries.some((entry) => entry.id === "posted-ledger-1")).toBe(false);
    expect(committed.accounting.facts.cashLedgerEntries.some((entry) => entry.id === "dividend-cash-1")).toBe(false);
  });
});
