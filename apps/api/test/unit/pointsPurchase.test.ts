import { describe, expect, it } from "vitest";
import { MARKET_CODES, currencyFor } from "@vakwen/shared-types";
import { createTransaction } from "../../src/services/portfolio.js";
import { createStore } from "../../src/services/store.js";

describe.each(MARKET_CODES)("external points in %s", marketCode => {
  it.each(["STOCK", "ETF", "BOND_ETF"] as const)("%s: matching currency → full cost with no debit", type => {
    const store = createStore();
    const account = store.accounts[0]!;
    const currency = currencyFor(marketCode);
    account.defaultCurrency = currency;
    store.feeProfiles.find(profile => profile.id === account.feeProfileId)!.commissionCurrency = currency;
    const ticker = "SYNTH";
    store.instruments.push({ ticker, type, marketCode, isProvisional: false, lastSyncedAt: null });
    const trade = createTransaction(store, store.userId, {
      id: "synthetic-buy", ticker, marketCode, priceCurrency: currency, accountId: account.id,
      tradeDate: "2026-01-02", type: "BUY", unitPrice: 100, quantity: 10, isDayTrade: false,
      commissionAmount: 0.0125, taxAmount: 0,
      pointsFunding: { currency, evidence: "BROKER_STATEMENT", cashAmount: 0, amount: 1000.0125 },
    });
    expect(trade.instrumentType).toBe(type);
    expect(store.accounting.facts.cashLedgerEntries.filter(row => row.relatedTradeEventId === trade.id))
      .toMatchObject([{ amount: 0, currency }]);
    expect(store.accounting.projections.lots.find(row => row.ticker === ticker))
      .toMatchObject({ totalCostAmount: 1000.0125, costCurrency: currency });
  });
});
