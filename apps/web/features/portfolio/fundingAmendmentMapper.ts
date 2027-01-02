import { resolvePurchaseAmounts, type PointsFunding } from "@vakwen/domain";
import type { RewardFundingAccess, PostedTransactionMutationConfirmRequestDto, PostedTransactionMutationUpdateItemDto, TransactionHistoryItemDto } from "@vakwen/shared-types";

// History lists omit the detailed payment evidence returned for a single trade.
export function canAmendPurchase(item: Pick<TransactionHistoryItemDto, "type" | "funding" | "pointsFunding">, access: RewardFundingAccess) {
  if (item.type !== "BUY") return false;
  const funded = item.funding === "SPLIT" || item.funding === "POINTS_ONLY" || !!item.pointsFunding;
  return funded ? access.canCorrect : access.canFund;
}

export function editableFunding(recorded?: PointsFunding) {
  if (!recorded) return null;
  const { cashDerived, ...points } = recorded;
  if (cashDerived) delete points.cashAmount;
  return points;
}

type Purchase = Pick<TransactionHistoryItemDto, "id" | "type" | "priceCurrency" | "unitPrice" | "quantity" | "commissionAmount" | "taxAmount" | "brokerGrossAmount">;

export function fundingUpdate(item: Purchase, funding: PointsFunding | null, commissionAmount: number): PostedTransactionMutationUpdateItemDto {
  resolvePurchaseAmounts({ ...item, commissionAmount, pointsFunding: funding ?? undefined });
  const submitted = editableFunding(funding ?? undefined);
  const redemptions = submitted?.redemptions?.map(line => {
    if (line.kind === "INDIVIDUAL") return line;
    if (line.amount == null) throw new RangeError("Missing aggregate amount");
    return { ...line, amount: line.amount };
  });
  return {
    transactionId: item.id,
    patch: {
      pointsFunding: submitted && { ...submitted, redemptions },
      ...(commissionAmount !== item.commissionAmount && { commissionAmount }),
    },
  };
}

export function mutationProof(preview: PostedTransactionMutationConfirmRequestDto) {
  const { previewVersion, fingerprint, confirmationDigest, confirmationSummary, operation } = preview;
  return { previewVersion, fingerprint, confirmationDigest, confirmationSummary, operation };
}
