import { expect } from "@playwright/test";
import { Step } from "@vakwen/test-framework/decorators";
import { BaseAssert } from "@vakwen/test-framework/mixins";
import type { AccountCapitalReductionDto } from "@vakwen/shared-types";
import type { CapitalReductionReviewPage } from "../../pages/capital-review/CapitalReductionReviewPage.js";
import { publicJson, financialRead } from "./CapitalReductionReviewArrange.js";
import { reviewLabels, reviewMoney, type FinancialRead, type ReviewBatch, type ReviewLocale, type ReviewScene, type ToolResult } from "./types.js";
export class CapitalReductionReviewAssert extends BaseAssert {
  declare protected readonly _instance: CapitalReductionReviewPage;
  private checkpoints = new Map<string, unknown>();
  private get uid(): string { if (!this.userId) throw new Error("Synthetic identity required"); return this.userId; }
  @Step()
  async regionWasRetained(id: string): Promise<void> {
    await expect(this._instance.elements.testId(id)).toHaveAttribute("data-e2e-region-mark", "retained");
  }
  @Step()
  async comparison(region: string, reference: string, metric: keyof typeof reviewLabels.en, before: number | string, after: number | string, locale: ReviewLocale = "en", inspection = false): Promise<void> {
    const page = inspection ? this._instance.inspection : this._instance;
    if (!page) throw new Error("Actual server preview inspection tab required");
    const cells = page.elements.cells(region, reference, reviewLabels[locale][metric]);
    const format = (v: number | string) => typeof v === "number" ? reviewMoney(v, locale) : v;
    await expect(cells).toHaveCount(2); await expect(cells.nth(0)).toHaveText(format(before)); await expect(cells.nth(1)).toHaveText(format(after));
    await expect(page.elements.dependent(region, reference)).toContainText("Main");
    await expect(page.elements.dependent(region, reference)).toContainText("acc-1");
  }
  private async readCheckpoint(scene: ReviewScene): Promise<unknown> {
    return Promise.all([
      publicJson(this.request, this.uid, `/portfolio/capital-reductions?accountId=acc-1&ticker=${scene.ticker}`),
      publicJson(this.request, this.uid, "/portfolio/holdings"),
      publicJson(this.request, this.uid, `/portfolio/transactions?accountId=acc-1&ticker=${scene.ticker}&limit=100`),
      publicJson(this.request, this.uid, "/portfolio/cash-ledger?accountId=acc-1&limit=100"),
    ]);
  }
  @Step()
  async checkpoint(scene: ReviewScene): Promise<void> { this.checkpoints.set(scene.ticker, await this.readCheckpoint(scene)); }
  @Step()
  async unchangedFinancial(scene: ReviewScene): Promise<void> {
    const before = this.checkpoints.get(scene.ticker);
    expect(before).toBeDefined(); expect(await this.readCheckpoint(scene)).toEqual(before);
  }
  @Step()
  async financial(scene: ReviewScene, expected: Partial<FinancialRead>): Promise<void> {
    await expect.poll(() => financialRead(this.request, this.uid, scene.ticker)).toMatchObject(expected);
  }
  @Step()
  async unchangedSources(scene: ReviewScene, includeA = false): Promise<void> {
    const current = await publicJson<{ actions: AccountCapitalReductionDto[] }>(this.request, this.uid, `/portfolio/capital-reductions?accountId=acc-1&ticker=${scene.ticker}`);
    const b = current.actions.find(row => row.id === scene.B.id);
    expect(b?.revisions).toEqual(scene.B.revisions); expect(b?.revision).toBe(scene.B.revision);
    if (includeA) expect(current.actions.find(row => row.id === scene.A.id)?.revisions).toEqual(scene.A.revisions);
  }
  @Step()
  async stableCash(scene: ReviewScene): Promise<void> { expect((await financialRead(this.request, this.uid, scene.ticker)).capitalCash).toEqual(scene.capitalCash); }
  @Step()
  async generationsCurrent(scene: ReviewScene): Promise<void> {
    await expect.poll(async () => {
      const list = await publicJson<{ actions: AccountCapitalReductionDto[] }>(this.request, this.uid, `/portfolio/capital-reductions?accountId=acc-1&ticker=${scene.ticker}`);
      return list.actions.filter(row => row.id === scene.A.id || row.id === scene.B.id).map(row => row.generation.status);
    }).toEqual(["current", "current"]);
  }
  @Step()
  async derivationAdvanced(scene: ReviewScene): Promise<void> {
    const list = await publicJson<{ actions: AccountCapitalReductionDto[] }>(this.request, this.uid, `/portfolio/capital-reductions?accountId=acc-1&ticker=${scene.ticker}`);
    expect(list.actions.find(row => row.id === scene.B.id)?.derivation?.revision ?? 0).toBeGreaterThan(scene.B.derivation?.revision ?? 0);
  }
  @Step()
  async visible(id: string): Promise<void> { await expect(this._instance.elements.testId(id)).toBeVisible(); }
  @Step()
  async text(id: string, value: string | RegExp): Promise<void> { await expect(this._instance.elements.testId(id)).toContainText(value); }
  @Step()
  async count(id: string, count: number): Promise<void> { await expect(this._instance.elements.testId(id)).toHaveCount(count); }
  @Step()
  async hidden(id: string): Promise<void> { await expect(this._instance.elements.testId(id)).toBeHidden(); }
  @Step()
  async enabled(id: string): Promise<void> { await expect(this._instance.elements.testId(id)).toBeEnabled(); }
  @Step()
  async sourceAttempts(path: string, count: number): Promise<void> {
    expect((await this._instance.observed()).filter(row => row.path === path)).toHaveLength(count);
  }
  @Step()
  async sourceProof(path: string, count: number): Promise<void> {
    await expect.poll(async () => (await this._instance.observed()).filter(row => row.path === path).length).toBe(count);
    const calls = await this._instance.observed();
    const writes = calls.filter(row => row.path === path);
    expect(writes).toHaveLength(count);
    const posted = writes.at(-1);
    const preview = calls.slice().reverse().find(row => row.path === `${path}/preview`)?.response;
    expect(posted?.status).toBe(200);
    expect(preview?.previewId).toEqual(expect.any(String));
    expect(preview?.capitalReductionDependencyDigest).toEqual(expect.any(String));
    expect(preview?.confirmationDigest).toEqual(expect.any(String));
    expect(preview?.dependentCapitalReductions).toEqual(expect.arrayContaining([
      expect.objectContaining({ accountId: "acc-1" }),
    ]));
    expect(posted?.body).toMatchObject({
      capitalReductionPreviewId: preview?.previewId,
      capitalReductionDependencyDigest: preview?.capitalReductionDependencyDigest,
      capitalReductionConfirmationDigest: preview?.confirmationDigest,
    });
  }
  @Step()
  async stockReceipt(stock: number, cash: number, version: number): Promise<void> {
    const calls = await this._instance.observed();
    const posted = calls.slice().reverse().find(row => row.path === "/portfolio/dividends/postings");
    const ledger = posted?.response?.dividendLedgerEntry as { id?: string } | undefined;
    expect(ledger?.id).toEqual(expect.any(String));
    const detail = await publicJson<Record<string, unknown>>(this.request, this.uid, `/portfolio/dividends/postings/${ledger!.id!}`);
    expect(detail).toMatchObject({ receivedStockQuantity: stock, receivedCashAmount: cash, expectedStockQuantity: 3, portfolioCostBasisAddedAmount: stock > 0 ? 0 : null, deductions: [], version });
    const cashLedger = await publicJson<{ entries: Array<{ entryType: string; amount: number }> }>(this.request, this.uid, "/portfolio/cash-ledger?accountId=acc-1&limit=100");
    expect(cashLedger.entries.filter(row => row.entryType === "DIVIDEND_RECEIPT").map(row => row.amount)).toEqual(cash ? [cash] : []);
    expect(cashLedger.entries.filter(row => row.entryType === "DIVIDEND_DEDUCTION")).toHaveLength(0);
  }
  @Step()
  async disabled(id: string): Promise<void> { await expect(this._instance.elements.testId(id)).toBeDisabled(); }
  @Step()
  async alertContains(value: RegExp): Promise<void> { await expect(this._instance.elements.alert).toContainText(value); }
  @Step()
  async fits(region: string): Promise<void> { await expect.poll(() => this._instance.overflow(region)).toBeLessThanOrEqual(1); }
  @Step()
  async draftState(batch: ReviewBatch, first: "ready" | "confirmed", second = "ready"): Promise<void> {
    await expect.poll(async () => {
      const current = await publicJson<ReviewBatch>(this.request, this.uid, `/ai/transaction-drafts/${batch.batch.id}`);
      return current.rows.sort((a,b) => a.rowNumber - b.rowNumber).map(row => row.state);
    }).toEqual([first, second]);
  }
  @Step()
  async directProof(): Promise<void> {
    const calls = await this._instance.observed();
    const preview = calls.slice().reverse().find(row => row.path.endsWith("/portfolio/transactions/preview"))?.response;
    const post = calls.slice().reverse().find(row => row.path === "/portfolio/transactions")?.body;
    expect(preview).toBeDefined(); expect(post).toBeDefined();
    expect(preview?.previewId).toEqual(expect.any(String));
    expect(preview?.capitalReductionDependencyDigest).toEqual(expect.any(String));
    expect(preview?.confirmationDigest).toEqual(expect.any(String));
    expect(post?.capitalReductionPreviewId).toBe(preview?.previewId);
    expect(post?.capitalReductionDependencyDigest).toBe(preview?.capitalReductionDependencyDigest);
    expect(post?.capitalReductionConfirmationDigest).toBe(preview?.confirmationDigest);
  }
  @Step()
  async draftProof(batch: ReviewBatch): Promise<void> {
    const calls = await this._instance.observed();
    const p = calls.slice().reverse().find(row => row.path.endsWith(`/${batch.batch.id}/posting-preview`));
    const post = calls.slice().reverse().find(row => row.path.endsWith(`/${batch.batch.id}/confirm`));
    expect(p?.response?.capitalReductionDependencyDigest).toEqual(expect.any(String));
    expect(p?.response?.selectedRowIds).toEqual([batch.rows.find(row => row.rowNumber === 1)!.id]);
    expect(post?.body.rowIds).toEqual(p?.response?.selectedRowIds);
    expect(post?.body.expectedBatchVersion).toBe(p?.response?.batchVersion);
    expect(post?.body.capitalReductionDependencyDigest).toBe(p?.response?.capitalReductionDependencyDigest);
  }
  @Step()
  async rejectedTrade(): Promise<void> {
    const calls = await this._instance.observed();
    expect(calls.some(row => row.path === "/portfolio/transactions" && row.status === 409)).toBe(true);
  }
  @Step()
  async tradeAttempts(count: number): Promise<void> { expect((await this._instance.observed()).filter(row => row.path === "/portfolio/transactions")).toHaveLength(count); }
  @Step()
  async draftAttempts(batch: ReviewBatch, count: number, rejected = false): Promise<void> {
    const calls = (await this._instance.observed()).filter(row => row.path.endsWith(`/${batch.batch.id}/confirm`));
    expect(calls).toHaveLength(count); if (rejected) expect(calls.some(row => row.status === 409)).toBe(true);
  }
  @Step()
  async widgetProof(calls: Array<{ name: string; args: Record<string, unknown>; result: ToolResult }>, batch: ReviewBatch, posts: number, rejected = false): Promise<void> {
    const writes = calls.filter(row => row.name === "post_transaction_draft_rows");
    expect(writes).toHaveLength(posts); if (rejected) expect(writes.some(row => row.result.isError)).toBe(true);
    const last = writes.at(-1); const preview = calls.slice(0, last ? calls.indexOf(last) : calls.length).reverse().find(row => row.name === "get_transaction_draft_posting_preview");
    const payload = preview?.result.structuredContent as { batchVersion: number; selectedRowIds: string[]; capitalReductionDependencyDigest: string } | undefined;
    expect(payload?.capitalReductionDependencyDigest).toEqual(expect.any(String));
    expect(last?.args.rowIds).toEqual([batch.rows.find(row => row.rowNumber === 1)!.id]);
    expect(last?.args.capitalReductionDependencyDigest).toBe(payload?.capitalReductionDependencyDigest);
    expect(last?.args.expectedBatchVersion).toBe(payload?.batchVersion);
  }
  @Step()
  async ordinaryBuyer(ticker: string, sentinel: string): Promise<void> {
    await expect.poll(async () => {
      const overview = await publicJson<{ capitalReductions: { deliveredStockValueAmount: number; outstandingRepaymentAmount: number; pendingFractionValueAmount: number; valuationComplete: boolean } }>(this.request, this.uid, "/portfolio/page-data");
      return overview.capitalReductions;
    }).toMatchObject({ deliveredStockValueAmount: 602.5, outstandingRepaymentAmount: 0, pendingFractionValueAmount: 0, valuationComplete: true });
    const list = await publicJson<{ actions: AccountCapitalReductionDto[]; announcements: unknown[] }>(this.request, this.uid, `/portfolio/capital-reductions?accountId=acc-1&ticker=${ticker}`);
    expect(list.actions).toHaveLength(0); expect(list.announcements.length).toBeGreaterThan(0); expect(JSON.stringify(list)).not.toContain(sentinel);
    const holdings = await publicJson<Array<{ ticker: string; quantity: number; costBasisAmount: number }>>(this.request, this.uid, "/portfolio/holdings");
    expect(holdings.find(row => row.ticker === ticker)).toMatchObject({ quantity: 10, costBasisAmount: 600 });
    expect(await this._instance.pageText()).not.toContain(sentinel);
    await expect.poll(() => this._instance.ordinaryHoldingText(ticker)).toContain("602.50");
  }
}
