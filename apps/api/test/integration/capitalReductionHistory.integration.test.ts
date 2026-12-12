import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapitalReductionAnnouncementDto } from "@vakwen/shared-types";
import { buildApp } from "../../src/app.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { confirmCapitalReductionAnnouncement, previewCapitalReductionAnnouncement } from "../../src/services/capitalReduction.js";
import { listCapitalReductionHistory } from "../../src/services/capitalReductionHistory.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { capitalReductionInput, confirmation, ownerContext, postCapitalReduction, seedCapitalReductionHolding } from "../helpers/capitalReductionFixtures.js";

describe("ticker capital reduction history", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); });
  afterEach(async () => { await app.close(); });

  const terms = {
    ...capitalReductionInput().announcement,
    suspensionStartDate: "2026-02-03",
    conversionTimestamp: "2026-02-06T09:00:00+08:00",
  };

  async function publish(announcement: CapitalReductionAnnouncementDto = terms, context = ownerContext(), accountId = "acc-1") {
    const preview = await previewCapitalReductionAnnouncement(app.persistence, context, {
      accountId, announcement, reason: "Register official terms",
    });
    expect(preview.blockers).toEqual([]);
    const proof = confirmation(preview);
    await confirmCapitalReductionAnnouncement(app.persistence, context, proof);
    return proof;
  }

  function seedClose(barDate: string, close: number, source = "synthetic", quality: "full_bar" | "close_only" = "full_bar") {
    (app.persistence as MemoryPersistence)._seedDailyBars([{
      ticker: "SYNTH", marketCode: "TW", barDate, close, open: close, high: close, low: close,
      source, volume: quality === "full_bar" ? 100 : 0, quality, ingestedAt: `${barDate}T06:00:00Z`,
    }]);
  }

  async function trade(id: string, accountId: string, tradeDate: string, type: "BUY" | "SELL", quantity: number, tradeTimestamp?: string) {
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", {
      id, accountId, type, tradeDate, tradeTimestamp, quantity, ticker: "SYNTH", marketCode: "TW",
      unitPrice: 30, priceCurrency: "TWD", commissionAmount: 0, taxAmount: 0, isDayTrade: false,
    });
    await app.persistence.saveStore(store);
  }

  it("registered conversion: read history after both accounts later closed → show total shares and dated close without account posting", async () => {
    await seedCapitalReductionHolding(app.persistence, "user-1", [10000]);
    const second = await app.persistence.createAccount({
      userId: "user-1", name: "Second brokerage", defaultCurrency: "TWD", accountType: "broker",
      auditInput: { actorUserId: "user-1" },
    });
    await trade("second-buy", second.account.id, "2026-01-05", "BUY", 5000);
    await trade("first-later-sell", "acc-1", "2026-03-02", "SELL", 10000);
    await trade("second-later-sell", second.account.id, "2026-03-02", "SELL", 5000);
    await publish();
    seedClose("2026-02-02", 31);
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ events: [{
      eventId: terms.eventId, conversionDate: terms.conversionDate, preConversionShares: 15000,
      oldShareClose: { price: 31, tradingDate: "2026-02-02" },
    }] });
    const before = await listCapitalReductionHistory(app.persistence, ownerContext(), "SYNTH", "2026-02-06T00:59:59Z");
    expect(before.events).toEqual([]);
  });

  it("missing last close: read an eligible event → retain share count without falling back to an earlier or new-share close", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await publish();
    seedClose("2026-01-30", 30);
    seedClose("2026-02-06", 57.8);
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.json().events).toEqual([expect.objectContaining({ preConversionShares: 1000, oldShareClose: null })]);
  });

  it("inconsistent announcement dates: last session would be after conversion → withhold the price", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await publish({ ...terms, suspensionStartDate: "2026-02-10", suspensionEndDate: "2026-02-11" });
    seedClose("2026-02-09", 57.8);
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.statusCode).toBe(200);
    expect(response.json().events).toEqual([expect.objectContaining({ preConversionShares: 1000, oldShareClose: null })]);
  });

  it.each([
    "/portfolio/capital-reductions/history",
    "/portfolio/capital-reductions/history?ticker=%20",
    "/portfolio/capital-reductions/history?ticker=SYNTH&accountId=acc-1",
  ])("malformed history query %s → rejects the request", async (url) => {
    const response = await app.inject({ method: "GET", url });
    expect(response.statusCode).toBe(400);
  });

  it("price evidence lookup fails: read an eligible event → retain shares and report price unavailable", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await publish();
    const failure = vi.spyOn(app.persistence, "getDailyBarsForTickerMarket").mockRejectedValueOnce(new Error("Price evidence unavailable"));
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(failure).toHaveBeenCalledWith("SYNTH", "TW", "2026-02-02", "2026-02-02");
    expect(response.statusCode).toBe(200);
    expect(response.json().events).toEqual([expect.objectContaining({ preConversionShares: 1000, oldShareClose: null })]);
  });

  it("confirmed calendar closure: read a Monday suspension → use the preceding Friday's close", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await publish({ ...terms, suspensionStartDate: "2026-02-02" });
    await app.persistence.saveMarketCalendarPreview({
      previewToken: "taiwan-2026", importOperationId: "taiwan-2026-calendar-import",
      marketCode: "TW", calendarYear: 2026, sourceId: null, sourceType: "official_source",
      label: "TWSE calendar fixture", sourceUrl: null, retrievedAt: "2026-01-01T00:00:00Z",
      coverage: { scope: "full_year", evidence: "Calendar fixture for a regular weekend" },
      replaceConfirmedRequired: false, warnings: [], exceptions: [],
      diff: { addedExceptions: [], removedExceptions: [], changedExceptions: [] },
      annualCounts: { tradingDayCount: 261, nonTradingDayCount: 104, weekdayClosedCount: 0, weekendOpenCount: 0 },
      createdAt: "2026-01-01T00:00:00Z",
    });
    await app.persistence.confirmMarketCalendarPreview({ previewToken: "taiwan-2026" });
    seedClose("2026-01-30", 30);
    seedClose("2026-02-01", 99);
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.statusCode).toBe(200);
    expect(response.json().events).toEqual([expect.objectContaining({ oldShareClose: { price: 30, tradingDate: "2026-01-30" } })]);
  });

  it("portfolio scope: request another portfolio's history → include it only with an active share", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await publish();
    const reader = await app.persistence.resolveOrCreateUser("google", "history-reader", { email: "history-reader@example.test" }, { role: "viewer" });
    const headers = { "x-user-id": reader.userId, "x-user-role": "viewer", "x-context-user-id": "user-1" };
    const url = "/portfolio/capital-reductions/history?ticker=SYNTH";
    const beforeGrant = await app.inject({ method: "GET", url, headers });
    expect(beforeGrant.statusCode).toBe(200);
    expect(beforeGrant.json()).toEqual({ events: [] });
    await app.persistence.createShareGrant({ ownerUserId: "user-1", granteeUserId: reader.userId, auditInput: { actorUserId: "user-1" } });
    const afterGrant = await app.inject({ method: "GET", url, headers });
    expect(afterGrant.statusCode).toBe(200);
    expect(afterGrant.json().events).toEqual([expect.objectContaining({ eventId: terms.eventId, preConversionShares: 1000 })]);
    const { accountId } = await seedCapitalReductionHolding(app.persistence, reader.userId, [10]);
    await publish(terms, ownerContext(reader.userId), accountId);
    const ownPortfolio = await app.inject({ method: "GET", url, headers: { "x-user-id": reader.userId, "x-user-role": "viewer" } });
    expect(ownPortfolio.statusCode).toBe(200);
    expect(ownPortfolio.json().events).toEqual([expect.objectContaining({ eventId: terms.eventId, preConversionShares: 10 })]);
  });

  it.each([
    { source: "yahoo-chart-close", expected: null },
    { source: "twse-stock-day-close", expected: { price: 33, tradingDate: "2026-02-02" } },
  ])("close-only $source on last trading session → show only a verified exchange close", async ({ source, expected }) => {
    await seedCapitalReductionHolding(app.persistence);
    await publish();
    seedClose("2026-02-02", 33, source, "close_only");
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.statusCode).toBe(200);
    expect(response.json().events).toEqual([expect.objectContaining({ preConversionShares: 1000, oldShareClose: expected })]);
  });

  it.each([
    { conversionTimestamp: terms.conversionTimestamp, tradeTimestamp: "2026-02-06T08:59:59+08:00", visible: true },
    { conversionTimestamp: terms.conversionTimestamp, tradeTimestamp: "2026-02-06T09:00:00+08:00", visible: false },
    { conversionTimestamp: terms.conversionTimestamp, tradeTimestamp: "2026-02-06T09:01:00+08:00", visible: false },
    { conversionTimestamp: terms.conversionTimestamp, tradeTimestamp: undefined, visible: false },
    { conversionTimestamp: undefined, tradeTimestamp: "2026-02-06T09:00:00+08:00", visible: false },
  ])("conversion at $conversionTimestamp: first buy at $tradeTimestamp → visibility $visible", async ({ conversionTimestamp, tradeTimestamp, visible }) => {
    await seedCapitalReductionHolding(app.persistence, "user-1", []);
    await trade("first-buy", "acc-1", terms.conversionDate, "BUY", 100, tradeTimestamp);
    await publish({ ...terms, conversionTimestamp });
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.statusCode).toBe(200);
    expect(response.json().events).toEqual(visible ? [expect.objectContaining({ preConversionShares: 100 })] : []);
  });

  it("no shares at conversion: buy later after selling the original holding → omit the event", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await trade("pre-conversion-sell", "acc-1", "2026-01-14", "SELL", 1000);
    await trade("post-conversion-buy", "acc-1", "2026-03-02", "BUY", 700);
    await publish();
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.json()).toEqual({ events: [] });
  });

  it("announcement correction: move the historical conversion boundary → recalculate one row and preserve the posted terms", async () => {
    await seedCapitalReductionHolding(app.persistence);
    const input = capitalReductionInput("acc-1", { announcement: terms });
    await postCapitalReduction(app.persistence, input);
    await trade("post-original-conversion-buy", "acc-1", "2026-02-09", "BUY", 50);
    const corrected = {
      ...terms, version: 2, suspensionStartDate: "2026-02-10", suspensionEndDate: "2026-02-11",
      exchangeRecordDate: "2026-02-11", conversionDate: "2026-02-12",
      conversionTimestamp: "2026-02-12T09:00:00+08:00", scheduledPaymentDate: "2026-02-13",
    };
    const publishChange = vi.fn().mockResolvedValue(undefined);
    const context = { ...ownerContext(), publish: publishChange };
    const proof = await publish(corrected, context);
    await confirmCapitalReductionAnnouncement(app.persistence, context, proof);
    expect(publishChange).toHaveBeenCalledExactlyOnceWith({
      accountId: "acc-1", ticker: "SYNTH", actionId: terms.eventId, kind: "announcement", generationStatus: "published",
    });
    seedClose("2026-02-02", 31);
    seedClose("2026-02-09", 34);
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.json()).toEqual({ events: [{
      eventId: terms.eventId, conversionDate: corrected.conversionDate, preConversionShares: 1050,
      oldShareClose: { price: 34, tradingDate: "2026-02-09" },
    }] });
    const store = await app.persistence.loadStore("user-1");
    expect(store.accounting.facts.capitalReductions?.actions[0]?.revisions[0]?.input.announcement.version).toBe(1);
  });

  it("announcement correction: move behind another posted conversion → preserve confirmed shares and its later activity", async () => {
    await seedCapitalReductionHolding(app.persistence);
    await postCapitalReduction(app.persistence, capitalReductionInput("acc-1", { announcement: terms }));
    const subsequent = {
      ...terms, eventId: "subsequent-event", officialReference: "subsequent-announcement",
      suspensionStartDate: "2026-02-17", suspensionEndDate: "2026-02-19", exchangeRecordDate: "2026-02-19",
      conversionDate: "2026-02-20", conversionTimestamp: "2026-02-20T09:00:00+08:00", scheduledPaymentDate: "2026-02-23",
      ratioNumerator: "1", ratioDenominator: "2",
    };
    await postCapitalReduction(app.persistence, capitalReductionInput("acc-1", {
      announcement: subsequent, confirmedWholeQuantity: 271, evidenceReference: "subsequent-delivery",
    }));
    await trade("subsequent-buy", "acc-1", "2026-02-23", "BUY", 10);
    await publish({
      ...terms, version: 2, suspensionStartDate: "2026-02-24", suspensionEndDate: "2026-02-25", exchangeRecordDate: "2026-02-25",
      conversionDate: "2026-02-26", conversionTimestamp: "2026-02-26T09:00:00+08:00", scheduledPaymentDate: "2026-02-27",
    });
    const response = await app.inject({ method: "GET", url: "/portfolio/capital-reductions/history?ticker=SYNTH" });
    expect(response.statusCode).toBe(200);
    expect(response.json().events).toEqual([
      expect.objectContaining({ eventId: terms.eventId, preConversionShares: 281 }),
      expect.objectContaining({ eventId: subsequent.eventId, preConversionShares: 542 }),
    ]);
  });
});
