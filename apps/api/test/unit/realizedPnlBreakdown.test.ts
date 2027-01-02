import { describe, expect, it } from "vitest";
import { buildRealizedPnlBreakdown } from "../../src/services/realizedPnlBreakdown.js";
import { createTransaction, listHoldings } from "../../src/services/portfolio.js";
import { createDefaultFeeProfile, createStore } from "../../src/services/store.js";

describe("buildRealizedPnlBreakdown", () => {
  it("split funding: fractional cost and sale commission → round only the resulting gain", () => {
    const store = createStore();
    const base = { accountId: "acc-1", ticker: "2330", marketCode: "TW" as const,
      priceCurrency: "TWD", quantity: 1, taxAmount: 0, isDayTrade: false };
    createTransaction(store, store.userId, { ...base, id: "reward", type: "BUY", tradeDate: "2026-01-06",
      unitPrice: 10, commissionAmount: 0.0125, pointsFunding: { evidence: "USER_INSTRUCTION", currency: "TWD", amount: 10 } });
    const sale = createTransaction(store, store.userId, { ...base, id: "exit", type: "SELL", tradeDate: "2026-01-07",
      unitPrice: 12, commissionAmount: 0.004 });
    expect(buildRealizedPnlBreakdown(store.accounting, sale)).toMatchObject({
      status: "available", allocatedCostAmount: 10.0125, netProceedsAmount: 11.996, realizedPnlAmount: 1.98,
    });
  });

  it("legacy buys: two fractional commissions → normalize at the weighted-average boundary", () => {
    const store = createStore();
    for (const day of ["01", "02"]) {
      createTransaction(store, store.userId, {
        accountId: "acc-1", ticker: "2330", marketCode: "TW", priceCurrency: "TWD",
        quantity: 1, taxAmount: 0, isDayTrade: false, id: day, type: "BUY",
        tradeDate: `2026-01-${day}`, unitPrice: 10, commissionAmount: 0.004,
      });
    }
    expect(listHoldings(store, store.userId)[0].costBasisAmount).toBe(20.01);
  });

  it("broker gross: four-place charges → preserve basis in holdings and sale breakdown", () => {
    const store = createStore();
    const base = {
      accountId: "acc-1", ticker: "2330", marketCode: "TW" as const, priceCurrency: "TWD",
      quantity: 37, taxAmount: 0, isDayTrade: false,
    };
    createTransaction(store, store.userId, {
      ...base, id: "buy", type: "BUY", tradeDate: "2026-01-01", unitPrice: 27.05,
      brokerGrossAmount: 1000, commissionAmount: 1.2345,
    });
    expect(listHoldings(store, store.userId)[0].costBasisAmount).toBe(1001.2345);
    expect(store.accounting.facts.cashLedgerEntries[0].amount).toBe(-1001.2345);
    const sale = createTransaction(store, store.userId, {
      ...base, id: "sell", type: "SELL", tradeDate: "2026-01-02", unitPrice: 30, commissionAmount: 1,
    });
    expect(buildRealizedPnlBreakdown(store.accounting, sale)).toMatchObject({
      preSaleOpenCostAmount: 1001.2345, allocatedCostAmount: 1001.2345, realizedPnlAmount: 107.77,
    });
  });

  it.each([
    { unitPrice: 33.333333, brokerGrossAmount: undefined },
    { unitPrice: 33.35, brokerGrossAmount: 100 },
  ])("weighted-average sale: price $unitPrice, broker gross $brokerGrossAmount → separate exact and rounded basis", ({ unitPrice, brokerGrossAmount }) => {
    const store = createStore();
    const feeProfile = createDefaultFeeProfile("acc-1", "TWD", "fp-test");
    store.feeProfiles = [feeProfile];

    store.accounting.facts.tradeEvents.push(
      {
        id: "buy-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 3,
        unitPrice,
        brokerGrossAmount,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
      {
        id: "sell-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "SELL",
        quantity: 2,
        unitPrice: 40,
        priceCurrency: "TWD",
        tradeDate: "2026-01-02",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
    );

    const breakdown = buildRealizedPnlBreakdown(
      store.accounting,
      store.accounting.facts.tradeEvents[1]!,
    );

    expect(breakdown).toEqual(expect.objectContaining({
      status: "available",
      exactAverageCostPerShare: 100 / 3,
      roundedAverageCostPerShare: 33.33,
      allocatedCostAmount: 66.67,
      realizedPnlAmount: 13.33,
    }));
    if (!breakdown || breakdown.status !== "available") throw new Error("Expected available realized P&L for the synthetic sale");
    expect(Math.round(breakdown.allocatedCostAmount * 100) + 3333).toBe(10000);
  });

  it("isolates replay state by account, ticker, and market", () => {
    const store = createStore();
    const twProfile = createDefaultFeeProfile("acc-1", "TWD", "fp-tw");
    const usdProfile = createDefaultFeeProfile("acc-2", "USD", "fp-us");
    store.feeProfiles = [twProfile, usdProfile];

    store.accounting.facts.tradeEvents.push(
      {
        id: "other-account-buy",
        userId: "user-1",
        accountId: "acc-2",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 100,
        unitPrice: 1,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: twProfile,
      },
      {
        id: "other-market-buy",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "US",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 100,
        unitPrice: 1,
        priceCurrency: "USD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: usdProfile,
      },
      {
        id: "target-buy",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 10,
        unitPrice: 100,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: twProfile,
      },
      {
        id: "target-sell",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "SELL",
        quantity: 5,
        unitPrice: 120,
        priceCurrency: "TWD",
        tradeDate: "2026-01-02",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: twProfile,
      },
    );

    expect(buildRealizedPnlBreakdown(
      store.accounting,
      store.accounting.facts.tradeEvents[3]!,
    )).toEqual(expect.objectContaining({
      status: "available",
      preSaleOpenQuantity: 10,
      preSaleOpenCostAmount: 1000,
      allocatedCostAmount: 500,
      realizedPnlAmount: 100,
    }));
  });

  it("returns unsupported_cost_basis_method when the accounting policy is not weighted average", () => {
    const store = createStore();
    const feeProfile = createDefaultFeeProfile("acc-1", "TWD", "fp-test");
    store.feeProfiles = [feeProfile];
    store.accounts[0] = {
      ...store.accounts[0]!,
      feeProfileId: feeProfile.id,
    };

    store.accounting.facts.tradeEvents.push(
      {
        id: "buy-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 3,
        unitPrice: 100,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
      {
        id: "sell-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "SELL",
        quantity: 2,
        unitPrice: 120,
        priceCurrency: "TWD",
        tradeDate: "2026-01-02",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
    );

    (store.accounting.policy as { disposalPolicy: string }).disposalPolicy = "FIFO";

    expect(buildRealizedPnlBreakdown(
      store.accounting,
      store.accounting.facts.tradeEvents[1]!,
    )).toEqual({
      status: "unavailable",
      currency: "TWD",
      reason: "unsupported_cost_basis_method",
    });
  });

  it("replays prior split position actions before deriving sell math", () => {
    const store = createStore();
    const feeProfile = createDefaultFeeProfile("acc-1", "TWD", "fp-test");
    store.feeProfiles = [feeProfile];

    store.accounting.facts.tradeEvents.push(
      {
        id: "buy-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 10,
        unitPrice: 100,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
      {
        id: "sell-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "SELL",
        quantity: 15,
        unitPrice: 80,
        priceCurrency: "TWD",
        tradeDate: "2026-01-03",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
    );
    store.accounting.facts.positionActions.push({
      id: "split-1",
      accountId: "acc-1",
      ticker: "2330",
      marketCode: "TW",
      actionType: "SPLIT",
      actionDate: "2026-01-02",
      quantity: 0,
      ratioNumerator: 2,
      ratioDenominator: 1,
      source: "test",
    });

    expect(buildRealizedPnlBreakdown(
      store.accounting,
      store.accounting.facts.tradeEvents[1]!,
    )).toEqual(expect.objectContaining({
      status: "available",
      currency: "TWD",
      preSaleOpenQuantity: 20,
      preSaleOpenCostAmount: 1000,
      exactAverageCostPerShare: 50,
      allocatedCostAmount: 750,
      realizedPnlAmount: 450,
    }));
  });

  it("orders same-day position actions before sells when either side lacks a timestamp", () => {
    const store = createStore();
    const feeProfile = createDefaultFeeProfile("acc-1", "TWD", "fp-test");
    store.feeProfiles = [feeProfile];

    store.accounting.facts.tradeEvents.push(
      {
        id: "buy-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 10,
        unitPrice: 100,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
      {
        id: "sell-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "SELL",
        quantity: 15,
        unitPrice: 80,
        priceCurrency: "TWD",
        tradeDate: "2026-01-02",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
    );
    store.accounting.facts.positionActions.push({
      id: "split-1",
      accountId: "acc-1",
      ticker: "2330",
      marketCode: "TW",
      actionType: "SPLIT",
      actionDate: "2026-01-02",
      actionTimestamp: "2026-01-02T09:00:00.000Z",
      quantity: 0,
      ratioNumerator: 2,
      ratioDenominator: 1,
      source: "test",
    });

    expect(buildRealizedPnlBreakdown(
      store.accounting,
      store.accounting.facts.tradeEvents[1]!,
    )).toEqual(expect.objectContaining({
      status: "available",
      preSaleOpenQuantity: 20,
      allocatedCostAmount: 750,
      realizedPnlAmount: 450,
    }));
  });

  it("does not show derived math when persisted lot allocations diverge from replayed trade fees", () => {
    const store = createStore();
    const feeProfile = createDefaultFeeProfile("acc-1", "TWD", "fp-test");
    store.feeProfiles = [feeProfile];

    store.accounting.facts.tradeEvents.push(
      {
        id: "buy-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "BUY",
        quantity: 10,
        unitPrice: 100,
        priceCurrency: "TWD",
        tradeDate: "2026-01-01",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        feeSnapshot: feeProfile,
      },
      {
        id: "sell-1",
        userId: "user-1",
        accountId: "acc-1",
        ticker: "2330",
        marketCode: "TW",
        instrumentType: "STOCK",
        type: "SELL",
        quantity: 5,
        unitPrice: 120,
        priceCurrency: "TWD",
        tradeDate: "2026-01-02",
        commissionAmount: 0,
        taxAmount: 0,
        isDayTrade: false,
        realizedPnlAmount: 90,
        feeSnapshot: feeProfile,
      },
    );
    store.accounting.projections.lotAllocations.push({
      id: "alloc-1",
      userId: "user-1",
      accountId: "acc-1",
      tradeEventId: "sell-1",
      ticker: "2330",
      lotId: "lot-1",
      lotOpenedAt: "2026-01-01",
      lotOpenedSequence: 0,
      allocatedQuantity: 5,
      allocatedCostAmount: 510,
      costCurrency: "TWD",
    });

    expect(buildRealizedPnlBreakdown(
      store.accounting,
      store.accounting.facts.tradeEvents[1]!,
    )).toEqual({
      status: "unavailable",
      currency: "TWD",
      reason: "unknown",
    });
  });
});
