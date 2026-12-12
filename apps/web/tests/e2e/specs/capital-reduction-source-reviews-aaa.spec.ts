import { test, reviewScreenshot } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

test("stock receipt: review create one zero-cost share → review update to cash one restores original A/B basis", async ({ review, scene }, info) => {
  const eventId = await review.arrange.seedStockDividend(scene.ticker);
  await review.actions.observe();
  await review.actions.openDividend(eventId);
  await review.actions.fillDividendReceipt(1, 0);
  await review.actions.clearDividendDeductions();
  await review.actions.click("dividend-save");
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-A`, "whole", 540, 454.29);
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-A`, "fraction", 0, 75.71);
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-B`, "whole", 340, 282.86);
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-B`, "fraction", 170, 141.43);
  await review.assert.sourceAttempts("/portfolio/dividends/postings", 0);
  await review.assert.financial(scene, { tradeCount: 1, acquisitionCost: 600, aWhole: 540, bWhole: 340 });
  await review.actions.capture(reviewScreenshot(info.project.name, "iteration2-stock-create"), "dividend-posting-form");
  await review.actions.click("dividend-save");
  await review.assert.hidden("dividend-posting-form");
  await review.assert.sourceProof("/portfolio/dividends/postings", 1);
  await review.assert.stockReceipt(1, 0, 1);
  await review.assert.financial(scene, { aWhole: 454.29, aFraction: 75.71, aGross: 70, bWhole: 282.86, bFraction: 141.43, bGross: 30, stockCost: 282.86, quantity: 1, acquisitionCost: 600, commission: 0, tradeCount: 1 });
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);

  await review.actions.openDividend(eventId, true);
  await review.actions.fillDividendReceipt(0, 1);
  await review.actions.click("dividend-save");
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-A`, "whole", 454.29, 540);
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-A`, "fraction", 75.71, 0);
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-B`, "whole", 282.86, 340);
  await review.assert.comparison("dividend-posting-form", `${scene.ticker}-B`, "fraction", 141.43, 170);
  await review.assert.sourceAttempts("/portfolio/dividends/postings", 1);
  await review.assert.financial(scene, { aWhole: 454.29, bWhole: 282.86, bFraction: 141.43 });
  await review.actions.capture(reviewScreenshot(info.project.name, "iteration2-stock-update"), "dividend-posting-form");
  await review.actions.click("dividend-save");
  await review.assert.hidden("dividend-posting-form");
  await review.assert.sourceProof("/portfolio/dividends/postings", 2);
  await review.assert.stockReceipt(0, 1, 2);
  await review.assert.financial(scene, { aWhole: 540, aFraction: 0, aGross: 60, bWhole: 340, bFraction: 170, bGross: 30, stockCost: 340, quantity: 1, acquisitionCost: 600, commission: 0, tradeCount: 1 });
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});

test("historical split: current one share → server reviews prior six-to-seven action → explicit post preserves A/B deliveries", async ({ review, scene }, info) => {
  await review.assert.financial(scene, { quantity: 1, acquisitionCost: 600, aWhole: 540, bWhole: 340 });
  await review.actions.observe();
  await review.actions.prepareHistoricalSplit(scene.ticker);
  await review.assert.enabled("holding-split-submit");
  await review.actions.click("holding-split-submit");
  await review.assert.comparison("holding-split-action-panel", `${scene.ticker}-A`, "whole", 540, 454.29);
  await review.assert.comparison("holding-split-action-panel", `${scene.ticker}-A`, "fraction", 0, 75.71);
  await review.assert.comparison("holding-split-action-panel", `${scene.ticker}-B`, "whole", 340, 282.86);
  await review.assert.comparison("holding-split-action-panel", `${scene.ticker}-B`, "fraction", 170, 141.43);
  await review.assert.sourceAttempts("/corporate-actions", 0);
  await review.assert.financial(scene, { quantity: 1, aWhole: 540, bWhole: 340, tradeCount: 1 });
  await review.actions.capture(reviewScreenshot(info.project.name, "iteration2-historical-split"), "holding-split-action-panel");
  await review.actions.click("holding-split-submit");
  await review.assert.sourceProof("/corporate-actions", 1);
  await review.assert.financial(scene, { aWhole: 454.29, aFraction: 75.71, aGross: 70, bWhole: 282.86, bFraction: 141.43, bGross: 30, stockCost: 282.86, quantity: 1, acquisitionCost: 600, commission: 0, tradeCount: 1 });
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});
