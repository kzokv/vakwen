import type { LocaleCode, PurchaseMethod } from "@vakwen/shared-types";
import { tradeCopy } from "../../features/portfolio/tradeCopy";

interface Props {
  locale: LocaleCode;
  isBuy: boolean;
  purchaseMethod?: string;
  settlementDate?: string;
  onDate: (date: string) => void;
  onMethod: (method: PurchaseMethod) => void;
}

export function TradeDateAndMethod({ locale, isBuy, purchaseMethod, settlementDate, onDate, onMethod }: Props) {
  const copy = tradeCopy(locale);
  const field = "mt-1 block w-full rounded-md border border-input bg-background px-3 py-2 text-sm";
  return (
    <>
      <label className="min-w-0 text-sm">
        {copy.settlementDate}
        <input type="date" className={field} value={settlementDate ?? ""} data-testid="tx-settlement-date"
          onChange={(event) => onDate(event.target.value)} />
      </label>
      {isBuy && (
        <label className="min-w-0 text-sm">
          {copy.method}
          <select className={field} value={purchaseMethod || "UNKNOWN"} data-testid="tx-purchase-method"
            onChange={(event) => onMethod(event.target.value as PurchaseMethod)}>
            {Object.entries(copy.methods).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      )}
    </>
  );
}
