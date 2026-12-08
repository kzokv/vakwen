import { test } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

test("production MCP widget: actual selected-row review → stale proof rejected → another explicit post commits financial changes", async ({ review, scene, reviewLocale }) => {
  const batch = await review.arrange.createDraft(scene);
  const component = await review.arrange.callMcp("get_transaction_draft_batch_component", { batchId: batch.batch.id });
  await review.actions.installWidgetHost(component, (name, args) => review.arrange.callMcp(name, args), reviewLocale);
  await review.actions.chooseDraftRows(); await review.actions.widgetPostTab(); await review.actions.postDraft(true);
  await review.assert.comparison("chatgpt-transaction-draft-widget", `${scene.ticker}-B`, "whole", 340, 397.14);
  await review.assert.comparison("chatgpt-transaction-draft-widget", `${scene.ticker}-B`, "fraction", 170, 198.57);
  await review.assert.draftState(batch, "ready"); await review.assert.financial(scene, { tradeCount: 1 });
  await review.arrange.receiveTen(scene); await review.assert.checkpoint(scene); await review.actions.postDraft(true);
  await review.assert.comparison("chatgpt-transaction-draft-widget", `${scene.ticker}-B`, "cash", 10, 10);
  await review.assert.widgetProof(review.arrange.toolCalls, batch, 1, true); await review.assert.unchangedFinancial(scene);
  await review.assert.financial(scene, { tradeCount: 1, bWhole: 340, bCash: 10, bReceivable: 20 });
  await review.actions.postDraft(true); await review.assert.draftState(batch, "confirmed");
  await review.assert.financial(scene, { tradeCount: 2, aWhole: 625.71, aFraction: 104.29, bWhole: 397.14, bFraction: 198.57, bCash: 10, bReceivable: 20 });
  await review.assert.widgetProof(review.arrange.toolCalls, batch, 2, true);
});
