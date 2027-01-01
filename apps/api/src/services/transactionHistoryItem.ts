import { resolvePurchaseAmounts, roundToDecimal } from "@vakwen/domain";
import type { PurchaseFundingFilter, PurchaseMethod, TransactionHistoryItemDto } from "@vakwen/shared-types";
import type { Transaction } from "../types/store.js";
import { resolveAccountDisplayName } from "./mcpAccountHelpers.js";

export function matchesPurchaseFilters(
  trade: Transaction,
  { purchaseMethod, funding }: { purchaseMethod?: PurchaseMethod; funding?: PurchaseFundingFilter },
) {
  if (!purchaseMethod && !funding) return true;
  if (trade.type !== "BUY") return false;
  if (purchaseMethod && (trade.purchaseMethod ?? "UNKNOWN") !== purchaseMethod) return false;
  if (!funding) return true;
  const purchase = resolvePurchaseAmounts(trade);
  if (funding === "WITH_CASH") return purchase.settlementAmount > 0;
  if (funding === "WITH_POINTS") return purchase.pointsRedemptionAmount > 0;
  return purchase.funding === funding;
}

export function transactionHistoryAmounts(trade: Transaction) {
  const purchase = trade.type === "BUY" ? resolvePurchaseAmounts(trade) : undefined;
  const grossTradeValueAmount = purchase?.effectiveGrossAmount ?? roundToDecimal(trade.quantity * trade.unitPrice, 2);
  const settlementAmount = purchase?.settlementAmount ?? roundToDecimal(grossTradeValueAmount - trade.commissionAmount - trade.taxAmount, 2);
  return {
    brokerGrossAmount: trade.brokerGrossAmount,
    calculatedGrossAmount: purchase?.calculatedGrossAmount,
    grossTradeValueAmount,
    settlementAmount,
    funding: purchase?.funding,
    cashImpactAmount: purchase?.cashImpactAmount ?? settlementAmount,
    cashSource: purchase?.cashSource,
    redemptionSource: purchase?.redemptionSource,
    pointsRedemptionAmount: purchase?.pointsRedemptionAmount,
    ...(trade.pointsFunding && {
      redemptions: purchase?.redemptions,
      redemptionRate: purchase?.redemptionRate,
      pointsProgram: trade.pointsFunding.program,
      pointsCount: trade.pointsFunding.count,
    }),
    settlementAvailable: true,
    bookedCostAmount: purchase?.bookedCostAmount ?? null,
  };
}

export function mapTransactionHistoryItem(
  trade: Transaction,
  accountById: ReadonlyMap<string, { id: string; name: string }>,
  buildRealizedPnlBreakdown: (trade: Transaction) => TransactionHistoryItemDto["realizedPnlBreakdown"],
  includePrivateNote: boolean,
): TransactionHistoryItemDto {
  return {
    id: trade.id,
    accountId: trade.accountId,
    accountName: resolveAccountDisplayName(accountById, trade.accountId),
    ticker: trade.ticker,
    marketCode: trade.marketCode,
    instrumentType: trade.instrumentType,
    type: trade.type,
    quantity: trade.quantity,
    unitPrice: trade.unitPrice,
    priceCurrency: trade.priceCurrency,
    tradeDate: trade.tradeDate,
    tradeTimestamp: trade.tradeTimestamp ?? null,
    bookingSequence: trade.bookingSequence ?? null,
    purchaseMethod: trade.type === "BUY" ? trade.purchaseMethod ?? "UNKNOWN" : undefined,
    settlementDate: trade.settlementDate,
    note: includePrivateNote ? trade.note : undefined,
    ...transactionHistoryAmounts(trade),
    commissionAmount: trade.commissionAmount,
    taxAmount: trade.taxAmount,
    isDayTrade: trade.isDayTrade,
    realizedPnlAmount: trade.realizedPnlAmount ?? null,
    realizedPnlCurrency: trade.realizedPnlCurrency ?? null,
    realizedPnlBreakdown: buildRealizedPnlBreakdown(trade),
    feeProfileId: trade.feeSnapshot.id,
    feeProfileName: trade.feeSnapshot.name,
    bookedAt: trade.bookedAt ?? null,
    feesSource: trade.feesSource ?? "CALCULATED",
  };
}
