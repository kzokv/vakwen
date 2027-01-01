import type { Page } from "@playwright/test";
import { test, type TAppPagesFixtures } from "@vakwen/test-e2e/fixtures/appPages";

type PurchaseFixtures = Pick<TAppPagesFixtures, "appShell" | "dashboard" | "settings" | "transactions"> & { page: Page };

async function enterPurchase({ appShell, dashboard, settings, transactions, page }: PurchaseFixtures) {
  await settings.arrange.seedInstruments([
    { ticker: "8327", name: "Synthetic ETF 8327", instrumentType: "ETF", marketCode: "TW", barsBackfillStatus: "pending" },
    ]);
  await dashboard.arrange.seedDailyBars([
    { ticker: "8327", barDate: "2026-01-06", open: 27, high: 28, low: 26, close: 27.05, volume: 200_000 },
    ]);
  await appShell.actions.navigateToRoute("/transactions");
  await transactions.actions.selectFirstAccount();
  await transactions.actions.typeInTickerSearch("8327");
  await transactions.actions.selectTickerOption("8327");
  const estimate = transactions.actions.waitForFeeEstimate();
  await transactions.actions.fillTradeDate("2026-01-06");
  await estimate;
  await transactions.actions.fillQuantity(37);
  await page.getByTestId("broker-gross-input").fill("1000");
  await page.getByTestId("commission-override-input").fill("1");
  await page.getByTestId("tx-settlement-date").fill("2026-01-08");
  await page.getByTestId("tx-purchase-method").selectOption("RECURRING");
  await page.getByTestId("tx-note").fill("Monthly ETF order");
}

async function postAndReload({ transactions, page }: Pick<PurchaseFixtures, "transactions" | "page">) {
  const response = await transactions.actions.submitTransactionAndWaitForResponse();
  await transactions.assert.mxAssertEqual(response.ok(), true, "purchase posted");
  await page.getByTestId("transaction-history-method-filter").selectOption("RECURRING");
  await page.waitForURL(/purchaseMethod=RECURRING/);
  await page.reload();
  await transactions.assert.recentTransactionTickerIsVisible("8327");
  await transactions.assert.historyContainsPurchase("Monthly ETF order", "2026-01-08", "1,001");
}

test("[cash purchase]: post broker gross and recurring order → reload filtered history with agreed cost", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page });
  await postAndReload({ transactions, page });
});

test("[points purchase]: confirm external points → reload full cost and zero cash", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page });
  await page.getByTestId("points-only").check();
  await page.getByTestId("points-cash").fill("0");
  await page.getByTestId("points-count").fill("3000");
  await postAndReload({ transactions, page });
  await transactions.assert.historyContainsPurchase("Monthly ETF order", "3,000", "NT$0");
});

test("[split purchase]: supply redemption → reload filtered debit and contribution", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page });
  await page.getByTestId("points-only").check();
  await page.getByTestId("points-value").fill("1000");
  await postAndReload({ transactions, page });
  await page.getByTestId("transaction-history-funding-filter").selectOption("SPLIT");
  await page.waitForURL(/funding=SPLIT/);
  await page.reload();
  await transactions.assert.historyContainsPurchase("Monthly ETF order", "-NT$1", "NT$1,000");
});

async function assertContributionFilter(page: Page, aggregate: boolean) {
  await page.getByTestId("points-report-toggle").click();
  await page.getByRole("heading", { name: /TWD.*900/ }).waitFor();
  await page.getByLabel("Reward program", { exact: true }).fill("Synthetic A");
  await page.getByTestId("points-report-apply").click();
  const expected = aggregate ? page.getByText("No matching points contributions.")
    : page.getByRole("heading", { name: /TWD.*600/ });
  await expected.waitFor();
}

for (const aggregate of [false, true]) {
  test(`[reward programs]: record ${aggregate ? "combined evidence" : "two redemptions"} → reload one contribution`, async ({
    appShell, dashboard, settings, transactions, page,
  }) => {
    await enterPurchase({ appShell, dashboard, settings, transactions, page });
    await page.getByTestId("points-only").check();
    await page.getByTestId("points-cash").fill("101");
    await page.getByTestId(aggregate ? "aggregate-redemption" : "add-redemption").click();
    await page.getByTestId("points-program").fill("Synthetic A");
    await page.getByTestId("points-program-2").fill("Synthetic B");
    await page.getByTestId("points-value").fill(aggregate ? "900" : "600");
    await postAndReload({ transactions, page });
    await transactions.assert.historyContainsPurchase("Monthly ETF order", "Synthetic A", "Synthetic B");
    await transactions.assert.historyContainsPurchase("Monthly ETF order", "NT$900", aggregate ? "-NT$101" : "NT$300");
    await assertContributionFilter(page, aggregate);
  });
}

async function assertReviewedFunding(page: Page, expected: RegExp) {
  await page.getByTestId("amend-after").getByText(expected).waitFor();
}

test("[funding amendment]: review posted cash → approve full redemption → reload one points payment", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page });
  await postAndReload({ transactions, page });
  await page.getByTestId("amend-funding").filter({ visible: true }).first().click();
  const form = page.getByTestId("amendment-target");
  await form.getByTestId("amend-points").check();
  await form.getByTestId("points-cash").fill("0");
  await form.getByTestId("amend-reason").fill("Reconcile statement");
  await form.getByTestId("preview-amendment").click();
  await assertReviewedFunding(page, /Points contribution.*1,001/);
  await form.getByTestId("edit-amendment").click();
  await form.getByTestId("points-program").fill("Confirmed program");
  await form.getByTestId("preview-amendment").click();
  await assertReviewedFunding(page, /Confirmed program/);
  await form.getByTestId("confirm-amendment").click();
  await form.getByTestId("amendment-complete").waitFor();
  await page.reload();
  await transactions.assert.historyContainsPurchase("Monthly ETF order", "Confirmed program", "NT$0");
});
