import { test } from "@vakwen/test-e2e/fixtures/oauthPages";
import { enterPurchase, postAndReload } from "../rewardPurchase";

test("[OAuth points purchase]: confirm external points → reload full cost and zero cash", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page });
  await page.getByTestId("points-only").check();
  await page.getByTestId("points-cash").fill("0");
  await page.getByTestId("points-count").fill("3000");
  await postAndReload({ transactions, page });
  await transactions.assert.historyContainsPurchase("Monthly ETF order", "3,000", "NT$0");
});
