import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildApp } from "../../src/app.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import type { TransactionWriteContext } from "../../src/persistence/types.js";
import { generateHoldingSnapshots, recomputeSnapshotsForTicker } from "../../src/services/snapshotGeneration.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { retryCapitalReductionGeneration } from "../../src/services/capitalReduction.js";
import { buildCapitalReductionPortfolioSummary } from "../../src/services/capitalReductionReporting.js";
import { capitalReductionInput, amendInput, ownerContext, postCapitalReduction } from "../helpers/capitalReductionFixtures.js";

function deferred() { let resolve!: () => void; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

describe("capital reduction independent generation CAS", () => {
  let app: Awaited<ReturnType<typeof buildApp>>, actionId: string;
  beforeEach(async () => {
    app = await buildApp({ persistenceBackend: "memory" });
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Generation Stock" }]);
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-generation-buy", accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    await app.persistence.saveStore(store);
    const a = capitalReductionInput("acc-1", { confirmedWholeQuantity: 3 });
    a.announcement = { ...a.announcement, eventId: "synthetic-generation-A", officialReference: "synthetic-generation-source-A", ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
    const b = capitalReductionInput("acc-1", { confirmedWholeQuantity: 1 });
    b.announcement = { ...a.announcement, eventId: "synthetic-generation-B", officialReference: "synthetic-generation-source-B", reductionDate: "2026-03-01", suspensionStartDate: "2026-03-02", suspensionEndDate: "2026-03-05", exchangeRecordDate: "2026-03-04", conversionDate: "2026-03-06", scheduledPaymentDate: "2026-03-10" };
    actionId = (await postCapitalReduction(app.persistence, a)).id; await postCapitalReduction(app.persistence, b);
    (app.persistence as MemoryPersistence)._seedDailyBars([["2026-01-02", 100], ["2026-02-09", 60.25], ["2026-03-09", 120.5]].map(([date, price]) => ({ ticker: "SYNTH", marketCode: "TW" as const, barDate: String(date), open: Number(price), high: Number(price), low: Number(price), close: Number(price), volume: 100, quality: "full_bar" as const, source: "synthetic", ingestedAt: `${date}T06:00:00Z` })));
  });
  afterEach(async () => { vi.restoreAllMocks(); await app.close(); });
  async function published() {
    return { holdings: await app.persistence.listHoldingSnapshots("user-1", { accountIds: ["acc-1"], startDate: "2026-01-01", endDate: "2026-12-31", includeProvisional: true, limit: 10000, offset: 0 }), wallets: await app.persistence.getCurrencyWalletSnapshotsForAccount("user-1", "acc-1", "2026-01-01", "2026-12-31"), actions: (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions };
  }
  it.each(["changed source", "same source newer token", "obsolete dependency failure"])("[GENERATION CAS %s]: newer T2 completes → obsolete T1 cannot write holdings, wallets or status", async race => {
    const reached = deferred(), release = deferred();
    const originalBars = app.persistence.getDailyBarsForTickerMarket.bind(app.persistence);
    vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockImplementationOnce(async (...args) => {
      reached.resolve(); await release.promise;
      if (race === "obsolete dependency failure") throw new Error("synthetic obsolete dependency failure");
      return originalBars(...args);
    });
    const originalLock = app.persistence.withTransactionWriteLock.bind(app.persistence);
    const outcomes: Array<{ batch: Parameters<TransactionWriteContext["commitCapitalReductionGeneration"]>[1]; committed: boolean }> = [];
    app.persistence.withTransactionWriteLock = (async (owner, execute) => originalLock(owner, writer => execute({ ...writer, commitCapitalReductionGeneration: async (userId, batch) => { const committed = await writer.commitCapitalReductionGeneration(userId, batch); outcomes.push({ batch: structuredClone(batch), committed }); return committed; } }))) as typeof app.persistence.withTransactionWriteLock;
    const oldRun = retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId);
    try {
      await reached.promise;
      const t1 = (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions.find(row => row.id === actionId)!.generation;
      expect(t1.status).toBe("running"); expect(t1.token).toBeTruthy();
      if (race === "changed source") {
        const action = (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions.find(row => row.id === actionId)!;
        await postCapitalReduction(app.persistence, amendInput(action, { operation: "AMEND", announcement: { ...action.revisions.at(-1)!.input.announcement, version: 2, repaymentPerOldShare: "20" } }));
      }
      await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId);
      const completed = structuredClone(await published());
      const t2 = completed.actions.find(row => row.id === actionId)!.generation;
      expect(t2.status).toBe("current"); expect(t2.token).not.toBe(t1.token);
      expect(completed.actions.every(row => row.generation.status === "current" && row.generation.token === t2.token)).toBe(true);
      expect(completed.holdings.rows.some(row => row.snapshotDate === "2026-03-09" && row.quantity === 1 && row.costBasis === (race === "changed source" ? 300 : 340))).toBe(true);
      const committedBatch = outcomes.find(row => row.batch.token === t2.token && row.committed)!.batch;
      const runId = committedBatch.holdingSnapshots[0]!.generationRunId;
      expect(completed.holdings.rows.every(row => row.generationRunId === runId)).toBe(true);
      expect(completed.wallets.length).toBeGreaterThan(0); expect(completed.wallets.every(row => row.generationRunId === runId)).toBe(true);
      expect(completed.actions.every(row => row.generation.completedSourceDigest === row.generation.sourceDigest)).toBe(true);
      release.resolve(); await oldRun;
      expect(await published()).toEqual(completed);
      expect(outcomes.filter(row => row.committed)).toHaveLength(1);
      if (race !== "obsolete dependency failure") expect(outcomes.find(row => row.batch.token === t1.token)?.committed).toBe(false);
    } finally { release.resolve(); await oldRun; app.persistence.withTransactionWriteLock = originalLock; }
  });
  it("[GENERATION atomic batch]: failure after all staged writes → snapshots roll back, financial source remains, real retry recovers once", async () => {
    const action = (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions.find(row => row.id === actionId)!;
    await postCapitalReduction(app.persistence, amendInput(action, { operation: "AMEND", announcement: { ...action.revisions.at(-1)!.input.announcement, version: 2, repaymentPerOldShare: "20" } }));
    const before = structuredClone(await app.persistence.loadStore("user-1")), snapshotsBefore = await published();
    const originalLock = app.persistence.withTransactionWriteLock.bind(app.persistence);
    let fail = true;
    app.persistence.withTransactionWriteLock = (async (owner, execute) => originalLock(owner, writer => execute({ ...writer, commitCapitalReductionGeneration: async (userId, batch) => { const committed = await writer.commitCapitalReductionGeneration(userId, batch); if (fail) { fail = false; throw new Error("synthetic failure after generation publication"); } return committed; } }))) as typeof app.persistence.withTransactionWriteLock;
    try { await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId); } finally { app.persistence.withTransactionWriteLock = originalLock; }
    const failed = await app.persistence.loadStore("user-1"), failedSnapshots = await published();
    expect(failedSnapshots.holdings).toEqual(snapshotsBefore.holdings); expect(failedSnapshots.wallets).toEqual(snapshotsBefore.wallets);
    expect(failed.accounting.facts.capitalReductions!.actions.every(row => row.generation.status === "failed")).toBe(true);
    expect(failed.accounting.facts.tradeEvents).toEqual(before.accounting.facts.tradeEvents); expect(failed.accounting.facts.positionActions).toEqual(before.accounting.facts.positionActions); expect(failed.accounting.facts.cashLedgerEntries).toEqual(before.accounting.facts.cashLedgerEntries);
    expect(failed.accounting.facts.capitalReductions!.actions.map(row => [row.revisions, row.calculation, row.derivation])).toEqual(before.accounting.facts.capitalReductions!.actions.map(row => [row.revisions, row.calculation, row.derivation]));
    expect(buildCapitalReductionPortfolioSummary(failed, [], "2026-03-09")).toMatchObject({ generationStatus: "failed", returnsComplete: false });
    await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId);
    const recovered = await app.persistence.loadStore("user-1");
    expect(recovered.accounting.facts.capitalReductions!.actions.every(row => row.generation.status === "current")).toBe(true);
    expect(recovered.accounting.facts.capitalReductions!.replayAudits).toEqual(before.accounting.facts.capitalReductions!.replayAudits); expect(recovered.accounting.facts.cashLedgerEntries).toEqual(before.accounting.facts.cashLedgerEntries);
  });
  it("[GENERATION neutral capture]: ordinary T1 awaits bars then scope gains a posted conversion → old replacement cannot delete newer capital snapshots", async () => {
    await app.close(); app = await buildApp({ persistenceBackend: "memory" });
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Newly Converted Stock" }]);
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-ordinary-then-capital-buy", accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await app.persistence.saveStore(store);
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "SYNTH", marketCode: "TW", barDate: "2026-02-09", open: 60.25, high: 60.25, low: 60.25, close: 60.25, volume: 100, source: "synthetic", quality: "full_bar", ingestedAt: "2026-02-09T06:00:00Z" }]);
    const reached = deferred(), release = deferred(), originalBars = app.persistence.getDailyBarsForTickerMarket.bind(app.persistence);
    vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockImplementationOnce(async (...args) => { reached.resolve(); await release.promise; return originalBars(...args); });
    const oldRun = generateHoldingSnapshots("user-1", app.persistence).then(value => ({ value, error: undefined }), (error: unknown) => ({ value: undefined, error }));
    try {
      await reached.promise;
      const input = capitalReductionInput("acc-1", { confirmedWholeQuantity: 3 }); input.announcement = { ...input.announcement, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
      const action = await postCapitalReduction(app.persistence, input);
      await retryCapitalReductionGeneration(app.persistence, ownerContext(), action.id);
      const completed = structuredClone(await published()); expect(completed.holdings.rows.some(row => row.quantity === 3 && row.costBasis === 540)).toBe(true); expect(completed.wallets.length).toBeGreaterThan(0);
      release.resolve(); expect((await oldRun).error).toMatchObject({ statusCode: 409, code: "snapshot_generation_obsolete" });
      expect(await published()).toEqual(completed);
    } finally { release.resolve(); await oldRun; }
  });

  it.each(["same account", "two accounts"])("[GENERATION owner cohort %s]: scoped T2 inherits unfinished sibling work → both scopes current without another retry and T1 publishes nothing", async placement => {
    const otherAccountId = placement === "same account" ? "acc-1" : (await app.persistence.createAccount({ userId: "user-1", name: "Synthetic Cohort Second Account", defaultCurrency: "TWD", accountType: "broker", auditInput: { actorUserId: "user-1" } })).account.id;
    await app.persistence.upsertInstruments("user-1", [{ ticker: "OTHER", type: "STOCK", marketCode: "TW", name: "Synthetic Cohort Sibling Stock" }]);
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-cohort-other-buy", accountId: otherAccountId, ticker: "OTHER", marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await app.persistence.saveStore(store);
    const input = capitalReductionInput(otherAccountId, { ticker: "OTHER", confirmedWholeQuantity: 3 }); input.announcement = { ...input.announcement, ticker: "OTHER", eventId: "synthetic-cohort-other-event", officialReference: "synthetic-cohort-other-source", ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
    const otherAction = await postCapitalReduction(app.persistence, input);
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "OTHER", marketCode: "TW", barDate: "2026-03-09", open: 80, high: 80, low: 80, close: 80, volume: 100, source: "synthetic", quality: "full_bar", ingestedAt: "2026-03-09T06:00:00Z" }]);
    const accountIds = [...new Set(["acc-1", otherAccountId])];
    async function cohortPublished() {
      return { holdings: await app.persistence.listHoldingSnapshots("user-1", { accountIds, startDate: "2026-01-01", endDate: "2026-12-31", includeProvisional: true, limit: 10000, offset: 0 }), wallets: await Promise.all(accountIds.map(accountId => app.persistence.getCurrencyWalletSnapshotsForAccount("user-1", accountId, "2026-01-01", "2026-12-31"))), actions: (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions };
    }
    const reached = deferred(), release = deferred(), originalBars = app.persistence.getDailyBarsForTickerMarket.bind(app.persistence);
    vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockImplementationOnce(async (...args) => { reached.resolve(); await release.promise; return originalBars(...args); });
    const originalLock = app.persistence.withTransactionWriteLock.bind(app.persistence), outcomes: Array<{ token: string; committed: boolean }> = [];
    app.persistence.withTransactionWriteLock = (async (owner, execute) => originalLock(owner, writer => execute({ ...writer, commitCapitalReductionGeneration: async (userId, batch) => { const committed = await writer.commitCapitalReductionGeneration(userId, batch); outcomes.push({ token: batch.token, committed }); return committed; } }))) as typeof app.persistence.withTransactionWriteLock;
    const oldRun = retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId);
    try {
      await reached.promise;
      const oldToken = (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions.find(action => action.id === actionId)!.generation.token;
      await retryCapitalReductionGeneration(app.persistence, ownerContext(), otherAction.id);
      const afterT2 = structuredClone(await cohortPublished());
      release.resolve(); await oldRun;
      const final = await cohortPublished();
      expect(final).toEqual(afterT2); expect(outcomes.find(outcome => outcome.token === oldToken)?.committed).toBe(false);
      expect(outcomes.filter(outcome => outcome.committed)).toHaveLength(1);
      expect.soft(final.actions.map(action => ({ ticker: action.ticker, status: action.generation.status }))).toEqual([
        { ticker: "SYNTH", status: "current" }, { ticker: "SYNTH", status: "current" }, { ticker: "OTHER", status: "current" },
      ]);
      expect.soft(final.actions.every(action => action.generation.completedSourceDigest === action.generation.sourceDigest && action.generation.status === "current")).toBe(true);
      expect.soft(final.holdings.rows).toContainEqual(expect.objectContaining({ accountId: "acc-1", ticker: "SYNTH", snapshotDate: "2026-03-09", quantity: 1, costBasis: 340, marketValue: 120.5 }));
      expect.soft(final.holdings.rows).toContainEqual(expect.objectContaining({ accountId: otherAccountId, ticker: "OTHER", snapshotDate: "2026-03-09", quantity: 3, costBasis: 540, marketValue: 240 }));
      for (const wallets of final.wallets) expect.soft(wallets).toContainEqual(expect.objectContaining({ date: "2026-01-02", balanceNative: placement === "same account" ? -1200 : -600 }));
    } finally { release.resolve(); await oldRun; app.persistence.withTransactionWriteLock = originalLock; }
  });

  it.each(["ordinary scoped", "ordinary full"])("[GENERATION inherited %s]: capital successor carries unfinished ordinary work and preserves pre-range history", async predecessor => {
    await app.persistence.upsertInstruments("user-1", [{ ticker: "PLAIN", type: "STOCK", marketCode: "TW", name: "Synthetic Ordinary Predecessor" }]);
    const store = await app.persistence.loadStore("user-1"); createTransaction(store, "user-1", { id: "synthetic-cohort-plain-buy", accountId: "acc-1", ticker: "PLAIN", marketCode: "TW", type: "BUY", quantity: 2, unitPrice: 10, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await app.persistence.saveStore(store);
    (app.persistence as MemoryPersistence)._seedDailyBars([["2026-01-02", 10], ["2026-03-09", 20]].map(([date, price]) => ({ ticker: "PLAIN", marketCode: "TW" as const, barDate: String(date), open: Number(price), high: Number(price), low: Number(price), close: Number(price), volume: 100, quality: "full_bar" as const, source: "synthetic", ingestedAt: `${date}T06:00:00Z` })));
    const reached = deferred(), release = deferred(), originalBars = app.persistence.getDailyBarsForTickerMarket.bind(app.persistence);
    vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockImplementationOnce(async (...args) => { reached.resolve(); await release.promise; return originalBars(...args); });
    const oldRun = (predecessor === "ordinary full" ? generateHoldingSnapshots("user-1", app.persistence) : recomputeSnapshotsForTicker("user-1", "acc-1", "PLAIN", "2026-01-01", app.persistence, "TW")).then(value => ({ value, error: undefined }), (error: unknown) => ({ value: undefined, error }));
    try {
      await reached.promise; await retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId);
      const completed = structuredClone(await published());
      expect(completed.actions.every(action => action.generation.status === "current")).toBe(true);
      expect(completed.holdings.rows).toContainEqual(expect.objectContaining({ ticker: "PLAIN", snapshotDate: "2026-01-02", quantity: 2, costBasis: 20, marketValue: 20 }));
      expect(completed.holdings.rows).toContainEqual(expect.objectContaining({ ticker: "PLAIN", snapshotDate: "2026-03-09", quantity: 2, costBasis: 20, marketValue: 40 }));
      expect(completed.holdings.rows).toContainEqual(expect.objectContaining({ ticker: "SYNTH", snapshotDate: "2026-03-09", quantity: 1, costBasis: 340, marketValue: 120.5 }));
      if (predecessor === "ordinary full") expect(completed.holdings.rows).toContainEqual(expect.objectContaining({ ticker: "SYNTH", snapshotDate: "2026-01-02", quantity: 6, costBasis: 600, marketValue: 600 }));
      expect(completed.wallets).toContainEqual(expect.objectContaining({ date: "2026-01-02", balanceNative: -620 }));
      release.resolve(); expect((await oldRun).error).toMatchObject({ code: "snapshot_generation_obsolete" }); expect(await published()).toEqual(completed);
    } finally { release.resolve(); await oldRun; }
  });
  it("[GENERATION failed inherited cohort]: successor publication fails → one retry inherits failed sibling and completes both without another source/audit", async () => {
    await app.persistence.upsertInstruments("user-1", [{ ticker: "OTHER", type: "STOCK", marketCode: "TW", name: "Synthetic Failed Cohort" }]);
    const store = await app.persistence.loadStore("user-1"); createTransaction(store, "user-1", { id: "synthetic-failed-cohort-buy", accountId: "acc-1", ticker: "OTHER", marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await app.persistence.saveStore(store);
    const input = capitalReductionInput("acc-1", { ticker: "OTHER", confirmedWholeQuantity: 3 }); input.announcement = { ...input.announcement, ticker: "OTHER", eventId: "synthetic-failed-cohort-event", officialReference: "synthetic-failed-cohort-source", ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" }; const sibling = await postCapitalReduction(app.persistence, input);
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "OTHER", marketCode: "TW", barDate: "2026-03-09", open: 80, high: 80, low: 80, close: 80, volume: 100, source: "synthetic", quality: "full_bar", ingestedAt: "2026-03-09T06:00:00Z" }]);
    const before = structuredClone(await app.persistence.loadStore("user-1")), reached = deferred(), release = deferred(), originalBars = app.persistence.getDailyBarsForTickerMarket.bind(app.persistence), originalLock = app.persistence.withTransactionWriteLock.bind(app.persistence);
    vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockImplementationOnce(async (...args) => { reached.resolve(); await release.promise; return originalBars(...args); });
    let fail = true; app.persistence.withTransactionWriteLock = (async (owner, execute) => originalLock(owner, writer => execute({ ...writer, commitCapitalReductionGeneration: async (userId, batch) => { if (fail) { fail = false; throw new Error("synthetic cohort publication dependency failure"); } return writer.commitCapitalReductionGeneration(userId, batch); } }))) as typeof app.persistence.withTransactionWriteLock;
    const oldRun = retryCapitalReductionGeneration(app.persistence, ownerContext(), actionId);
    try {
      await reached.promise; await retryCapitalReductionGeneration(app.persistence, ownerContext(), sibling.id);
      expect((await published()).actions.every(action => action.generation.status === "failed")).toBe(true);
      release.resolve(); await oldRun; app.persistence.withTransactionWriteLock = originalLock;
      await retryCapitalReductionGeneration(app.persistence, ownerContext(), sibling.id);
      const completed = await published(); expect(completed.actions.every(action => action.generation.status === "current")).toBe(true);
      expect(completed.holdings.rows).toContainEqual(expect.objectContaining({ ticker: "SYNTH", snapshotDate: "2026-03-09", quantity: 1, costBasis: 340 })); expect(completed.holdings.rows).toContainEqual(expect.objectContaining({ ticker: "OTHER", snapshotDate: "2026-03-09", quantity: 3, costBasis: 540 }));
      const final = await app.persistence.loadStore("user-1"); expect(final.accounting.facts.tradeEvents).toEqual(before.accounting.facts.tradeEvents); expect(final.accounting.facts.cashLedgerEntries).toEqual(before.accounting.facts.cashLedgerEntries); expect(final.accounting.facts.capitalReductions!.replayAudits).toEqual(before.accounting.facts.capitalReductions!.replayAudits);
    } finally { release.resolve(); await oldRun; app.persistence.withTransactionWriteLock = originalLock; }
  });

});
