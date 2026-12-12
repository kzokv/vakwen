import { expect } from "@playwright/test";
import { TestEnv } from "@vakwen/config/test";
import { Step } from "@vakwen/test-framework/decorators";
import { AppBaseActions } from "../../bases/index.js";
import type { CapitalReductionReviewPage } from "../../pages/capital-review/CapitalReductionReviewPage.js";
import type { ReviewBatch, ReviewLocale, ToolResult } from "./types.js";
export class CapitalReductionReviewActions extends AppBaseActions {
  declare protected readonly _instance: CapitalReductionReviewPage;
  private get el() { return this._instance.elements; }
  @Step()
  async markRegion(id: string): Promise<void> {
    await this.el.testId(id).evaluate(element => element.setAttribute("data-e2e-region-mark", "retained"));
  }
  @Step()
  async navigate(path: string): Promise<void> { await this.mxNavigateToRoute(path, TestEnv.appBaseUrl); }
  @Step()
  async openCapital(ticker: string): Promise<void> { await this.navigate(`/tickers/${ticker}?marketCode=TW&accountId=acc-1`); await this.mxClick(this.el.testId("capital-reduction-open")); }
  @Step()
  async prepareTrade(ticker: string, quantity = 1, price = 200, date = "2026-01-03"): Promise<void> {
    await this.navigate("/transactions");
    await this.mxSelectOption(this.el.testId("tx-account-select"), "acc-1");
    await this.mxSelectOption(this.el.testId("tx-type-select"), "BUY");
    await this.mxFill(this.el.testId("tx-trade-date-input"), date);
    await this.mxFill(this.el.testId("tx-ticker-combobox"), ticker);
    await this.mxClick(this.el.testId(`tx-ticker-option-${ticker}-TW`));
    await this.mxFill(this.el.testId("unit-price-input"), String(price));
    await this.mxFill(this.el.testId("tx-quantity-input"), String(quantity));
    await this.mxFill(this.el.testId("commission-override-input"), "0");
    await expect(this.el.testId("unit-price-input")).toHaveValue(String(price));
    // BUY tax is automatically zero; its override is a SELL-only control.
  }
  @Step()
  async submitOrdinaryAndWait(): Promise<void> {
    const response = this.mxWaitForResponse(row => row.request().method() === "POST" && new URL(row.url()).pathname === "/portfolio/transactions");
    await this.mxClick(this.el.testId("tx-submit-button")); await (await response).finished();
  }
  @Step()
  async openDividend(eventId: string, editing = false): Promise<void> {
    await this.navigate("/dividends?view=calendar&month=2026-01");
    await this.mxClick(this.el.testId(`dividend-${editing ? "edit" : "post"}-${eventId}`));
  }
  @Step()
  async fillDividendReceipt(stock: number, cash: number): Promise<void> {
    await this.mxFill(this.el.testId("dividend-received-stock"), String(stock));
    await this.mxFill(this.el.testId("dividend-received-cash"), String(cash));
  }
  @Step()
  async clearDividendDeductions(): Promise<void> {
    while (await this.el.deductionRemoveButtons.count() > 0) {
      await this.mxClick(this.el.deductionRemoveButtons.first());
    }
    await expect(this.el.deductionRemoveButtons).toHaveCount(0);
  }
  @Step()
  async preserveRecordedEditFees(): Promise<void> {
    await this.mxClick(this.el.testId("fee-keep-manual-button"));
    await expect(this.el.testId("fee-recalc-dialog")).toBeHidden();
  }
  @Step()
  async confirmEditAfterInspection(previewId: string): Promise<void> {
    await this._instance.closeInspection();
    const path = `/portfolio/transactions/mutations/previews/${encodeURIComponent(previewId)}/confirm`;
    const response = this.mxWaitForResponse(row => row.request().method() === "POST" && new URL(row.url()).pathname === path);
    await this.mxClick(this.el.testId("edit-confirm-button"));
    const result = await response;
    expect(result.ok(), await result.text()).toBe(true);
  }
  @Step()
  async prepareHistoricalSplit(ticker: string): Promise<void> {
    await this.navigate(`/tickers/${ticker}?marketCode=TW&accountId=acc-1&tab=overview`);
    await this.mxFill(this.el.testId("holding-split-date"), "2026-01-10");
    await this.mxFill(this.el.testId("holding-split-old-shares"), "6");
    await this.mxFill(this.el.testId("holding-split-new-shares"), "7");
    // This historical action delivers seven whole shares from six. No cash-in-lieu exists.
  }
  @Step()
  async openAudit(reference: string): Promise<void> { await this.mxClick(this.el.audit(reference)); }
  @Step()
  async click(id: string): Promise<void> { await this.mxClick(this.el.testId(id)); }
  @Step()
  async observe(): Promise<void> { this._instance.observe(); }
  @Step()
  async beginAmend(reference: string, repayment = "20", quantity?: string, denominator?: string): Promise<void> {
    await this.mxClick(this.el.action(reference).getByTestId("capital-reduction-amend"));
    await this.mxClick(this.el.testId("capital-reduction-new-version"));
    await this.mxFill(this.el.testId("capital-reduction-repaymentPerOldShare"), repayment);
    if (quantity !== undefined) await this.mxFill(this.el.testId("capital-reduction-confirmedWholeQuantity"), quantity);
    if (denominator !== undefined) await this.mxFill(this.el.testId("capital-reduction-ratioDenominator"), denominator);
    await this.mxFill(this.el.testId("capital-reduction-reason"), "Synthetic reviewed upstream correction");
    await this.mxClick(this.el.testId("capital-reduction-preview-button"));
  }
  @Step()
  async chooseDraftRows(): Promise<void> {
    await this.mxCheck(this.el.selectRow(1)); await this.mxUncheck(this.el.selectRow(2));
  }
  @Step()
  async postDraft(widget = false): Promise<void> { await this.mxClick(widget ? this.el.widgetPost : this.el.postDraft); }
  @Step()
  async widgetPostTab(): Promise<void> { await this.mxClick(this.el.testId("chatgpt-widget-tabs").getByRole("tab", { name: "Post", exact: true })); }
  @Step()
  async capture(path: string, region: string): Promise<void> { await this._instance.capture(path, region); }
  @Step()
  async openInspection(): Promise<string> {
    const call = (await this._instance.observed()).slice().reverse().find(row => row.path.endsWith("/mutations/update-preview"));
    const previewId = call?.response?.previewId;
    if (typeof previewId !== "string") throw new Error("Actual mutation preview response required before inspection");
    await this._instance.openInspection(new URL(`/transactions/mutations/previews/${previewId}`, TestEnv.appBaseUrl).href);
    return previewId;
  }
  @Step()
  async installWidgetHost(initial: ToolResult, forward: (name: string, args: Record<string, unknown>) => Promise<ToolResult>, locale: ReviewLocale): Promise<void> {
    if (initial.isError) throw new Error("Production component tool authorization unavailable: real host capability gap");
    await this._instance.installHost(initial, forward, locale);
    await this.mxGotoUrl(new URL("/connectors/chatgpt/transaction-draft", TestEnv.appBaseUrl).href);
    await expect(this.el.testId("chatgpt-transaction-draft-widget")).toBeVisible();
    await expect(this.el.selectRow(1)).toBeVisible();
  }
  @Step()
  async openInbox(batch: ReviewBatch): Promise<void> { await this.navigate(`/transactions?tab=ai-inbox&batch=${batch.batch.id}`); }
}
