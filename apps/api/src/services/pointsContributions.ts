import { attributeContribution, resolvePurchaseAmounts, summarizeContributions } from "@vakwen/domain";
import { MARKET_CODES, type PointsContributionDto, type PointsContributionsDto } from "@vakwen/shared-types";
import type { Store } from "../types/store.js";
import { routeError } from "../lib/routeError.js";
import { resolveAccountDisplayName } from "./mcpAccountHelpers.js";

export interface ContributionFilters {
  fromDate?: string;
  toDate?: string;
  ticker?: string;
  program?: string;
  offset: number;
  limit: number;
}

export function pointsContributions(store: Store, filters: ContributionFilters, accounts?: ReadonlySet<string> | null): PointsContributionsDto {
  const { fromDate, toDate, program, limit, offset } = filters;
  if (fromDate && toDate && fromDate > toDate) throw routeError(400, "invalid_date_range", "fromDate must be on or before toDate");
  const ticker = filters.ticker?.toUpperCase();
  const accountsById = new Map(store.accounts.map(account => [account.id, account]));
  const items: PointsContributionDto[] = [];
  const purchases = store.accounting.facts.tradeEvents.filter(trade =>
    trade.type === "BUY" && trade.pointsFunding && (!accounts || accounts.has(trade.accountId)) &&
    (!fromDate || trade.tradeDate >= fromDate) && (!toDate || trade.tradeDate <= toDate) &&
    (!ticker || ticker === trade.ticker))
    .sort((left, right) => right.tradeDate.localeCompare(left.tradeDate) || left.id.localeCompare(right.id));
  for (const trade of purchases) {
    const marketCode = MARKET_CODES.find(code => code === trade.marketCode);
    if (!marketCode) throw routeError(409, "unknown_trade_market", "Trade market is unavailable");
    for (const line of resolvePurchaseAmounts(trade).redemptions ?? []) {
      const allocation = attributeContribution(line);
      if (program && allocation.program !== program) continue;
      items.push({
        ...allocation, currency: trade.priceCurrency, ticker: trade.ticker, marketCode,
        tradeDate: trade.tradeDate, accountId: trade.accountId, accountName: resolveAccountDisplayName(accountsById, trade.accountId),
      });
    }
  }
  return { total: items.length, totals: summarizeContributions(items), limit, offset, items: items.slice(offset, offset + limit) };
}
