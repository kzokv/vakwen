import type { Page } from "@playwright/test";
import { test } from "@vakwen/test-e2e/fixtures/appPages";
import { enterPurchase, postAndReload } from "../rewardPurchase";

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
