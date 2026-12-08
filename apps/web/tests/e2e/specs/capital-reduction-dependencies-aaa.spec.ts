import { test, reviewScreenshot } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

for (const settled of [false, true]) {
  test.describe(`dependent B ${settled ? "settled" : "pending"}`, () => {
    test.use({ reviewSettled: settled });

    test(`earlier A: amend repayment → review B costs ${settled ? " and result 30 → 50" : " while fraction remains pending"} → persist immutable history`, async ({ review, scene, portfolio }, info) => {
      await review.actions.openCapital(scene.ticker);
      await review.actions.beginAmend(`${scene.ticker}-A`);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "whole", 340, 300);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "fraction", 170, 150);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "residual", 510, 450);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "receivable", 30, 30);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "cash", settled ? 200 : 0, settled ? 200 : 0);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "fee", 0, 0);
      await review.assert.comparison("capital-reduction-preview", `${scene.ticker}-B`, "result", settled ? 30 : "Pending", settled ? 50 : "Pending");
      await review.assert.financial(scene, { aWhole: 540, aGross: 60, bWhole: 340, bFraction: 170, stockCost: 340, acquisitionCost: 600 });
      await review.actions.capture(reviewScreenshot(info.project.name, `iteration2-${settled ? "settled" : "pending"}-review`), "capital-reduction-preview");
      await portfolio.actions.confirmCapitalReduction();
      await review.assert.financial(scene, { aWhole: 480, aGross: 120, bWhole: 300, bFraction: 150, stockCost: 300, acquisitionCost: 600, bCash: settled ? 200 : 0, bResult: settled ? 50 : 0 });
      await review.assert.unchangedSources(scene); await review.assert.stableCash(scene); await review.assert.derivationAdvanced(scene);
      await review.assert.generationsCurrent(scene);
      await review.actions.openCapital(scene.ticker);
      await review.actions.openAudit(`${scene.ticker}-A`);
      await review.assert.comparison("capital-reduction-action", `${scene.ticker}-B`, "whole", 340, 300);
    });
  });
}

test("dependent delivery conflict: amend A to one whole share → identify B and block all financial writes", async ({ review, scene, portfolio }) => {
  await review.actions.openCapital(scene.ticker);
  await review.actions.beginAmend(`${scene.ticker}-A`, "10", "1", "6");
  await review.assert.text("capital-reduction-blockers", new RegExp(`${scene.ticker}-event-B`));
  await portfolio.assert.capitalReductionDisabled("confirm");
  await review.assert.financial(scene, { aWhole: 540, bWhole: 340, bFraction: 170, quantity: 1, stockCost: 340, tradeCount: 1 });
  await review.assert.unchangedSources(scene, true); await review.assert.stableCash(scene);
});
