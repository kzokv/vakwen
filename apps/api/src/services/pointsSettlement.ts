import { routeError } from "../lib/routeError.js";
import { resolvePurchaseAmounts } from "@vakwen/domain";
import { currencyFor } from "@vakwen/shared-types";
import type { AccountingStore } from "../types/store.js";

/** Validate each reconciled points settlement before replacing facts or publishing a replay. */
export function assertPointsSettlements(userId: string, { facts }: AccountingStore) {
  const purchases = new Map(facts.tradeEvents.filter(t => t.pointsFunding).map(t => [t.id, t]));
  const seen = new Set<string>();
  for (const entry of facts.cashLedgerEntries) {
    const trade = entry.relatedTradeEventId && purchases.get(entry.relatedTradeEventId);
    if (!trade) {
      if (entry.amount === 0) throw routeError(409, "invalid_points_settlement", "Zero settlement requires a points purchase");
      continue;
    }
    if (seen.has(trade.id) || trade.type !== "BUY" || trade.userId !== userId ||
        entry.userId !== userId || entry.accountId !== trade.accountId ||
        entry.currency !== trade.priceCurrency || entry.currency !== currencyFor(trade.marketCode) ||
        entry.entryType !== "TRADE_SETTLEMENT_OUT" || entry.source !== "trade_settlement" ||
        entry.sourceReference !== trade.id || entry.amount !== resolvePurchaseAmounts(trade).cashImpactAmount || entry.relatedDividendLedgerEntryId ||
        entry.relatedCapitalReductionId || entry.fxTransferId || entry.fxRateToUsd != null ||
        entry.reversalOfCashLedgerEntryId || entry.entryDate !== trade.tradeDate) {
      throw routeError(409, "invalid_points_settlement", "Invalid or duplicate points settlement");
    }
    seen.add(trade.id);
  }
  if (seen.size !== purchases.size) throw routeError(409, "invalid_points_settlement", "Missing points settlement");
}
