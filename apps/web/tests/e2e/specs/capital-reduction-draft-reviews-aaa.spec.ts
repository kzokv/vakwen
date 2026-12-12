import { test } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

test("AI Inbox selected row: real financial review → explicit post changes A/B and leaves the other row ready", async ({ review, scene }) => {
  const batch = await review.arrange.createDraft(scene);
  await review.actions.openInbox(batch); await review.actions.chooseDraftRows(); await review.actions.observe();
  await review.actions.postDraft();
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-A`, "whole", 540, 625.71);
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-B`, "whole", 340, 397.14);
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-B`, "fraction", 170, 198.57);
  await review.assert.draftState(batch, "ready"); await review.assert.financial(scene, { tradeCount: 1, bWhole: 340 });
  await review.assert.draftAttempts(batch, 0);
  await review.actions.postDraft();
  await review.assert.draftState(batch, "confirmed");
  await review.assert.financial(scene, { tradeCount: 2, aWhole: 625.71, aFraction: 104.29, bWhole: 397.14, bFraction: 198.57 });
  await review.assert.draftProof(batch); await review.assert.draftAttempts(batch, 1);
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});

test("AI Inbox stale review: actual B receipt → rejected digest refreshes comparison without automatic posting", async ({ review, scene }) => {
  const batch = await review.arrange.createDraft(scene);
  await review.actions.openInbox(batch); await review.actions.chooseDraftRows(); await review.actions.observe();
  await review.actions.postDraft();
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-B`, "cash", 0, 0);
  await review.arrange.receiveTen(scene); await review.assert.checkpoint(scene);
  await review.actions.postDraft();
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-B`, "cash", 10, 10);
  await review.assert.draftAttempts(batch, 1, true); await review.assert.unchangedFinancial(scene); await review.assert.draftState(batch, "ready");
  await review.assert.financial(scene, { tradeCount: 1, bWhole: 340, bCash: 10, bReceivable: 20 });
  await review.actions.postDraft();
  await review.assert.draftState(batch, "confirmed");
  await review.assert.financial(scene, { tradeCount: 2, bWhole: 397.14, bFraction: 198.57, bCash: 10, bReceivable: 20 });
  await review.assert.draftProof(batch); await review.assert.draftAttempts(batch, 2, true);
});
