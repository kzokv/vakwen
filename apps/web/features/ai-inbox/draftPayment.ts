import type { DraftPurchaseInput, LocaleCode, McpTransactionDraftPostingPreviewDto as Preview } from "@vakwen/shared-types";
import type { DraftRowPatch } from "./service";
import { MARKET_CODES, PURCHASE_METHODS, type TransactionDraftRowDto } from "@vakwen/shared-types";
import { draftBlocker, tradeCopy } from "../portfolio/tradeCopy";

export function fundingBlockedFor(enabled: boolean, rows: DraftPurchaseInput[]) {
  return !enabled && rows.some(row => row.pointsFunding);
}

export function requiresPaymentReview(row: DraftPurchaseInput) {
  return row.pointsFunding != null || row.brokerGrossAmount != null || ("funding" in row && row.funding === "CASH_ONLY");
}

export function requiresReview(preview: Preview) {
  return !!preview.dependentCapitalReductions?.length || preview.rows.some(requiresPaymentReview);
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
      (!requiresPaymentReview(row) || (row.bookedCostAmount != null && row.netCashImpactAmount != null &&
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
  if (value && typeof value === "object" && "code" in value) return draftBlocker(locale, value.code);
  if (value === "account_inferred") return copy.inferredAccount;
  if (value === "market_inferred") return copy.inferredMarket;
  if (value === "currency_inferred") return copy.inferredCurrency;
  if (value === "gross_mismatch") return copy.grossWarning;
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

export function reviewWarnings(row: Preview["rows"][number], locale: LocaleCode) {
  return row.warnings.flatMap((warning, index) => {
    const code = row.warningCodes?.[index];
    if (code === "gross_mismatch" || code === "fee_override") return [];
    return [paymentIssue(code, locale) ?? warning];
  });
}

export function draftIssues(row: TransactionDraftRowDto, locale: LocaleCode, fallback: (value: unknown) => string) {
  return [
    ...row.preflightIssues.map(issue => paymentIssue(issue, locale) ?? fallback(issue)),
    ...row.warnings.map((warning, index) => paymentIssue(row.warningCodes?.[index], locale) ?? fallback(warning)),
  ];
}

type DraftEdit = Partial<Record<Exclude<keyof DraftRowPatch, keyof DraftPurchaseInput>, string>> & { payment: DraftPurchaseInput };

export function buildDraftPatch(edit: DraftEdit, row: TransactionDraftRowDto): DraftRowPatch | null {
  if (invalidDraftPayment(edit.payment)) return null;
  const patch: DraftRowPatch = {};
  const isBuy = (edit.type ?? row.type) === "BUY";
  const payment = isBuy ? edit.payment : { brokerGrossAmount: null, pointsFunding: null };
  if ((payment.brokerGrossAmount ?? null) !== (row.brokerGrossAmount ?? null)) {
    patch.brokerGrossAmount = payment.brokerGrossAmount ?? null;
  }
  if (JSON.stringify(payment.pointsFunding ?? null) !== JSON.stringify(row.pointsFunding ?? null)) {
    patch.pointsFunding = payment.pointsFunding ?? null;
  }
  for (const key of ["accountName", "ticker", "priceCurrency", "tradeDate", "settlementDate", "tradeTimestamp", "note", "sourceSnippet"] as const) {
    if (edit[key] === undefined) continue;
    const original = key === "accountName" ? row.accountNameInput ?? row.accountName : row[key];
    const text = edit[key].trim();
    const value = (key === "ticker" || key === "priceCurrency" ? text.toUpperCase() : text) || null;
    if (value !== (original?.trim() || null)) patch[key] = value;
  }
  for (const key of ["quantity", "unitPrice", "commissionAmount", "taxAmount", "bookingSequence"] as const) {
    if (edit[key] === undefined) continue;
    const value = edit[key].trim() ? Number(edit[key]) : null;
    if (value !== null && !Number.isFinite(value)) return null;
    if (value !== (row[key] ?? null)) patch[key] = value;
  }
  if (edit.type !== undefined && edit.type !== (row.type ?? "")) {
    patch.type = edit.type === "BUY" || edit.type === "SELL" ? edit.type : null;
  }
  const market = edit.marketCode;
  if (market !== undefined && market !== (row.marketCode ?? "")) {
    patch.marketCode = MARKET_CODES.find(code => code === market.trim().toUpperCase()) ?? null;
    if (market.trim() && !patch.marketCode) return null;
  }
  if (edit.purchaseMethod !== undefined) {
    const method = isBuy ? edit.purchaseMethod || null : null;
    if (method !== (row.purchaseMethod ?? null)) patch.purchaseMethod = PURCHASE_METHODS.find(code => code === method) ?? null;
  }
  if (edit.isDayTrade !== undefined) {
    const dayTrade = edit.isDayTrade === "" ? null : edit.isDayTrade === "true";
    if (dayTrade !== row.isDayTrade) patch.isDayTrade = dayTrade;
  }
  return patch;
}
