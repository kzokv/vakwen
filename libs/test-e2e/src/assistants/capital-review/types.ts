import type { AccountCapitalReductionDto } from "@vakwen/shared-types";
export type ReviewLocale = "en" | "zh-TW";
export interface CashComponent { id: string; entryType: string; entryDate: string; amount: number; currency: string; relatedCapitalReductionId?: string; sourceReference?: string; source?: string }
export interface ReviewScene { ticker: string; A: AccountCapitalReductionDto; B: AccountCapitalReductionDto; originalTradeId: string; capitalCash: CashComponent[]; settled: boolean }
export interface ReviewBatch { batch: { id: string; version: number }; rows: Array<{ id: string; version: number; rowNumber: number; state: string }> }
export interface FinancialRead {
  aWhole: number; aFraction: number; aGross: number; bWhole: number; bFraction: number; bGross: number;
  bReceivable: number; bCash: number; bFee: number; bResult: number; quantity: number; stockCost: number;
  tradeCount: number; acquisitionCost: number; commission: number; capitalCash: CashComponent[];
}
export interface ToolResult { structuredContent?: unknown; _meta?: Record<string, unknown>; content?: unknown; isError?: boolean }
export interface ObservedCall { path: string; status: number; body: Record<string, unknown>; response?: Record<string, unknown> }
export const reviewLabels = {
  en: { whole: "Delivered-share cost", fraction: "Fraction allocated cost", residual: "Remaining acquisition cost", result: "Fraction result before fees", cash: "Actual bank cash", fee: "Confirmed expenses", receivable: "Outstanding repayment receivable", quantity: "Expected whole shares" },
  "zh-TW": { whole: "整股分配成本", fraction: "畸零股分配成本", residual: "剩餘取得成本", result: "畸零股損益（扣費前）", cash: "實際銀行現金", fee: "已確認費用", receivable: "未收退還股款", quantity: "預期交付整股數" },
} as const;
export function reviewMoney(value: number, locale: ReviewLocale): string {
  return new Intl.NumberFormat(locale === "en" ? "en-US" : "zh-TW", { style: "currency", currency: "TWD", minimumFractionDigits: Number.isInteger(value) ? 0 : 2, maximumFractionDigits: Number.isInteger(value) ? 0 : 2 }).format(value);
}
