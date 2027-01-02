import { TestEnv } from "@vakwen/config/test";
import type { Page } from "@playwright/test";
import type { TAppPagesFixtures } from "@vakwen/test-e2e/fixtures/appPages";

type PurchaseFixtures = Pick<TAppPagesFixtures, "appShell" | "dashboard" | "settings" | "transactions"> & { page: Page };

export async function configureFunding(page: Page, audience: "off" | "all" | string[]) {
  const mode = Array.isArray(audience) ? "selected" : audience;
  const ownerIds = Array.isArray(audience) ? audience : [];
  const url = new URL("/admin/settings/reward-funding", TestEnv.apiBaseUrl).href;
  const current = await page.request.get(url);
  if (!current.ok()) throw new Error("Failed to load reward policy " + current.status());
  const response = await page.request.patch(url, {
    data: { mode, ownerIds, paused: false, version: (await current.json()).version },
  });
  if (!response.ok()) throw new Error("Failed to set reward policy " + response.status());
}

function orderNote(ticker: string) {
  return ticker === "8327" ? "Monthly ETF order" : "OAuth order " + ticker;
}

export async function enterPurchase({ appShell, dashboard, settings, transactions, page }: PurchaseFixtures, ticker = "8327", audience: "all" | string[] = "all") {
  await configureFunding(page, audience);
  await settings.arrange.seedInstruments([
    { ticker, name: "Synthetic ETF " + ticker, instrumentType: "ETF", marketCode: "TW", barsBackfillStatus: "pending" },
  ]);
  await dashboard.arrange.seedDailyBars([
    { ticker, barDate: "2026-01-06", open: 27, high: 28, low: 26, close: 27.05, volume: 200_000 },
  ]);
  await appShell.actions.navigateToRoute("/transactions");
  await transactions.actions.selectFirstAccount();
  await transactions.actions.typeInTickerSearch(ticker);
  await transactions.actions.selectTickerOption(ticker);
  const estimate = transactions.actions.waitForFeeEstimate();
  await transactions.actions.fillTradeDate("2026-01-06");
  await estimate;
  await transactions.actions.fillQuantity(37);
  await page.getByTestId("broker-gross-input").fill("1000");
  await page.getByTestId("commission-override-input").fill("1");
  await page.getByTestId("tx-settlement-date").fill("2026-01-08");
  await page.getByTestId("tx-purchase-method").selectOption("RECURRING");
  await page.getByTestId("tx-note").fill(orderNote(ticker));
}

export async function postAndReload({ transactions, page }: Pick<PurchaseFixtures, "transactions" | "page">, ticker = "8327") {
  const response = await transactions.actions.submitTransactionAndWaitForResponse();
  await transactions.assert.mxAssertEqual(response.ok(), true, "purchase posted");
  await page.getByTestId("transaction-history-method-filter").selectOption("RECURRING");
  await page.waitForURL(/purchaseMethod=RECURRING/);
  await page.reload();
  await transactions.assert.recentTransactionTickerIsVisible(ticker);
  await transactions.assert.historyContainsPurchase(orderNote(ticker), "2026-01-08", "1,001");
}

async function assertReviewedFunding(page: Page, expected: RegExp) {
  await page.getByTestId("amend-after").getByText(expected).waitFor();
}

export async function amendPurchase({ transactions, page }: Pick<PurchaseFixtures, "transactions" | "page">, ticker = "8327") {
  await page.getByRole("row").filter({ hasText: orderNote(ticker) }).getByTestId("amend-funding").click();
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
  await transactions.assert.historyContainsPurchase(orderNote(ticker), "Confirmed program", "NT$0");
}

export async function postWithPoints({ transactions, page }: Pick<PurchaseFixtures, "transactions" | "page">, ticker = "8327") {
  await page.getByTestId("points-only").check();
  await page.getByTestId("points-cash").fill("0");
  await page.getByTestId("points-count").fill("3000");
  await postAndReload({ transactions, page }, ticker);
  await transactions.assert.historyContainsPurchase(orderNote(ticker), "3,000", "NT$0");
}
