import { test } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

test("ordinary backdated buy: review A and B before commit → explicit submit creates one correctly allocated trade", async ({ review, scene }) => {
  await review.actions.observe(); await review.actions.prepareTrade(scene.ticker);
  await review.actions.click("tx-submit-button");
  await review.assert.comparison("main", `${scene.ticker}-B`, "whole", 340, 397.14);
  await review.assert.comparison("main", `${scene.ticker}-A`, "whole", 540, 625.71);
  await review.assert.comparison("main", `${scene.ticker}-A`, "fraction", 0, 104.29);
  await review.assert.comparison("main", `${scene.ticker}-B`, "fraction", 170, 198.57);
  await review.assert.financial(scene, { tradeCount: 1, aWhole: 540, bWhole: 340 });
  await review.actions.click("tx-submit-button");
  await review.assert.financial(scene, { tradeCount: 2, aWhole: 625.71, aFraction: 104.29, aGross: 70, bWhole: 397.14, bFraction: 198.57, bGross: 30, stockCost: 397.14, acquisitionCost: 800, quantity: 1 });
  await review.assert.directProof(); await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});

test("ordinary edit: inspect real mutation preview page → confirm price 110 with A 600 and B 380/190", async ({ review, scene, ticker }) => {
  await review.actions.observe();
  await ticker.actions.navigateToTicker(scene.ticker);
  await ticker.actions.clickEditOnRow("100"); await ticker.actions.fillEditPrice("110"); await ticker.actions.submitEditForPreview();
  await review.actions.preserveRecordedEditFees();
  await review.assert.comparison("edit-confirmation-dialog", `${scene.ticker}-A`, "whole", 540, 600);
  await review.assert.comparison("edit-confirmation-dialog", `${scene.ticker}-B`, "whole", 340, 380);
  await review.assert.comparison("edit-confirmation-dialog", `${scene.ticker}-B`, "fraction", 170, 190);
  const previewId = await review.actions.openInspection();
  await review.assert.comparison("main", `${scene.ticker}-B`, "whole", 340, 380, "en", true);
  await review.assert.comparison("main", `${scene.ticker}-B`, "fraction", 170, 190, "en", true);
  await review.assert.financial(scene, { bWhole: 340, tradeCount: 1 });
  await review.actions.confirmEditAfterInspection(previewId);
  await review.assert.financial(scene, { aWhole: 600, bWhole: 380, bFraction: 190, stockCost: 380, acquisitionCost: 660, tradeCount: 1 });
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});

test("ordinary reviewed buy: actual B receipt invalidates proof → rejected write refreshes review without auto-posting", async ({ review, scene }) => {
  await review.actions.observe(); await review.actions.prepareTrade(scene.ticker);
  await review.actions.click("tx-submit-button");
  await review.assert.comparison("main", `${scene.ticker}-B`, "whole", 340, 397.14);
  await review.arrange.receiveTen(scene); await review.assert.checkpoint(scene);
  await review.actions.click("tx-submit-button");
  await review.assert.rejectedTrade();
  await review.assert.tradeAttempts(1); await review.assert.unchangedFinancial(scene);
  await review.assert.financial(scene, { tradeCount: 1, bWhole: 340, bCash: 10, bReceivable: 20 });
  await review.assert.comparison("main", `${scene.ticker}-B`, "cash", 10, 10);
  await review.actions.click("tx-submit-button");
  await review.assert.financial(scene, { tradeCount: 2, bWhole: 397.14, bFraction: 198.57, bCash: 10, bReceivable: 20 });
  await review.assert.directProof();
});

test("ordinary delete: remove earlier added buy 200 → explicitly review and restore original A/B financial basis", async ({ review, scene, ticker }) => {
  await review.arrange.postTrade(scene.ticker, 1, 200, "2026-01-03");
  await ticker.actions.navigateToTicker(scene.ticker); await ticker.actions.clickDeleteOnRow("200");
  await review.assert.comparison("delete-confirmation-dialog", `${scene.ticker}-A`, "whole", 625.71, 540);
  await review.assert.comparison("delete-confirmation-dialog", `${scene.ticker}-B`, "whole", 397.14, 340);
  await review.assert.comparison("delete-confirmation-dialog", `${scene.ticker}-B`, "fraction", 198.57, 170);
  await review.assert.financial(scene, { tradeCount: 2, bWhole: 397.14 });
  await ticker.actions.confirmDelete();
  await review.assert.financial(scene, { tradeCount: 1, aWhole: 540, aFraction: 0, bWhole: 340, bFraction: 170, stockCost: 340, acquisitionCost: 600 });
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});

test.describe("ordinary recompute with genuine calculated fees", () => {
  test.use({ reviewCalculated: true });

  test("fee profile changes 0 → 1 percent: reviewed recompute → actual cost 606 with A 546 and B 344/172", async ({ review, scene, appShell }) => {
    await review.arrange.feeRate(10); // Board commission rates use per mille: 10‰ = 1%.
    await review.actions.navigate("/transactions"); await appShell.actions.openCommandPalette(); await appShell.actions.clickCommandPaletteAction("recompute-all");
    await review.actions.click("recompute-mode-recalculate"); await review.actions.click("recompute-confirm-dialog-cta");
    await review.assert.text("recompute-impact-preview", /Commission delta:\s*NT\$6(?![\d.])/);
    await review.assert.comparison("recompute-confirm-dialog", `${scene.ticker}-A`, "whole", 540, 546);
    await review.assert.comparison("recompute-confirm-dialog", `${scene.ticker}-B`, "whole", 340, 344);
    await review.assert.comparison("recompute-confirm-dialog", `${scene.ticker}-B`, "fraction", 170, 172);
    await review.assert.financial(scene, { aWhole: 540, bWhole: 340, stockCost: 340, acquisitionCost: 600 });
    await review.actions.click("recompute-confirm-dialog-cta");
    await review.assert.financial(scene, { aWhole: 546, bWhole: 344, bFraction: 172, stockCost: 344, acquisitionCost: 606, commission: 6, tradeCount: 1 });
    await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
  });
});
