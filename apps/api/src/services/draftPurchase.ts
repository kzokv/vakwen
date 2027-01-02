import { z } from "zod";
import { calculateBuyFees, resolvePurchaseAmounts, resolvePurchaseGross, roundToDecimal, type FeeProfile } from "@vakwen/domain";
import type { DraftPurchaseInput, McpTransactionDraftPostingPreviewGroupDto, McpTransactionDraftPostingPreviewRowDto } from "@vakwen/shared-types";
import type { AiTransactionDraftRowRecord } from "../persistence/types.js";
import { routeError } from "../lib/routeError.js";
import { checkPointsAccess, draftPurchaseFields, purchaseAmountsSchema } from "../validation/purchase.js";

const payloadKey = "__vakwenPurchase";
const payloadSchema = z.strictObject({ version: z.literal(1), ...draftPurchaseFields });

export function writeDraftPurchase(payload: Record<string, unknown>, input: DraftPurchaseInput) {
  const next = { ...payload };
  delete next[payloadKey];
  if (input.brokerGrossAmount != null || input.pointsFunding != null) {
    next[payloadKey] = { version: 1, brokerGrossAmount: input.brokerGrossAmount, pointsFunding: input.pointsFunding };
  }
  return next;
}

export function draftPurchaseInput(row: Pick<AiTransactionDraftRowRecord, "normalizedPayload">): DraftPurchaseInput {
  const payload = row.normalizedPayload[payloadKey];
  if (payload === undefined) return {};
  const parsed = payloadSchema.safeParse(payload);
  if (!parsed.success) throw routeError(409, "draft_purchase_invalid", "Review the stored payment before posting");
  const { brokerGrossAmount, pointsFunding } = parsed.data;
  return { brokerGrossAmount, pointsFunding };
}

export function confirmedDraftPurchase(input: DraftPurchaseInput, accountId: string) {
  const { brokerGrossAmount, pointsFunding } = input;
  checkPointsAccess({ accountId, pointsFunding });
  const parsed = purchaseAmountsSchema.pointsFunding.safeParse(pointsFunding ?? undefined);
  if (!parsed.success) throw routeError(400, "invalid_draft_payment", "Confirm the source and settlement currency for reward points");
  return { brokerGrossAmount: brokerGrossAmount ?? undefined, pointsFunding: parsed.data };
}

export function reviewDraftPurchase(input: DraftPurchaseInput & {
  quantity: number; unitPrice: number; commissionAmount?: number | null; taxAmount?: number | null;
}, accountId: string, priceCurrency: string, profile: FeeProfile) {
  const purchase = confirmedDraftPurchase(input, accountId);
  const price = { quantity: input.quantity, unitPrice: input.unitPrice, ...purchase };
  const gross = resolvePurchaseGross(price);
  const fees = calculateBuyFees(profile, gross.effectiveGrossAmount, priceCurrency);
  const amounts = resolvePurchaseAmounts({ ...price, priceCurrency, commissionAmount: input.commissionAmount ?? fees.commissionAmount,
    taxAmount: input.taxAmount ?? fees.taxAmount, suggestedCommissionAmount: fees.commissionAmount });
  return { ...purchase, ...amounts, calculatedCommissionAmount: fees.commissionAmount, calculatedTaxAmount: fees.taxAmount };
}

type GroupRow = Pick<McpTransactionDraftPostingPreviewRowDto, "accountId" | "accountName" | "priceCurrency" | "type" |
  "grossValueAmount" | "commissionAmount" | "taxAmount" | "netCashImpactAmount" | "bookedCostAmount" | "pointsRedemptionAmount">;

export function groupDraftPayments(rows: GroupRow[]) {
  const groups = new Map<string, McpTransactionDraftPostingPreviewGroupDto>();
  const add = (a: number, b: number) => roundToDecimal(a + b, 4);
  for (const row of rows) {
    const key = JSON.stringify([row.accountId, row.priceCurrency]);
    const group = groups.get(key) ?? {
      accountId: row.accountId, accountName: row.accountName, currency: row.priceCurrency, rowCount: 0,
      totalGrossBuyAmount: 0, totalGrossSellAmount: 0, totalCommissionAmount: 0, totalTaxAmount: 0,
      totalBookedCostAmount: 0, totalPointsRedemptionAmount: 0, netCashImpactAmount: 0,
    };
    group.rowCount++;
    const grossKey = row.type === "BUY" ? "totalGrossBuyAmount" : "totalGrossSellAmount";
    group[grossKey] = add(group[grossKey], row.grossValueAmount);
    group.totalCommissionAmount = add(group.totalCommissionAmount, row.commissionAmount);
    group.totalTaxAmount = add(group.totalTaxAmount, row.taxAmount);
    group.totalBookedCostAmount = add(group.totalBookedCostAmount ?? 0, row.bookedCostAmount ?? 0);
    group.totalPointsRedemptionAmount = add(group.totalPointsRedemptionAmount ?? 0, row.pointsRedemptionAmount ?? 0);
    group.netCashImpactAmount = add(group.netCashImpactAmount, row.netCashImpactAmount);
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => a.accountName.localeCompare(b.accountName) || a.currency.localeCompare(b.currency));
}
