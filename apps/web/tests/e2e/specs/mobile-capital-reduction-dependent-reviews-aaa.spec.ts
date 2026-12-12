import { test, reviewScreenshot } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

for (const locale of ["en", "zh-TW"] as const) {
  for (const settled of [false, true]) {
    test.describe(`dependent review ${locale} ${settled ? "settled" : "pending"}`, () => {
      test.use({ reviewLocale: locale, reviewSettled: settled });

      test(`narrow ${locale} ${settled ? "settled" : "pending"}: review 340/170 → 300/150 → explicit confirmation preserves cash`, async ({ review, scene, portfolio }, info) => {
        await review.actions.openCapital(scene.ticker); await review.actions.beginAmend(`${scene.ticker}-A`);
        await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "whole", 340, 300, locale);
        await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "fraction", 170, 150, locale);
        await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "result", settled ? 30 : locale === "en" ? "Pending" : "待結算", settled ? 50 : locale === "en" ? "Pending" : "待結算", locale);
        await review.assert.fits("capital-reduction-preview");
        await review.actions.capture(reviewScreenshot(info.project.name, `iteration2-${locale}-${settled ? "settled" : "pending"}`), "capital-reduction-preview");
        await portfolio.actions.confirmCapitalReduction();
        await review.assert.financial(scene, { bWhole: 300, bFraction: 150, bCash: settled ? 200 : 0, bResult: settled ? 50 : 0 });
        await review.assert.unchangedSources(scene); await review.assert.stableCash(scene);
      });
    });
  }
}

test("narrow ordinary buy: real dependent financial comparison fits → second click posts one trade", async ({ review, scene }, info) => {
  await review.actions.prepareTrade(scene.ticker); await review.actions.click("tx-submit-button");
  await review.assert.comparison("main", `${scene.ticker}-B`, "whole", 340, 397.14);
  await review.assert.comparison("main", `${scene.ticker}-B`, "fraction", 170, 198.57);
  await review.assert.fits("main"); await review.actions.capture(reviewScreenshot(info.project.name, "iteration2-direct-trade"), "main");
  await review.assert.financial(scene, { tradeCount: 1, bWhole: 340 }); await review.actions.click("tx-submit-button");
  await review.assert.financial(scene, { tradeCount: 2, aWhole: 625.71, aFraction: 104.29, bWhole: 397.14, bFraction: 198.57 });
});

test("narrow AI Inbox: selected real row review fits → explicit financial post leaves unselected row ready", async ({ review, scene }, info) => {
  const batch = await review.arrange.createDraft(scene); await review.actions.openInbox(batch); await review.actions.chooseDraftRows();
  await review.actions.postDraft();
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-B`, "whole", 340, 397.14);
  await review.assert.comparison("ai-inbox-panel", `${scene.ticker}-B`, "fraction", 170, 198.57);
  await review.assert.fits("ai-inbox-panel"); await review.actions.capture(reviewScreenshot(info.project.name, "iteration2-ai-inbox"), "ai-inbox-panel");
  await review.assert.draftState(batch, "ready"); await review.actions.postDraft();
  await review.assert.draftState(batch, "confirmed"); await review.assert.financial(scene, { tradeCount: 2, bWhole: 397.14, bFraction: 198.57 });
});
