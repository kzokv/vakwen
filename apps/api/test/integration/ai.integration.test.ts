import { setRewardFunding } from "../helpers/rewardFunding.js";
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

  it("AI funding: capture an explicit redemption → require reviewed proof and post once", async () => {
    await setRewardFunding(app.persistence);
    const call = (action: string, payload: object) => app.inject({ method: "POST", url: "/ai/transactions/" + action, payload });
    const ambiguous = await call("parse", { text: "BUY 2330 37 27.05 2026-01-06 points" });
    expect(ambiguous.json().proposals[0]).toMatchObject({ needsClarification: true });
    const proposal = { type: "BUY", ticker: "2330", quantity: 37, unitPrice: 27.05, brokerGrossAmount: 1000,
      tradeDate: "2026-01-06", commissionAmount: 1, taxAmount: 0, purchaseMethod: "RECURRING", note: "Statement",
      pointsFunding: { currency: "TWD", evidence: "USER_INSTRUCTION", cashAmount: 0 } };
    const parsed = await call("parse", { text: JSON.stringify(proposal) });
    expect(parsed.json().proposals[0]).toMatchObject(proposal);
    const payload = { accountId: "acc-1", proposals: parsed.json().proposals };
    const review = await call("preview", payload);
    expect(review.json()).toMatchObject({ rows: [{ netCashImpactAmount: 0, bookedCostAmount: 1001,
      pointsRedemptionAmount: 1001, calculatedGrossAmount: 1000.85 }], groups: [{ totalPointsRedemptionAmount: 1001 }] });
    expect((await call("confirm", payload)).statusCode).toBe(409);
    const { previewId, capitalReductionDependencyDigest, confirmationDigest } = review.json();
    const approved = { ...payload, capitalReductionPreviewId: previewId, capitalReductionDependencyDigest,
      capitalReductionConfirmationDigest: confirmationDigest };
    expect((await call("confirm", { ...approved, proposals: [{ ...proposal, pointsFunding: { ...proposal.pointsFunding, cashAmount: 1 } }] })).statusCode).toBe(409);
    await setRewardFunding(app.persistence, ["user-1"], true);
    expect((await call("parse", { text: JSON.stringify(proposal) })).statusCode).toBe(403);
    expect((await call("confirm", approved)).statusCode).toBe(403);
    expect((await app.persistence.loadStore("user-1")).accounting.facts.tradeEvents).toHaveLength(0);
    await setRewardFunding(app.persistence);
    for (let attempt = 0; attempt < 2; attempt++) expect((await call("confirm", approved)).json()).toMatchObject({ created: [proposal] });
    expect((await app.persistence.loadStore("user-1")).accounting.facts.cashLedgerEntries).toMatchObject([{ amount: 0 }]);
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
