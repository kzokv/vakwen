import { expect, it } from "vitest";
import { buildDraftPatch, invalidDraftPayment, paymentIssue, requiresReview } from "../../../features/ai-inbox/draftPayment";
import { fundingMessage } from "../../../features/portfolio/tradeCopy";
import { buildMockTransactionDraftWidgetData } from "../../../components/chatgpt/mockTransactionDraftWidgetData";

it("draft validation: distinguish incomplete evidence and zero cash from invalid money", () => {
  expect(invalidDraftPayment({ pointsFunding: { cashAmount: 0 } })).toBe(false);
  expect(invalidDraftPayment({ brokerGrossAmount: 0 })).toBe(true);
  expect(invalidDraftPayment({ pointsFunding: { amount: 1.12345 } })).toBe(true);
  expect(invalidDraftPayment({ pointsFunding: { redemptions: [{ id: "a", kind: "INDIVIDUAL", count: -1 }] } })).toBe(true);
});
it("draft warnings: show the signed difference and inferred market in Traditional Chinese", () => {
  expect(paymentIssue({ code: "funding_requires_review", difference: -10.12 }, "zh-TW")).toContain("超出 10.12");
  expect(paymentIssue("market_inferred", "zh-TW")).toContain("市場");
});
it("draft clearing: explicit cash payment after removing points → require review", () => {
  const preview = buildMockTransactionDraftWidgetData().postingPreview!;
  expect(requiresReview({ ...preview, rows: [{ ...preview.rows[0]!, funding: "CASH_ONLY", bookedCostAmount: 101 }] })).toBe(true);
});

it("draft edits: reselect renamed account and preserve fee amounts → send the new selector only", () => {
  const row = { ...buildMockTransactionDraftWidgetData().rows[0]!, accountNameInput: "Old", accountName: "New",
    commissionAmount: 1, taxAmount: 0 };
  expect(buildDraftPatch({ accountName: "New", commissionAmount: "1.00", taxAmount: "0", payment: {} }, row))
    .toEqual({ accountName: "New" });
  expect(buildDraftPatch({ quantity: "abc", payment: {} }, row)).toBeNull();
  expect(buildDraftPatch({ marketCode: "JP", payment: {} }, row)).toEqual({ marketCode: "JP" });
});
it("draft blockers: show localized account, price and currency guidance", () => {
  for (const code of ["account_mismatch", "ambiguous_account", "trade_market_mismatch", "invalid_unit_price", "currency_mismatch"]) {
    expect(paymentIssue({ code }, "zh-TW")).toMatch(/[一-龥]/);
  }
});

it("funding correction: stale review, pause and inventory conflicts → localize actionable recovery", () => {
  for (const code of ["points_paused", "points_disabled", "posted_transaction_mutation_preview_stale",
    "posted_transaction_mutation_inventory_conflict", "dividend_reentry"]) {
    expect(fundingMessage("zh-TW", code, "Backend message")).toMatch(/[一-龥]/);
    expect(fundingMessage("en", code, "Backend message")).toBe("Backend message");
  }
});
