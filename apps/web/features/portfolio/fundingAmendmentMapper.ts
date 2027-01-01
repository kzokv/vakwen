import { resolvePurchaseAmounts, type PointsFunding } from "@vakwen/domain";
import type { PostedTransactionMutationConfirmRequestDto, PostedTransactionMutationUpdateItemDto, TransactionHistoryItemDto } from "@vakwen/shared-types";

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
