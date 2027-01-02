import { TestEnv } from "@vakwen/config/test";
import { test } from "@vakwen/test-e2e/fixtures/oauthPages";
import { configureFunding, amendPurchase, enterPurchase, postAndReload, postWithPoints } from "../rewardPurchase";

test("[OAuth points purchase]: confirm external points → reload full cost and zero cash", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  const profile = await page.request.get(new URL("/profile", TestEnv.apiBaseUrl).href);
  await enterPurchase({ appShell, dashboard, settings, transactions, page }, "8328", [(await profile.json()).userId]);
  await postWithPoints({ transactions, page }, "8328");
});

test("[OAuth payment correction]: amend a cash purchase → report only the approved program", async ({
  appShell, dashboard, settings, transactions, page,
}) => {
  await enterPurchase({ appShell, dashboard, settings, transactions, page }, "8329");
  await postAndReload({ transactions, page }, "8329");
  await amendPurchase({ transactions, page }, "8329");
  await transactions.actions.openContributions();
  await transactions.actions.filterContributions("Confirmed program");
  await transactions.assert.contributionTotal("NT$1,001");
});

test.afterEach(async ({ page }) => { await configureFunding(page, "off"); });
