import { test } from "@vakwen/test-e2e/fixtures/appPages";
import { configureFunding, amendPurchase, enterPurchase, postAndReload, postWithPoints } from "../rewardPurchase";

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
  await postWithPoints({ transactions, page });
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
    await transactions.actions.openContributions();
    await transactions.assert.contributionTotal("NT$900");
    await transactions.actions.filterContributions("Synthetic A");
    await transactions.assert.contributionTotal(aggregate ? null : "NT$600");
  });
}

test("[funding amendment]: review posted cash → approve full redemption → reload one points payment", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page });
  await postAndReload({ transactions, page });
  await amendPurchase({ transactions, page });
});

test.afterEach(async ({ page }) => { await configureFunding(page, "off"); });
