import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QuoteSnapshot } from "@vakwen/domain";
import { buildApp } from "../../src/app.js";
import { generateHoldingSnapshots } from "../../src/services/snapshotGeneration.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { previewCapitalReductionAnnouncement, confirmCapitalReductionAnnouncement, retryCapitalReductionAnnouncementGeneration, retryCapitalReductionGeneration } from "../../src/services/capitalReduction.js";
import { buildCapitalReductionPortfolioSummary } from "../../src/services/capitalReductionReporting.js";
import { loadCapitalReductionValuations, registeredCapitalReductionValuationKey, capitalReductionAccountApplicability } from "../../src/services/capitalReductionValuation.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { capitalReductionInput, confirmation, ownerContext, seedCapitalReductionHolding, postCapitalReduction } from "../helpers/capitalReductionFixtures.js";

describe("capital reduction account applicability", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); });
  afterEach(async () => { vi.restoreAllMocks(); await app.close(); });
  it.each(["first buy after conversion", "sold before conversion then rebought"])("[REVIEW-F01]: another owner's public terms and %s → ordinary stock value without conversion obligation", async history => {
    const owner = await app.persistence.resolveOrCreateUser("google", "synthetic-announcement-owner", { email: "synthetic-announcement-owner@example.test" });
    const ownerFixture = await seedCapitalReductionHolding(app.persistence, owner.userId);
    const terms = capitalReductionInput(ownerFixture.accountId).announcement;
    const publication = await previewCapitalReductionAnnouncement(app.persistence, ownerContext(owner.userId), { accountId: ownerFixture.accountId, announcement: terms, reason: "synthetic-owner-A-private-registration-reason" });
    expect(publication.blockers).toEqual([]);
    await confirmCapitalReductionAnnouncement(app.persistence, ownerContext(owner.userId), confirmation(publication));
    const failedBars = vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockRejectedValue(new Error("synthetic unrelated source owner dependency offline"));
    const failed = await retryCapitalReductionAnnouncementGeneration(app.persistence, ownerContext(owner.userId), ownerFixture.accountId, terms.eventId, terms.version);
    expect(failed.generation.status).toBe("failed"); failedBars.mockRestore();
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Later Buyer Stock" }]);
    const store = await app.persistence.loadStore("user-1"), accountId = store.accounts[0]!.id;
    expect(store.accounting.facts.capitalReductions!.announcements).toContainEqual(terms);
    if (history === "sold before conversion then rebought") {
      createTransaction(store, "user-1", { id: "synthetic-old-buy", accountId, ticker: "SYNTH", marketCode: "TW", quantity: 10, unitPrice: 30, priceCurrency: "TWD", tradeDate: "2026-01-05", type: "BUY", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
      createTransaction(store, "user-1", { id: "synthetic-pre-event-sell", accountId, ticker: "SYNTH", marketCode: "TW", quantity: 10, unitPrice: 35, priceCurrency: "TWD", tradeDate: "2026-01-20", type: "SELL", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    }
    createTransaction(store, "user-1", { id: "synthetic-post-event-buy", accountId, ticker: "SYNTH", marketCode: "TW", quantity: 10, unitPrice: 60.25, priceCurrency: "TWD", tradeDate: "2026-03-01", type: "BUY", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    await app.persistence.saveStore(store);
    const current = await app.persistence.loadStore("user-1");
    const quote: QuoteSnapshot = { ticker: "SYNTH", marketCode: "TW", close: 60.25, previousClose: 60, change: 0.25, changePercent: null, asOf: "2026-03-02", source: "synthetic-new-share-quote", isProvisional: false };
    const summary = buildCapitalReductionPortfolioSummary(current, [quote], "2026-03-02");
    expect(summary).toMatchObject({ deliveredStockValueAmount: 602.5, valuationComplete: true, returnsComplete: true, outstandingRepaymentAmount: 0, pendingFractionValueAmount: 0 });
    const cash = current.accounting.facts.cashLedgerEntries.reduce((sum, row) => sum + row.amount, 0);
    expect(summary!.navAmount).toBe(602.5 + cash);
    expect(current.accounting.facts.positionActions).toHaveLength(0); expect(current.accounting.facts.capitalReductions!.actions).toHaveLength(0);
    const response = await app.inject({ method: "GET", url: `/portfolio/capital-reductions?accountId=${accountId}` });
    expect(response.statusCode).toBe(200); expect(response.json().announcements).toContainEqual(terms);
    expect(response.body).not.toContain("synthetic-owner-A-private-registration-reason");
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "SYNTH", marketCode: "TW", barDate: "2026-03-02", open: 60.25, high: 60.25, low: 60.25, close: 60.25, volume: 100, source: "synthetic-new-basis", quality: "full_bar", ingestedAt: "2026-03-02T06:00:00Z" }]);
    await generateHoldingSnapshots("user-1", app.persistence);
    const snapshots = await app.persistence.listHoldingSnapshots("user-1", { accountIds: [accountId], startDate: "2026-03-02", endDate: "2026-03-02", includeProvisional: true, limit: 20, offset: 0 });
    expect(snapshots.rows).toEqual([expect.objectContaining({ ticker: "SYNTH", quantity: 10, closePrice: 60.25, marketValue: 602.5, isProvisional: false })]);
  });
  it("[REVIEW-F01 eligible control]: old holder during suspension → dated old value, then unposted conversion stays incomplete", async () => {
    await seedCapitalReductionHolding(app.persistence);
    const terms = capitalReductionInput().announcement;
    const preview = await previewCapitalReductionAnnouncement(app.persistence, ownerContext(), { accountId: "acc-1", announcement: terms, reason: "Synthetic eligible source" });
    await confirmCapitalReductionAnnouncement(app.persistence, ownerContext(), confirmation(preview));
    (app.persistence as MemoryPersistence)._seedDailyBars([{ ticker: "SYNTH", marketCode: "TW", barDate: "2026-01-30", open: 31, high: 31, low: 31, close: 31, volume: 1000, source: "synthetic", quality: "full_bar", ingestedAt: "2026-01-30T06:00:00Z" }]);
    const store = await app.persistence.loadStore("user-1");
    const suspended = await loadCapitalReductionValuations(store, app.persistence, "2026-02-04");
    expect(suspended.get(registeredCapitalReductionValuationKey("acc-1", terms))).toMatchObject({ status: "SUSPENDED", deliveredShareValue: 31000, sharePrice: 31, valuationDate: "2026-01-30" });
    expect(buildCapitalReductionPortfolioSummary(store, [], "2026-02-04", suspended)).toMatchObject({ deliveredStockValueAmount: 31000, valuationComplete: true, outstandingRepaymentAmount: 0 });
    const due = await loadCapitalReductionValuations(store, app.persistence, "2026-02-09");
    expect(due.get(registeredCapitalReductionValuationKey("acc-1", terms))).toMatchObject({ status: "INCOMPLETE", deliveredShareValue: null });
    expect(buildCapitalReductionPortfolioSummary(store, [], "2026-02-09", due)).toMatchObject({ deliveredStockValueAmount: null, navAmount: null, returnsComplete: false });
    expect(store.accounting.facts.capitalReductions!.actions).toHaveLength(0);
  });
  it("[REVIEW-F01 future first buy]: first trade after historical suspension date → no invented old holding or incomplete valuation", async () => {
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Future First Buy" }]);
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-future-first-buy", accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", quantity: 10, unitPrice: 60, priceCurrency: "TWD", tradeDate: "2026-03-01", type: "BUY", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    await app.persistence.saveStore(store);
    const terms = capitalReductionInput().announcement;
    const preview = await previewCapitalReductionAnnouncement(app.persistence, ownerContext(), { accountId: "acc-1", announcement: terms, reason: "Synthetic historical source with future first trade" });
    await confirmCapitalReductionAnnouncement(app.persistence, ownerContext(), confirmation(preview));
    const current = await app.persistence.loadStore("user-1");
    expect(capitalReductionAccountApplicability(current, "acc-1", terms, "2026-02-04").applicable).toBe(false);
    const values = await loadCapitalReductionValuations(current, app.persistence, "2026-02-04");
    expect(values.has(registeredCapitalReductionValuationKey("acc-1", terms))).toBe(false);
    expect(buildCapitalReductionPortfolioSummary(current, [], "2026-02-04", values)).toMatchObject({ deliveredStockValueAmount: 0, navAmount: 0, valuationComplete: true, returnsComplete: true, outstandingRepaymentAmount: 0, pendingFractionValueAmount: 0 });
  });
  it("[REVIEW-F01 zero whole control]: posted fraction-only history → remains applicable without a current holding", async () => {
    await seedCapitalReductionHolding(app.persistence, "user-1", [1]);
    const input = capitalReductionInput("acc-1", { confirmedWholeQuantity: 0 });
    input.announcement = { ...input.announcement, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "4" };
    const action = await postCapitalReduction(app.persistence, input);
    await retryCapitalReductionGeneration(app.persistence, ownerContext(), action.id);
    const store = await app.persistence.loadStore("user-1");
    expect(store.accounting.projections.holdings).toHaveLength(0);
    expect(capitalReductionAccountApplicability(store, "acc-1", input.announcement, "2026-02-09").applicable).toBe(true);
    expect(action.calculation).toMatchObject({ wholeQuantity: 0, fractionalQuantity: "0.5", fractionalCostAmount: 26, estimatedFractionAmount: 28 });
    expect(buildCapitalReductionPortfolioSummary(store, [], "2026-02-09")).toMatchObject({ deliveredStockValueAmount: 0, outstandingRepaymentAmount: 4, pendingFractionValueAmount: 28, cashBalanceAmount: -30, navAmount: 2, valuationComplete: true, returnsComplete: true });
  });

});
