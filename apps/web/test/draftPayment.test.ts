import { expect, it } from "vitest";
import { invalidDraftPayment, paymentIssue, requiresReview } from "../features/ai-inbox/draftPayment";
import { buildMockTransactionDraftWidgetData } from "../components/chatgpt/mockTransactionDraftWidgetData";

it("draft validation: distinguish incomplete evidence and zero cash from invalid money", () => {
  expect(invalidDraftPayment({ pointsFunding: { cashAmount: 0 } })).toBe(false);
  expect(invalidDraftPayment({ brokerGrossAmount: 0 })).toBe(true);
  expect(invalidDraftPayment({ pointsFunding: { amount: 1.12345 } })).toBe(true);
  expect(invalidDraftPayment({ pointsFunding: { redemptions: [{ id: "a", kind: "INDIVIDUAL", count: -1 }] } })).toBe(true);
});
it("draft warnings: show the signed difference and inferred market in Traditional Chinese", () => {
  expect(paymentIssue({ code: "funding_requires_review", difference: -10.12 }, "zh-TW")).toContain("超出 10.12");
  expect(paymentIssue("marketCode inferred from account", "zh-TW")).toContain("市場");
});
it("draft clearing: explicit cash payment after removing points → require review", () => {
  const preview = buildMockTransactionDraftWidgetData().postingPreview!;
  expect(requiresReview({ ...preview, rows: [{ ...preview.rows[0]!, funding: "CASH_ONLY", bookedCostAmount: 101 }] })).toBe(true);
});
