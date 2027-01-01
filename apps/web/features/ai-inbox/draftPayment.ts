import type { DraftPurchaseInput, LocaleCode, McpTransactionDraftPostingPreviewDto as Preview } from "@vakwen/shared-types";
import { tradeCopy } from "../portfolio/tradeCopy";

export function hasPayment(row: DraftPurchaseInput) {
  return row.pointsFunding != null || row.brokerGrossAmount != null || ("funding" in row && row.funding === "CASH_ONLY");
}

export function requiresReview(preview: Preview) {
  return !!preview.dependentCapitalReductions?.length || preview.rows.some(hasPayment);
}

export function matchesDraftPreview(preview: Preview, batch: { id: string; version: number },
  selected: (DraftPurchaseInput & { id: string })[]) {
  if (preview.batchId !== batch.id || preview.batchVersion !== batch.version ||
    (requiresReview(preview) && !preview.capitalReductionDependencyDigest)) return false;
  const ids = new Set(preview.selectedRowIds);
  const rows = new Map(preview.rows.map(row => [row.rowId, row]));
  if (ids.size !== selected.length || rows.size !== selected.length) return false;
  return selected.every(item => {
    const row = rows.get(item.id);
    return ids.has(item.id) && !!row &&
      (item.brokerGrossAmount == null || row.brokerGrossAmount === item.brokerGrossAmount) &&
      (!item.pointsFunding || !!row.pointsFunding) &&
      (!hasPayment(row) || (row.bookedCostAmount != null && row.netCashImpactAmount != null &&
        (!row.pointsFunding || row.pointsRedemptionAmount != null)));
  });
}

export function paymentIssue(value: unknown, locale: LocaleCode) {
  const copy = tradeCopy(locale);
  if (value && typeof value === "object" && "code" in value && value.code === "funding_requires_review") {
    if ("difference" in value && typeof value.difference === "number") {
      return (value.difference > 0 ? copy.shortfall : copy.excess) + " " + Math.abs(value.difference).toLocaleString(locale, { maximumFractionDigits: 4 });
    }
    return copy.evidence + " · " + copy.pointsError;
  }
  if (value === "account inferred from unique account name") return copy.inferredAccount;
  if (value === "marketCode inferred from account") return copy.inferredMarket;
  if (value === "priceCurrency inferred from account") return copy.inferredCurrency;
  if (typeof value === "string" && value.startsWith("Broker gross differs")) return copy.grossWarning;
  return undefined;
}

export function draftPayment({ brokerGrossAmount, pointsFunding }: DraftPurchaseInput) {
  return { brokerGrossAmount, pointsFunding };
}


export function invalidDraftPayment(input: DraftPurchaseInput) {
  const invalidMoney = (value?: number | null, min = 0.0001) => value != null &&
    (!Number.isFinite(value) || value < min || Number(value.toFixed(4)) !== value);
  const invalidCount = (value?: number) => value != null && (!Number.isFinite(value) || value <= 0);
  const points = input.pointsFunding;
  return invalidMoney(input.brokerGrossAmount) || invalidMoney(points?.amount) ||
    invalidMoney(points?.cashAmount, 0) || invalidCount(points?.count) ||
    !!points?.redemptions?.some(line => invalidMoney(line.amount) || (line.kind === "INDIVIDUAL"
      ? invalidCount(line.count) : line.programs.some(detail => invalidCount(detail.count))));
}

export function reviewWarnings(warnings: string[], locale: LocaleCode) {
  return warnings.filter(warning => !/^(Broker gross differs|Manual (commission|tax)|Commission was explicitly|Tax was explicitly)/.test(warning))
    .map(warning => paymentIssue(warning, locale) ?? warning);
}
