import type { CurrencyCode, MarketCode, PurchaseMethod } from "@vakwen/shared-types";

export interface Holding {
  accountId: string;
  ticker: string;
  quantity: number;
  costBasisAmount: number;
  currency: CurrencyCode;
}

// KZO-169: form payload now carries `marketCode` alongside `ticker`. The
// combobox commits both, the chip preselects which markets are visible, and
// `priceCurrency` becomes a derived display value (server validates via
// `account.defaultCurrency === currencyFor(marketCode)`).
export interface TransactionInput {
  accountId: string;
  ticker: string;
  marketCode: MarketCode | null;
  quantity: number;
  unitPrice: number;
  pointsFunding?: import("@vakwen/domain").PointsFunding;
  brokerGrossAmount?: number;
  priceCurrency: CurrencyCode;
  tradeDate: string;
  settlementDate?: string;
  purchaseMethod?: PurchaseMethod;
  note?: string;
  commissionAmount?: number;
  taxAmount?: number;
  type: "BUY" | "SELL";
  isDayTrade: boolean;
}
