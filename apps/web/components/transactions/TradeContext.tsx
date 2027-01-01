import type { LocaleCode, PurchaseMethod, TransactionHistoryItemDto } from "@vakwen/shared-types";
import { tradeCopy } from "../../features/portfolio/tradeCopy";
import { formatCurrencyAmount } from "../../lib/utils";

interface TradeDetails {
  type: "BUY" | "SELL" | null;
  purchaseMethod?: PurchaseMethod | null;
  settlementDate?: string | null;
  note?: string | null;
}

export function TradeContext({ item, locale }: { item: TradeDetails; locale: LocaleCode }) {
  const copy = tradeCopy(locale);
  return (
    <div className="max-w-xs whitespace-normal break-words text-xs leading-5 text-muted-foreground">
      {item.type === "BUY" && <div>{copy.method} · {copy.methods[item.purchaseMethod ?? "UNKNOWN"]}</div>}
      {item.settlementDate && <div>{copy.settlementDate} · <time>{item.settlementDate}</time></div>}
      {item.note && <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{copy.note} · {item.note}</div>}
    </div>
  );
}

type PaymentDetails = Pick<TransactionHistoryItemDto,
  "redemptions" | "funding" | "cashImpactAmount" | "settlementAmount" | "pointsRedemptionAmount" | "cashSource" | "redemptionSource" | "priceCurrency">;

export function PurchasePayment({ item, locale }: { item: PaymentDetails; locale: LocaleCode }) {
  const copy = tradeCopy(locale);
  const money = (amount: number) => formatCurrencyAmount(amount, item.priceCurrency, locale, 4);
  return <>
    {item.funding && <div>{copy.funding} · {copy.fundingOptions[item.funding]}</div>}
    {item.settlementAmount != null && <div>{copy.cash} · {money(item.settlementAmount)}{item.cashSource && ` · ${copy.sources[item.cashSource]}`}</div>}
    {item.cashImpactAmount != null && <div>{copy.impact} · {money(item.cashImpactAmount)}</div>}
    {item.pointsRedemptionAmount != null && <div>{copy.contribution} · {money(item.pointsRedemptionAmount)}{item.redemptionSource && ` · ${copy.sources[item.redemptionSource]}`}</div>}
    {item.redemptions?.map(line => (
      <div key={line.id} className="max-w-xs whitespace-normal break-words">
        <div>{line.kind === "AGGREGATE" ? copy.unallocated : line.program || copy.unknown} · {money(line.amount)} · {copy.sources[line.source]}</div>
        {line.kind === "AGGREGATE" ? line.programs.map(detail => (
          <div key={detail.program}>{detail.program}{detail.count != null && ` · ${detail.count.toLocaleString(locale)}`}</div>
        )) : line.count != null && <>
          <div>{copy.count} · {line.count.toLocaleString(locale)}</div>
          {line.rate != null && <div>{copy.rate} · {line.rate.toLocaleString(locale, { maximumFractionDigits: 6 })} {item.priceCurrency}</div>}
        </>}
      </div>
    ))}
  </>;
}

export function HistoryTradeContext({ item, locale }: { item: TransactionHistoryItemDto; locale: LocaleCode }) {
  const copy = tradeCopy(locale);
  return (
    <div className="min-w-36 text-xs leading-5">
      <TradeContext item={item} locale={locale} />
      {item.funding === "CASH_ONLY" && item.cashImpactAmount != null &&
        <div>{copy.fundingOptions.CASH_ONLY} · {copy.impact} · {formatCurrencyAmount(item.cashImpactAmount, item.priceCurrency, locale, 4)}</div>}
      {item.pointsRedemptionAmount != null && item.pointsRedemptionAmount > 0 && <>
        <PurchasePayment item={item} locale={locale} />
        {!item.redemptions && item.pointsProgram && <div className="max-w-xs break-words whitespace-normal">{item.pointsProgram}</div>}
        {!item.redemptions && item.pointsCount != null && <div>{copy.count} · {item.pointsCount.toLocaleString(locale)}</div>}
        {!item.redemptions && item.redemptionRate != null && <div>{copy.rate} · {item.redemptionRate.toLocaleString(locale, { maximumFractionDigits: 6 })} {item.priceCurrency}</div>}
      </>}
      {item.brokerGrossAmount != null && <div>{copy.brokerGross} · {formatCurrencyAmount(item.brokerGrossAmount, item.priceCurrency, locale, 4)}</div>}
      {item.type === "BUY" && item.bookedCostAmount != null && <div>{copy.cost} · {formatCurrencyAmount(item.bookedCostAmount, item.priceCurrency, locale, 4)}</div>}
    </div>
  );
}
