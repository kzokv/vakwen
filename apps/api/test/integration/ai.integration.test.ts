import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp } from "../../src/app.js";

let app: Awaited<ReturnType<typeof buildApp>>;

describe("ai transactions", () => {
  beforeEach(async () => {
    app = await buildApp({ persistenceBackend: "memory" });
  });

  afterEach(async () => {
    if (app) await app.close();
  });

  it("AI confirmation: buy and sell → preserve separate transaction notes and dates", async () => {
    const base = { ticker: "2330", quantity: 1, unitPrice: 100 };
    const proposals = [
      { ...base, type: "BUY", tradeDate: "2026-01-06", settlementDate: "2026-01-08", purchaseMethod: "ONE_TIME", note: "Buy note" },
      { ...base, type: "SELL", tradeDate: "2026-01-07", settlementDate: "2026-01-09", note: "Sale note" },
    ];
    const confirm = await app.inject({
      method: "POST", url: "/ai/transactions/confirm", payload: { accountId: "acc-1", proposals },
    });
    expect(confirm.statusCode).toBe(200);
    const history = await app.inject({ method: "GET", url: "/portfolio/transactions" });
    expect(history.json()).toMatchObject([proposals[1], proposals[0]]);
    expect(history.json()[0]).not.toHaveProperty("purchaseMethod");
  });

  it("does not partially apply confirm when one proposal fails", async () => {
    const confirm = await app.inject({
      method: "POST",
      url: "/ai/transactions/confirm",
      payload: {
        accountId: "acc-1",
        proposals: [
          {
            type: "BUY",
            ticker: "2330",
            quantity: 1,
            unitPrice: 100,
            tradeDate: "2026-01-01",
            isDayTrade: false,
          },
          {
            type: "BUY",
            ticker: "UNKNOWN",
            quantity: 1,
            unitPrice: 100,
            tradeDate: "2026-01-01",
            isDayTrade: false,
          },
        ],
      },
    });
    expect(confirm.statusCode).toBe(400);

    const transactions = await app.inject({ method: "GET", url: "/portfolio/transactions" });
    expect(transactions.statusCode).toBe(200);
    expect(transactions.json()).toEqual([]);
  });
});
