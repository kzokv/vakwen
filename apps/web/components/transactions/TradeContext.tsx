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

export function HistoryTradeContext({ item, locale }: { item: TransactionHistoryItemDto; locale: LocaleCode }) {
  const copy = tradeCopy(locale);
  return (
    <div className="min-w-36 text-xs leading-5">
      <TradeContext item={item} locale={locale} />
      {item.brokerGrossAmount != null && <div>{copy.brokerGross} · {formatCurrencyAmount(item.brokerGrossAmount, item.priceCurrency, locale, 4)}</div>}
      {item.type === "BUY" && item.bookedCostAmount != null && <div>{copy.cost} · {formatCurrencyAmount(item.bookedCostAmount, item.priceCurrency, locale, 4)}</div>}
    </div>
  );
}
