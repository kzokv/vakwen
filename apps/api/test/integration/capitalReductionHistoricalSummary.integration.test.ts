import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QuoteSnapshot } from "@vakwen/domain";
import { buildApp } from "../../src/app.js";
import { retryCapitalReductionGeneration } from "../../src/services/capitalReduction.js";
import { buildCapitalReductionPortfolioSummary } from "../../src/services/capitalReductionReporting.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { loadCapitalReductionValuations, capitalReductionAccountApplicability } from "../../src/services/capitalReductionValuation.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { capitalReductionInput, postCapitalReduction, seedCapitalReductionHolding, ownerContext } from "../helpers/capitalReductionFixtures.js";

describe("capital reduction as-of summary security universe", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); await seedCapitalReductionHolding(app.persistence); });
  afterEach(async () => { await app.close(); });
  it.each(["closed", "reopened"])("[REVIEW-F03]: later %s holding → before-sale summary retains actual dated542 shares", async currentState => {
    const input = capitalReductionInput();
    const action = await postCapitalReduction(app.persistence, input);
    const sale = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-all-542-sell" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "SELL", quantity: 542, unitPrice: 70, priceCurrency: "TWD", tradeDate: "2026-02-15", commissionAmount: 0, taxAmount: 0, isDayTrade: false } });
    expect(sale.statusCode).toBe(200);
    if (currentState === "reopened") {
      const buy = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-reopen-three" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 3, unitPrice: 80, priceCurrency: "TWD", tradeDate: "2026-03-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false } });
      expect(buy.statusCode).toBe(200);
    }
    const store = await app.persistence.loadStore("user-1");
    expect(store.accounting.projections.holdings.find(row => row.ticker === "SYNTH")?.quantity ?? 0).toBe(currentState === "reopened" ? 3 : 0);
    const quote: QuoteSnapshot = { ticker: "SYNTH", marketCode: "TW", close: 60.25, previousClose: 60, change: 0.25, changePercent: null, asOf: "2026-02-09", source: "synthetic-dated-new-share-quote", isProvisional: false };
    const summary = buildCapitalReductionPortfolioSummary(store, [quote], "2026-02-09");
    expect(summary).toMatchObject({ deliveredStockValueAmount: 32655.5, outstandingRepaymentAmount: 4579, pendingFractionValueAmount: 2, cashBalanceAmount: -30000, navAmount: 7236.5, valuationComplete: true });
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "SYNTH", marketCode: "TW", barDate: "2026-02-09", open: 60.25, high: 60.25, low: 60.25, close: 60.25, volume: 100, source: "synthetic-dated-new-basis", quality: "full_bar", ingestedAt: "2026-02-09T06:00:00Z" }]);
    await retryCapitalReductionGeneration(app.persistence, ownerContext(), action.id);
    const snapshots = await app.persistence.listHoldingSnapshots("user-1", { accountIds: ["acc-1"], startDate: "2026-02-09", endDate: "2026-02-09", includeProvisional: true, limit: 20, offset: 0 });
    expect(snapshots.rows).toEqual([expect.objectContaining({ quantity: 542, closePrice: 60.25, marketValue: 32655.5, costBasis: 25418.69, isProvisional: false })]);
  });
  it("[REVIEW-F03 missing dated price]: later closed stock without new-basis price → incomplete rather than fictional zero", async () => {
    const input = capitalReductionInput(); delete input.announcement.officialReferencePrice;
    await postCapitalReduction(app.persistence, input);
    const sale = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-closed-without-price" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "SELL", quantity: 542, unitPrice: 70, priceCurrency: "TWD", tradeDate: "2026-02-15", commissionAmount: 0, taxAmount: 0, isDayTrade: false } });
    expect(sale.statusCode, sale.body).toBe(200);
    const store = await app.persistence.loadStore("user-1");
    const oldQuote: QuoteSnapshot = { ticker: "SYNTH", marketCode: "TW", close: 31, previousClose: 30, change: 1, changePercent: null, asOf: "2026-01-30", source: "synthetic-old-basis", isProvisional: false };
    expect(buildCapitalReductionPortfolioSummary(store, [oldQuote], "2026-02-09")).toMatchObject({ deliveredStockValueAmount: null, navAmount: null, valuationComplete: false, returnsComplete: false, outstandingRepaymentAmount: 4579, pendingFractionValueAmount: 2 });
    expect(capitalReductionAccountApplicability(store, "acc-1", input.announcement, "2026-02-16").applicable).toBe(true);
    expect(buildCapitalReductionPortfolioSummary(store, [], "2026-02-16")).toMatchObject({ deliveredStockValueAmount: 0, valuationComplete: true, outstandingRepaymentAmount: 4579, pendingFractionValueAmount: 2 });
  });
  it("[REVIEW-F03 future scope]: later first buy of another security → excluded from before-sale stock and price completeness", async () => {
    await postCapitalReduction(app.persistence, capitalReductionInput());
    await app.persistence.upsertInstruments("user-1", [{ ticker: "LATER", type: "STOCK", marketCode: "TW", name: "Synthetic Future Security" }]);
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-future-other-stock", accountId: "acc-1", ticker: "LATER", marketCode: "TW", type: "BUY", quantity: 10, unitPrice: 12, priceCurrency: "TWD", tradeDate: "2026-03-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    await app.persistence.saveStore(store);
    const quote: QuoteSnapshot = { ticker: "SYNTH", marketCode: "TW", close: 60.25, previousClose: 60, change: 0.25, changePercent: null, asOf: "2026-02-09", source: "synthetic-dated-new-share-quote", isProvisional: false };
    expect(buildCapitalReductionPortfolioSummary(await app.persistence.loadStore("user-1"), [quote], "2026-02-09")).toMatchObject({ deliveredStockValueAmount: 32655.5, cashBalanceAmount: -30000, navAmount: 7236.5, valuationComplete: true });
  });
  it("[REVIEW-F03 cached current valuation]: current zero quantity is evidence only → historical summary rebuilds542 dated shares", async () => {
    const action = await postCapitalReduction(app.persistence, capitalReductionInput());
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "SYNTH", marketCode: "TW", barDate: "2026-02-09", open: 60.25, high: 60.25, low: 60.25, close: 60.25, volume: 1000, source: "synthetic", quality: "full_bar", ingestedAt: "2026-02-09T06:00:00Z" }]);
    const sale = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-cached-closed" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "SELL", quantity: 542, unitPrice: 70, priceCurrency: "TWD", tradeDate: "2026-02-15", commissionAmount: 0, taxAmount: 0, isDayTrade: false } });
    expect(sale.statusCode, sale.body).toBe(200);
    const store = await app.persistence.loadStore("user-1");
    const currentValues = await loadCapitalReductionValuations(store, app.persistence, "2026-02-16");
    expect(currentValues.get(action.id)).toMatchObject({ deliveredShareValue: 0, sharePrice: 60.25, valuationDate: "2026-02-09" });
    expect(buildCapitalReductionPortfolioSummary(store, [], "2026-02-09", currentValues)).toMatchObject({ deliveredStockValueAmount: 32655.5, navAmount: 7236.5, valuationComplete: true });
  });

});
