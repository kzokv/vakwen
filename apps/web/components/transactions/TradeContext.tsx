import type { LocaleCode, PostedTransactionMutationTransactionFactsDto, PurchaseMethod, TransactionHistoryItemDto } from "@vakwen/shared-types";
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

function formatCount(value: number, locale: LocaleCode) {
  return value.toLocaleString(locale, { maximumSignificantDigits: 17 });
}

function RedemptionDetails({ count, rate, currency, locale }: {
  count?: number; rate?: number | null; currency: string; locale: LocaleCode;
}) {
  const copy = tradeCopy(locale);
  return <>
    {count != null && <div>{copy.count} · {formatCount(count, locale)}</div>}
    {rate != null && <div>{copy.rate} · {rate.toLocaleString(locale, { maximumFractionDigits: 6 })} {currency}</div>}
  </>;
}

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
        <div>{line.kind === "AGGREGATE" ? (line.programs.some(entry => entry.program) ? copy.unallocated : copy.unknown) : line.program || copy.unknown} · {money(line.amount)} · {copy.sources[line.source]}</div>
        {line.kind === "AGGREGATE" ? line.programs.map((detail, index) => (
          <div key={index}>{detail.program || copy.unknown}{detail.count != null && ` · ${formatCount(detail.count, locale)}`}</div>
        )) : <RedemptionDetails count={line.count} rate={line.rate} currency={item.priceCurrency} locale={locale} />}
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
        {!item.redemptions && <RedemptionDetails count={item.pointsCount} rate={item.redemptionRate} currency={item.priceCurrency} locale={locale} />}
      </>}
      {item.brokerGrossAmount != null && <div>{copy.brokerGross} · {formatCurrencyAmount(item.brokerGrossAmount, item.priceCurrency, locale, 4)}</div>}
      {item.type === "BUY" && item.bookedCostAmount != null && <div>{copy.cost} · {formatCurrencyAmount(item.bookedCostAmount, item.priceCurrency, locale, 4)}</div>}
    </div>
  );
}

export function ReviewedPayment({ facts, locale }: { facts: PostedTransactionMutationTransactionFactsDto; locale: LocaleCode }) {
  const copy = tradeCopy(locale);
  if (facts.side !== "BUY") return null;
  const money = (amount: number) => formatCurrencyAmount(amount, facts.priceCurrency, locale, 4);
  return <div className="space-y-1 text-sm">
    <p>{copy.gross} · {money(facts.grossTradeValueAmount)}{facts.brokerGrossAmount != null && ` · ${copy.sources.BROKER}`}</p>
    {facts.brokerGrossAmount != null && facts.calculatedGrossAmount != null && <>
      <p>{copy.calculated} · {money(facts.calculatedGrossAmount)}</p>
      {facts.calculatedGrossAmount !== facts.brokerGrossAmount && <p>{copy.grossWarning}</p>}
    </>}
    {facts.bookedCostAmount != null && <p>{copy.cost} · {money(facts.bookedCostAmount)}</p>}
    {facts.settlementDate && <p>{copy.settlementDate} · {facts.settlementDate}</p>}
    {facts.pointsFunding && <p>{copy.evidence} · {facts.pointsFunding.evidence === "BROKER_STATEMENT" ? copy.statement : copy.instruction}</p>}
    <PurchasePayment item={facts} locale={locale} />
  </div>;
}
