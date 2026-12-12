import { emptyTest as test } from "@vakwen/test-e2e/fixtures/capitalReductionReviews";

const card = "capital-reduction-history";

test("ticker overview: confirm a corrected announcement → update the portfolio history in place", async ({
  review, reviewTicker, ticker, appShell,
}) => {
  await review.arrange.canonical(reviewTicker);
  await review.arrange.postTrade(reviewTicker, 15000, 100, "2026-01-02");
  await review.arrange.json("/__e2e/seed-daily-bars", "POST", { bars: [{
    ticker: reviewTicker, marketCode: "TW", barDate: "2026-02-02", open: 31, high: 31, low: 31, close: 31, volume: 1000,
  }] });
  await review.arrange.publishHistoryAnnouncement(reviewTicker, 1, "2026-02-03");
  await appShell.actions.setViewport(1440, 960);
  await ticker.actions.navigateToTicker(reviewTicker);
  await review.assert.text(card, "Capital reduction history");
  await review.assert.text("capital-reduction-history-shares", "15,000");
  await review.assert.text("capital-reduction-history-close", "31");
  await review.assert.fits(card);
  await review.actions.markRegion(card);
  await review.arrange.publishHistoryAnnouncement(reviewTicker, 2, "2026-02-04");
  await review.assert.text("capital-reduction-history-close", "Closing price unavailable");
  await review.assert.regionWasRetained(card);
});

test("ticker overview in Traditional Chinese: load at narrow width → display the unavailable close and fit the history card", async ({
  review, reviewTicker, ticker, appShell, portfolio,
}) => {
  await portfolio.arrange.setCapitalReductionLocale("zh-TW");
  await review.arrange.canonical(reviewTicker);
  await review.arrange.postTrade(reviewTicker, 15000, 100, "2026-01-02");
  await review.arrange.publishHistoryAnnouncement(reviewTicker, 1, "2026-02-03");
  await appShell.actions.setViewport(375, 667);
  await ticker.actions.navigateToTicker(reviewTicker);
  await review.assert.text(card, "減資歷史");
  await review.assert.text("capital-reduction-history-shares", "15,000");
  await review.assert.text("capital-reduction-history-close", "收盤價無法取得");
  await review.assert.fits(card);
});
