import type { LocaleCode } from "@vakwen/shared-types";

export function tradeCopy(locale: LocaleCode) {
  return locale === "zh-TW" ? {
    pointsOnly: "確認使用外部獲得的點數支付全部成本，現金交割為零",
    program: "點數計畫（選填）", count: "使用點數（選填）", amount: "折抵金額（留空依成本計算）",
    cash: "現金交割", contribution: "點數投入", rate: "每點價值", pointsError: "點數折抵須符合全部取得成本與交割幣別，點數須為正數。",
    note: "交易備註",
    settlementDate: "交割日",
    method: "買入方式",
    methods: { ONE_TIME: "單筆", RECURRING: "定期定額", UNKNOWN: "未知" },
    allMethods: "所有方式",
    cost: "取得成本",
    invalidAmounts: "請確認成交金額為正數、費用非負，且金額最多四位小數。",
    brokerGross: "券商成交金額",
    grossWarning: "券商成交金額與數量乘以單價不同，將採用券商金額。",
    commissionWarning: "手續費與預估值不同，將採用輸入的金額。",
  } : {
    pointsOnly: "I used externally earned reward points for the entire cost and paid zero cash",
    program: "Reward program (optional)", count: "Points used (optional)", amount: "Redemption value (leave blank to derive from cost)",
    cash: "Cash settlement", contribution: "Points contribution", rate: "Value per point", pointsError: "Points must cover the full cost in settlement currency. Enter a positive count or leave it blank.",
    note: "Transaction note",
    settlementDate: "Settlement date",
    method: "Purchase method",
    methods: { ONE_TIME: "One-time", RECURRING: "Recurring", UNKNOWN: "Unknown" },
    allMethods: "All methods",
    cost: "Booked cost",
    invalidAmounts: "Check that broker gross is positive, charges are nonnegative and amounts have at most four decimal places.",
    brokerGross: "Broker gross",
    grossWarning: "Broker gross differs from quantity × price. The broker amount will be used.",
    commissionWarning: "Commission differs from the estimate. Your amount will be used.",
  };
}
