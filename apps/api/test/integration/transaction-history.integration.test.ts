import { setRewardFunding } from "../helpers/rewardFunding.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { replayPositionHistory } from "../../src/services/replayPositionHistory.js";
import { buildApp } from "../../src/app.js";
import { transactionPayload } from "../helpers/fixtures.js";

let app: Awaited<ReturnType<typeof buildApp>>;

describe("transaction history route", () => {
  beforeEach(async () => {
    app = await buildApp({ persistenceBackend: "memory" });
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it.each(["missing", "duplicate"])("points purchase: %s settlement → reject replay before replacing facts", async fault => {
    await setRewardFunding(app.persistence);
    const buy = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": fault },
      payload: { ...transactionPayload(), pointsFunding: { evidence: "USER_INSTRUCTION", currency: "TWD", cashAmount: 0 } } });
    expect(buy.statusCode).toBe(200);
    const lock = app.persistence.withTransactionWriteLock.bind(app.persistence);
    vi.spyOn(app.persistence, "withTransactionWriteLock").mockImplementationOnce((owner, run) =>
      lock(owner, writer => run({
        ...writer,
        loadStore: async (id, options) => {
          const store = structuredClone(await writer.loadStore(id, options));
          const facts = store.accounting.facts;
          const linked = facts.cashLedgerEntries.find(e => e.relatedTradeEventId === buy.json().id)!;
          facts.cashLedgerEntries = fault === "missing" ? [] : [linked, { ...linked, id: "duplicate" }];
          return store;
        },
      })));
    await expect(replayPositionHistory(app.persistence, "user-1", "acc-1", "2330", { marketCode: "TW" }))
      .rejects.toThrow(/settlement/i);
  });

  it("points purchase: sale after 3,000 points → retain contribution and realize only the gain", async () => {
    await setRewardFunding(app.persistence);
    const post = (payload: object, key: string) => app.inject({ method: "POST", url: "/portfolio/transactions",
      headers: { "idempotency-key": key }, payload });
    const trade = transactionPayload({ commissionAmount: 0, taxAmount: 0 });
    const buy = await post({ ...trade, pointsFunding: { evidence: "BROKER_STATEMENT",
      currency: "TWD", count: 3000, cashAmount: 0, amount: 1000 } }, "points-control");
    expect(buy.json()).toMatchObject({ redemptionRate: 1 / 3, pointsRedemptionAmount: 1000 });
    const patch = await app.inject({ method: "PATCH", url: "/portfolio/transactions/" + buy.json().id,
      payload: { commissionAmount: 1 } });
    expect(patch.statusCode).toBe(409);
    const sale = await post({ ...trade, type: "SELL", unitPrice: 120, tradeDate: "2026-02-02" }, "points-sale");
    expect(sale.json()).toMatchObject({ realizedPnlAmount: 200 });
    const history = await app.inject({ method: "GET", url: "/transactions/history" });
    expect(history.json().items).toMatchObject([
      { type: "SELL", settlementAmount: 1200 },
      { type: "BUY", pointsRedemptionAmount: 1000, pointsCount: 3000, settlementAmount: 0 },
    ]);
  });

  it("direct purchase: post → retain note, method and settlement date in history", async () => {
    const context = { note: "January order", purchaseMethod: "RECURRING", settlementDate: "2026-01-08" };
    const result = await app.inject({
      method: "POST", url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-context" },
      payload: { ...transactionPayload({ tradeDate: "2026-01-06" }), ...context },
    });
    expect(result.statusCode).toBe(200);
    const history = await app.inject({ method: "GET", url: "/transactions/history?purchaseMethod=RECURRING" });
    expect(history.json().items).toMatchObject([{ tradeDate: "2026-01-06", ...context }]);
    const other = await app.inject({ method: "GET", url: "/transactions/history?purchaseMethod=UNKNOWN" });
    expect(other.json().total).toBe(0);
  });

  it("broker gross: preview → retain original price and booked cost in history", async () => {
    const payload = { ...transactionPayload({ quantity: 37, unitPrice: 27.05, commissionAmount: 1, taxAmount: 0 }), brokerGrossAmount: 1000 };
    const preview = await app.inject({ method: "POST", url: "/portfolio/transactions/preview", payload });
    expect(preview.json()).toMatchObject({
      calculatedGrossAmount: 1000.85, effectiveGrossAmount: 1000, grossMismatch: true, bookedCostAmount: 1001,
    });
    const posted = await app.inject({
      method: "POST", url: "/portfolio/transactions", payload,
      headers: { "idempotency-key": "broker-control" },
    });
    expect(posted.statusCode).toBe(200);
    const history = await app.inject({ method: "GET", url: "/transactions/history" });
    expect(history.json().items).toMatchObject([{
      brokerGrossAmount: 1000, grossTradeValueAmount: 1000, unitPrice: 27.05, bookedCostAmount: 1001, settlementAmount: 1001,
    }]);
  });

  it.each([
    { brokerGrossAmount: 0 },
    { brokerGrossAmount: 0.00001 },
    { type: "SELL", brokerGrossAmount: 1000 },
    { type: "SELL", purchaseMethod: "RECURRING" },
    { settlementDate: "2026-02-30" },
  ])("invalid purchase context: %j → reject before posting", async fields => {
    const result = await app.inject({
      method: "POST", url: "/portfolio/transactions",
      headers: { "idempotency-key": "invalid-context" },
      payload: { ...transactionPayload({}), ...fields },
    });
    expect(result.statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/transactions/history" })).json().total).toBe(0);
  });

  it.each(["estimate", "preview"])("broker gross: suggested fee exceeds supported cost → %s returns 400", async route => {
    const payload = { ...transactionPayload({}), brokerGrossAmount: 900719925474, commissionAmount: undefined };
    const result = await app.inject({ method: "POST", url: `/portfolio/transactions/${route}`, payload });
    expect(result.statusCode).toBe(400);
  });

  it("normalizes realized filters to sells and returns realized aggregates", async () => {
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-realized-buy-1" },
      payload: transactionPayload({
        tradeDate: "2026-01-01",
        quantity: 10,
        unitPrice: 100,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-realized-sell-1" },
      payload: transactionPayload({
        tradeDate: "2026-01-10",
        type: "SELL",
        quantity: 5,
        unitPrice: 100,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-realized-buy-2" },
      payload: transactionPayload({
        tradeDate: "2026-01-11",
        quantity: 10,
        unitPrice: 100,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-realized-sell-2" },
      payload: transactionPayload({
        tradeDate: "2026-01-20",
        type: "SELL",
        quantity: 5,
        unitPrice: 110,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });

    const response = await app.inject({
      method: "GET",
      url: "/transactions/history?type=BUY&pnl=realized&marketCode=TW&from=2026-01-01&to=2026-01-31&limit=50&offset=0",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        expect.objectContaining({
          type: "SELL",
          tradeDate: "2026-01-20",
          realizedPnlAmount: 50,
          marketCode: "TW",
        }),
        expect.objectContaining({
          type: "SELL",
          tradeDate: "2026-01-10",
          realizedPnlAmount: 0,
          marketCode: "TW",
        }),
      ],
      total: 2,
      limit: 50,
      offset: 0,
      aggregates: {
        realizedPnlByCurrency: [
          { currency: "TWD", amount: 50 },
        ],
      },
    });
  });

  it("sorts by realized P&L with nulls last and keeps total independent from pagination", async () => {
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-sort-buy-1" },
      payload: transactionPayload({
        ticker: "2330",
        tradeDate: "2026-01-01",
        quantity: 10,
        unitPrice: 100,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-sort-sell-1" },
      payload: transactionPayload({
        ticker: "2330",
        tradeDate: "2026-01-02",
        type: "SELL",
        quantity: 5,
        unitPrice: 110,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-sort-buy-2" },
      payload: transactionPayload({
        ticker: "2317",
        tradeDate: "2026-01-03",
        quantity: 10,
        unitPrice: 100,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-sort-sell-2" },
      payload: transactionPayload({
        ticker: "2330",
        tradeDate: "2026-01-04",
        type: "SELL",
        quantity: 5,
        unitPrice: 120,
        commissionAmount: 0,
        taxAmount: 0,
      }),
    });

    const response = await app.inject({
      method: "GET",
      url: "/transactions/history?sortBy=realizedPnl&sortOrder=asc&limit=2&offset=1",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      items: [
        expect.objectContaining({
          ticker: "2330",
          type: "SELL",
          tradeDate: "2026-01-04",
          realizedPnlAmount: 100,
        }),
        expect.objectContaining({
          ticker: "2317",
          type: "BUY",
          tradeDate: "2026-01-03",
          realizedPnlAmount: null,
        }),
      ],
      total: 4,
      limit: 2,
      offset: 1,
      aggregates: {
        realizedPnlByCurrency: [
          { currency: "TWD", amount: 150 },
        ],
      },
    });
  });

  it("returns canonical BUY booked cost and leaves SELL booked cost unavailable", async () => {
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-booked-cost-buy" },
      payload: transactionPayload({
        tradeDate: "2026-02-01",
        ticker: "2330",
        quantity: 10,
        unitPrice: 100,
        commissionAmount: 2,
        taxAmount: 3,
      }),
    });
    await app.inject({
      method: "POST",
      url: "/portfolio/transactions",
      headers: { "idempotency-key": "history-booked-cost-sell" },
      payload: transactionPayload({
        tradeDate: "2026-02-10",
        ticker: "2330",
        type: "SELL",
        quantity: 5,
        unitPrice: 110,
        commissionAmount: 4,
        taxAmount: 5,
      }),
    });

    const response = await app.inject({
      method: "GET",
      url: "/transactions/history?marketCode=TW&limit=10&offset=0",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().items).toEqual([
      expect.objectContaining({
        type: "SELL",
        tradeDate: "2026-02-10",
        bookedCostAmount: null,
      }),
      expect.objectContaining({
        type: "BUY",
        tradeDate: "2026-02-01",
        bookedCostAmount: 1005,
      }),
    ]);
  });
});
