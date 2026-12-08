import { emptyTest as test } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

test("post-event first buyer: another owner's public terms → ordinary buy values 602.50 without private capital obligations", async ({ review, reviewTicker, portfolio }) => {
  const sentinel = await review.arrange.publishOtherOwner(reviewTicker);
  await review.actions.prepareTrade(reviewTicker, 10, 60, "2026-03-20"); await review.actions.observe();
  await review.actions.submitOrdinaryAndWait();
  await review.actions.navigate("/portfolio"); await portfolio.actions.setDisplayModeExpanded();
  await review.assert.ordinaryBuyer(reviewTicker, sentinel);
  await review.assert.tradeAttempts(1);
  await portfolio.actions.openHoldingActivity(reviewTicker); await portfolio.actions.capitalReductionClick("open");
  await portfolio.assert.capitalReductionVisible("timeline"); await portfolio.assert.capitalReductionCount("action", 0);
});
