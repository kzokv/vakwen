import type { DraftPurchaseInput, LocaleCode, McpTransactionDraftPostingPreviewDto as Preview } from "@vakwen/shared-types";
import { tradeCopy } from "../../features/portfolio/tradeCopy";
import { formatCurrencyAmount } from "../../lib/utils";
import { RedemptionFields } from "../portfolio/RedemptionFields";
import { fieldClassName } from "../ui/fieldStyles";
import { PurchasePayment, TradeContext } from "./TradeContext";

import { requiresPaymentReview, reviewWarnings } from "../../features/ai-inbox/draftPayment";

export function DraftPurchaseFields({ value, currency, locale, onChange, pointsEnabled }: {
  pointsEnabled: boolean;
  value: DraftPurchaseInput; currency: string; locale: LocaleCode; onChange: (next: DraftPurchaseInput) => void;
}) {
  const copy = tradeCopy(locale);
  const points = value.pointsFunding;
  const evidence = points?.evidence;
  const change = (pointsFunding: DraftPurchaseInput["pointsFunding"]) => onChange({ ...value, pointsFunding });
  return <fieldset className="col-span-full space-y-3 rounded-lg border p-3 text-sm">
    <legend>{copy.funding}</legend>
    <label className="block">{copy.brokerGross} ({currency})
      <input type="number" min="0.0001" step="0.0001" className={fieldClassName} value={value.brokerGrossAmount ?? ""}
        onChange={event => onChange({ ...value, brokerGrossAmount: event.target.value === "" ? null : Number(event.target.value) })} />
    </label>
    {(points || pointsEnabled) && <label className="flex items-center gap-2">
      <input type="checkbox" checked={!!points} onChange={event => change(event.target.checked ? { currency } : null)} />
      {copy.usePoints}
    </label>}
    {points && !pointsEnabled && <p role="alert">{copy.fundingDenied}</p>}
    {points && pointsEnabled && <>
      <label>{copy.evidence}
        <select className={fieldClassName} aria-label={copy.evidence} value={evidence ?? ""} onChange={event => {
          const source = event.target.value;
          change({ ...points, currency: points.currency || currency,
            evidence: source === "BROKER_STATEMENT" || source === "USER_INSTRUCTION" ? source : undefined });
        }}>
          <option value="">—</option>
          <option value="BROKER_STATEMENT">{copy.statement}</option>
          <option value="USER_INSTRUCTION">{copy.instruction}</option>
        </select>
      </label>
      {evidence && <RedemptionFields points={{ ...points, evidence, currency: points.currency || currency }}
        locale={locale} onChange={change} />}
    </>}
  </fieldset>;
}

export function DraftPaymentReview({ preview, locale }: { preview: Preview | null; locale: LocaleCode }) {
  if (!preview?.rows.some(requiresPaymentReview)) return null;
  const copy = tradeCopy(locale);
  const money = (amount: number, currency: string) => formatCurrencyAmount(amount, currency, locale, 4);
  return <section className="space-y-3 rounded-lg border p-4 text-sm" aria-label={copy.reviewPayments} aria-live="polite">
    <h3 className="font-semibold">{copy.reviewPayments}</h3>
    {preview.rows.map(row => {
      const amount = (value: number) => money(value, row.priceCurrency);
      return <article key={row.rowId} className="break-words border-b pb-2">
        <h4 className="font-medium">#{row.rowNumber} · {row.accountName} · {row.ticker} · {row.tradeDate}</h4>
        <TradeContext item={row} locale={locale} />
        <div>{row.quantity} × {amount(row.unitPrice)} · {copy.calculated} · {amount(row.calculatedGrossAmount ?? row.grossValueAmount)}</div>
        {row.brokerGrossAmount != null && <div>{copy.brokerGross} · {amount(row.brokerGrossAmount)}</div>}
        <div>{copy.charges} · {amount(row.commissionAmount)} / {amount(row.taxAmount)} · {copy.feeOrigin[row.feesSource]}</div>
        {row.bookedCostAmount != null && <div>{copy.cost} · {amount(row.bookedCostAmount)}</div>}
        {row.pointsFunding?.evidence && <div>{copy.evidence} · {row.pointsFunding.evidence === "BROKER_STATEMENT" ? copy.statement : copy.instruction}</div>}
        {row.sourceSnippet && <blockquote className="whitespace-pre-wrap">{row.sourceSnippet}</blockquote>}
        <PurchasePayment item={{ ...row, cashImpactAmount: row.netCashImpactAmount }} locale={locale} />
        {row.grossMismatch && <p role="status">{copy.grossWarning}</p>}
        {row.commissionAmount !== row.calculatedCommissionAmount && <p role="status">{copy.commissionWarning}</p>}
        {row.taxAmount !== row.calculatedTaxAmount && <p role="status">{copy.charges} · {copy.feeOrigin.CALCULATED} · {amount(row.calculatedCommissionAmount)} / {amount(row.calculatedTaxAmount)}</p>}
        {reviewWarnings(row, locale).map(warning => <p key={warning}>{warning}</p>)}
      </article>;
    })}
    {preview.groups.map(group => <div key={group.accountId + group.currency} className="font-medium">
      {group.accountName} · {group.currency} · {copy.cost} {money(group.totalBookedCostAmount ?? 0, group.currency)}
      {" · "}{copy.contribution} {money(group.totalPointsRedemptionAmount ?? 0, group.currency)}
      {" · "}{copy.impact} {money(group.netCashImpactAmount, group.currency)}
    </div>)}
  </section>;
}
