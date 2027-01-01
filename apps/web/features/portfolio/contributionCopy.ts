import type { LocaleCode } from "@vakwen/shared-types";

export function contributionCopy(locale: LocaleCode) {
  return locale === "zh-TW" ? {
    title: "點數投入", help: "依交易日統計，包含已賣出的買入交易。各幣別分開加總，點數投入不計入投資損益。未分配是多個計畫合併折抵且未提供明細的金額。",
    from: "起始交易日", to: "結束交易日", ticker: "股票代號", account: "帳戶", all: "全部帳戶",
    program: "點數計畫", apply: "套用篩選", date: "交易日", amount: "投入金額", total: "合計",
    prev: "上一頁", next: "下一頁", empty: "沒有符合條件的點數投入。", error: "無法載入點數投入，請再試一次。",
    loading: "載入中…", invalid: "起始日不得晚於結束日。", detail: "點數折抵明細",
  } : {
    title: "Points contributions", help: "Includes purchases in closed positions by trade date. Totals stay in each settlement currency and do not count as gains. Unallocated covers combined redemptions without a program breakdown.",
    from: "From trade date", to: "Through trade date", ticker: "Ticker", account: "Account", all: "All accounts",
    program: "Reward program", apply: "Apply filters", date: "Trade date", amount: "Contribution", total: "Total",
    prev: "Previous", next: "Next", empty: "No matching points contributions.", error: "Could not load contributions. Try again.",
    loading: "Loading…", invalid: "Start date must be on or before end date.", detail: "Redemption details",
  };
}
