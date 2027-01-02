import type { LocaleCode } from "@vakwen/shared-types";

export function tradeCopy(locale: LocaleCode) {
  return locale === "zh-TW" ? {
    inferredAccount: "依名稱判定帳戶", inferredMarket: "依帳戶判定市場", inferredCurrency: "依帳戶判定幣別",
    reviewPayments: "核對付款明細", charges: "手續費／稅額", feeOrigin: { CALCULATED: "自動計算", MANUAL: "手動輸入", SOURCE_PROVIDED: "來源提供" },
    calculated: "計算成交金額", positionChange: "持股數量變動", costChange: "成本變動", incomplete: "歷史重建未完成。",
    amend: "更正付款方式", reason: "更正原因", preview: "預覽更正", approve: "確認更正付款方式", edit: "返回編輯",
    before: "更正前", after: "更正後", gross: "成交金額", evidence: "憑據", statement: "券商對帳單", instruction: "使用者指示",
    change: "現金變動", gain: "已實現損益變動", dividends: "重新開啟／刪除的股利", replay: "重建起日", done: "更正已入帳", progress: "查看重建進度",
    redemption: "點數折抵", addRedemption: "新增折抵", remove: "移除", addProgram: "新增計畫",
    aggregate: "僅知道多個計畫的合計折抵金額", combined: "已確認的合計折抵金額",
    modeNotice: "切換模式會保留計畫與點數，並清除折抵金額。可補充已知的計畫與點數。",
    unknown: "未知計畫", unallocated: "未分配", requiredProgram: "點數計畫", shortfall: "不足", excess: "超出",
    fundingDenied: "此投資組合目前無法新增點數折抵。請重新整理權限或聯絡管理員。",
    pointsHelp: "只有現金會影響錢包餘額。取得成本包含點數折抵金額，並於交易日將折抵金額列為非現金投入，不計入投資損益。",
    usePoints: "確認使用外部獲得的點數支付部分或全部成本",
    brokerCash: "現金金額來自券商對帳單", brokerRedemption: "折抵金額來自券商對帳單",
    cashInput: "現金支付（全額折抵請填 0，留空自動計算）",
    impact: "現金影響", funding: "付款方式", allFunding: "所有付款方式",
    sources: { BROKER: "券商", MANUAL: "手動輸入", DERIVED: "自動計算" },
    fundingOptions: { CASH_ONLY: "全額現金", POINTS_ONLY: "全額點數", SPLIT: "現金與點數", WITH_CASH: "含現金支付", WITH_POINTS: "含點數折抵" },
    program: "點數計畫（選填）", count: "使用點數（選填）", amount: "折抵金額（留空依成本計算）",
    cash: "現金交割", contribution: "點數投入", rate: "每點價值", pointsError: "請輸入現金或折抵金額。現金加上正數點數折抵須等於取得成本，幣別須相同，金額最多四位小數，點數須為正數。",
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
    inferredAccount: "Account inferred from name", inferredMarket: "Market inferred from account", inferredCurrency: "Currency inferred from account",
    reviewPayments: "Review payments", charges: "Commission / tax", feeOrigin: { CALCULATED: "Calculated", MANUAL: "Manual", SOURCE_PROVIDED: "Source provided" },
    calculated: "Calculated gross", positionChange: "Quantity change", costChange: "Cost basis change", incomplete: "History rebuild incomplete.",
    amend: "Amend payment", reason: "Reason for correction", preview: "Preview correction", approve: "Confirm payment correction", edit: "Return to editing",
    before: "Before", after: "After", gross: "Gross", evidence: "Evidence", statement: "Broker statement", instruction: "User instruction",
    change: "Cash change", gain: "Realized P&L change", dividends: "Dividends reopened / deleted", replay: "Rebuild from", done: "Correction posted", progress: "View rebuild status",
    redemption: "Redemption", addRedemption: "Add redemption", remove: "Remove", addProgram: "Add program",
    aggregate: "I only know the combined value across programs", combined: "Confirmed combined value",
    modeNotice: "Switching clears redemption values and keeps program details. Include any known program details.",
    unknown: "Unknown program", unallocated: "Unallocated", requiredProgram: "Program", shortfall: "Shortfall", excess: "Excess",
    fundingDenied: "Reward funding is unavailable for this portfolio. Refresh access or contact an administrator.",
    pointsHelp: "Only cash changes your wallet balance. Booked cost includes the redeemed value. We record that value as a non-cash contribution on the trade date and exclude it from investment gains.",
    usePoints: "I used externally earned reward points for part or all of this purchase",
    brokerCash: "Cash amount from broker statement", brokerRedemption: "Redemption from broker statement",
    cashInput: "Cash paid (enter 0 for points only or leave blank to calculate)",
    impact: "Cash impact", funding: "Payment method", allFunding: "All payments",
    sources: { BROKER: "Broker", MANUAL: "Manual", DERIVED: "Derived" },
    fundingOptions: { CASH_ONLY: "Cash only", POINTS_ONLY: "Points only", SPLIT: "Cash and points", WITH_CASH: "Includes cash", WITH_POINTS: "Includes points" },
    program: "Reward program (optional)", count: "Points used (optional)", amount: "Redemption value (leave blank to derive from cost)",
    cash: "Cash settlement", contribution: "Points contribution", rate: "Value per point", pointsError: "Enter cash or redemption. Cash plus a positive redemption must equal booked cost in settlement currency. Use up to four decimal places and a positive count if supplied.",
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

export function fundingAccessError(locale: LocaleCode, error: unknown, fallback: string) {
  const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
  switch (code) {
    case "policy_conflict":
    case "points_unavailable":
    case "points_disabled":
    case "points_paused":
      return fundingMessage(locale, code, tradeCopy(locale).fundingDenied);
    default: return fallback;
  }
}

export function fundingMessage(locale: LocaleCode, code: unknown, fallback: string) {
  if (locale !== "zh-TW") return fallback;
  switch (code) {
    case "invalid_purchase":
    case "invalid_points_settlement": return tradeCopy(locale).pointsError;
    case "policy_conflict":
    case "points_unavailable":
    case "points_disabled": return tradeCopy(locale).fundingDenied;
    case "points_paused": return "目前暫停新增點數折抵。";
    case "posted_transaction_mutation_no_changes": return "請先修改付款資料再預覽。";
    case "posted_transaction_mutation_inventory_conflict": return "更正後持股不足，請核對交易時間、數量及後續賣出紀錄。";
    case "posted_transaction_mutation_preview_stale":
    case "posted_transaction_mutation_preview_expired":
    case "posted_transaction_mutation_confirmation_conflict": return "預覽已失效，請返回編輯並重新預覽。";
    case "dividend_reentry": return "請核對受影響的股利，刪除交易後需重新登錄已入帳的股利。";
    default: return "無法完成付款更正，請核對交易及付款資料後再試。";
  }
}

export function draftBlocker(locale: LocaleCode, code: unknown) {
  if (locale === "zh-TW") {
    switch (code) {
      case "account_mismatch": return "帳戶名稱與選取的帳戶不符，請重新選擇。";
      case "ambiguous_account": return "有多個同名帳戶，請指定唯一的帳戶。";
      case "missing_account":
      case "inactive_or_missing_account": return "請選擇可用的帳戶。";
      case "trade_market_mismatch": return "請選擇與交易市場相符的帳戶。";
      case "invalid_unit_price": return "單價必須大於零，且最多兩位小數。";
      case "currency_mismatch": return "交易幣別須與帳戶及手續費幣別一致。";
      case "negative_inventory": return "此筆賣出的持股數量不足。";
      case "ambiguous_same_day_order":
      case "same_day_collision": return "請填寫交易時間或入帳順序，以區分同日交易。";
    }
  }
  return undefined;
}
