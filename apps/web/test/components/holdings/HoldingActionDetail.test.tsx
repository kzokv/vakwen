import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { DashboardOverviewHoldingChildDto, CapitalReductionSourceMutationPreviewDto, CapitalReductionDependentChangeDto } from "@vakwen/shared-types";
import { HoldingActionDetail } from "../../../components/holdings/HoldingActionDetail";
import { getDictionary } from "../../../lib/i18n";
import { ApiError } from "../../../lib/api";
import { testPriceState } from "../../fixtures/priceState";

vi.mock("../../../features/portfolio/services/portfolioService", () => ({ fetchTransactionHistory: vi.fn(), previewCorporateAction: vi.fn(), submitCorporateAction: vi.fn() }));
vi.mock("../../../features/dividends/services/dividendService", () => ({ fetchDividendLedgerReview: vi.fn() }));
vi.mock("../../../components/layout/AppShellDataContext", () => ({ useOptionalAppShellData: () => null }));
import { previewCorporateAction, submitCorporateAction } from "../../../features/portfolio/services/portfolioService";
import { fetchDividendLedgerReview } from "../../../features/dividends/services/dividendService";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const row: DashboardOverviewHoldingChildDto = { accountId: "acc-1", accountName: "Synthetic Holding", ticker: "SYNTH", marketCode: "TW", quantity: 6, costBasisAmount: 600, currency: "TWD", averageCostPerShare: 100, currentUnitPrice: 100, marketValueAmount: 600, unrealizedPnlAmount: 0, allocationPct: 100, change: 0, changePercent: 0, previousClose: 100, quoteStatus: "current", nextDividendDate: null, lastDividendPostedDate: null, priceState: testPriceState(), reportingCurrency: "TWD", reportingCostBasisAmount: 600, reportingMarketValueAmount: 600, reportingUnrealizedPnlAmount: 0, reportingAllocationPercent: 100, fxStatus: "complete", allocationBasisUsed: "market_value", allocationBasisFallbackReason: null };
function issued(material = false, id = "synthetic-corporate-review"): CapitalReductionSourceMutationPreviewDto {
  const calculation = { theoreticalQuantity: "1.5", wholeQuantity: 1, fractionalQuantity: "0.5", grossRepaymentAmount: 30, remainingCostAmount: 510, wholeCostAmount: 340, fractionalCostAmount: 170, estimatedFractionAmount: 28, allocations: [] };
  const reconciliation = { outstandingRepaymentAmount: 30, cashAmount: 0, feeAmount: 0, fractionalRealizedAmount: 0, outstandingFractionFeeAmount: 0, outstandingFractionProceedsAmount: 0, fractionalStatus: "PENDING" as const, reconciled: false };
  const change: CapitalReductionDependentChangeDto = { actionId: "synthetic-B", accountId: "acc-1", ticker: "SYNTH", eventId: "synthetic-event-B", sourceRevision: 1, announcementVersion: 1, evidenceReferences: ["synthetic-delivery"], receiptIds: [], beforeDerivationRevision: 1, afterDerivationRevision: 2, beforeSourceDigest: "a".repeat(64), afterSourceDigest: "b".repeat(64), before: { calculation, reconciliation }, after: { calculation: { ...calculation, remainingCostAmount: 424.29, wholeCostAmount: 282.86, fractionalCostAmount: 141.43 }, reconciliation }, cashDeltaAmount: 0, feeDeltaAmount: 0, snapshotFromDate: "2026-03-06" };
  return { previewId: id, dependentCapitalReductions: material ? [change] : [], capitalReductionDependencyDigest: "a".repeat(64), confirmationDigest: "b".repeat(64), expiresAt: "2099-01-01T00:00:00Z", positionActionPreview: { accountId: "acc-1", ticker: "SYNTH", actionType: "SPLIT", beforeQuantity: 6, afterQuantity: material ? 7 : 12, fractionalQuantity: 0, blocked: false, blockingReason: null } };
}
function proof(preview: CapitalReductionSourceMutationPreviewDto) { return { capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest }; }
function input(id: string) { const element = document.querySelector<HTMLInputElement>(`[data-testid='${id}']`); if (!element) throw new Error(`missing ${id}`); return element; }
function submit() { return document.querySelector<HTMLButtonElement>("[data-testid='holding-split-submit']")!; }
async function setInput(id: string, value: string) { const element = input(id), setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!; await act(async () => { setter.call(element, value); element.dispatchEvent(new Event("input", { bubbles: true })); element.dispatchEvent(new Event("change", { bubbles: true })); }); }
async function click() { await act(async () => { submit().click(); await Promise.resolve(); }); }

describe("HoldingActionDetail canonical corporate source review", () => {
  let container: HTMLDivElement, root: Root;
  beforeEach(() => {
    vi.resetAllMocks(); vi.mocked(fetchDividendLedgerReview).mockResolvedValue({ ledgerEntries: [], total: 0, aggregates: { totalExpectedCashAmount: {}, totalReceivedCashAmount: {}, openCount: 0, byMonth: {}, byTicker: {} } });
    vi.mocked(previewCorporateAction).mockResolvedValue(issued()); vi.mocked(submitCorporateAction).mockImplementation(async body => ({ ...body, id: "synthetic-posted-action" }));
    container = document.createElement("div"); document.body.appendChild(container); root = createRoot(container);
  });
  afterEach(() => { act(() => root.unmount()); container.remove(); });
  async function mount(holding = row) { await act(async () => { root.render(<HoldingActionDetail dict={getDictionary("en")} locale="en" marketCode="TW" row={holding} transactions={[]} allowAuthoring showCapitalReduction={false} />); }); await setInput("holding-split-date", "2026-01-10"); }
  async function sevenSix() { await setInput("holding-split-old-shares", "6"); await setInput("holding-split-new-shares", "7"); }
  it("[corporate legacy no effects]: one explicit click → canonical preview and original ratio/date posted with exact proof", async () => {
    await mount(); await click(); expect(previewCorporateAction).toHaveBeenCalledTimes(1);
    expect(submitCorporateAction).toHaveBeenCalledWith(expect.objectContaining({ accountId: "acc-1", ticker: "SYNTH", actionType: "SPLIT", numerator: 2, denominator: 1, actionDate: "2026-01-10" }), proof(issued()));
  });
  it("[corporate material review]: first click discloses changed costs → second explicit click posts once while pending submit is disabled", async () => {
    const preview = issued(true); vi.mocked(previewCorporateAction).mockResolvedValue(preview); let resolve!: (value: Awaited<ReturnType<typeof submitCorporateAction>>) => void;
    vi.mocked(submitCorporateAction).mockImplementation(() => new Promise(done => { resolve = done; }));
    await mount(); await sevenSix(); await click(); expect(submitCorporateAction).not.toHaveBeenCalled(); expect(document.body.textContent).toContain("synthetic-event-B"); expect(document.body.textContent).toContain("282.86");
    await click(); expect(submitCorporateAction).toHaveBeenCalledTimes(1); expect(submit()).toHaveProperty("disabled", true); await click(); expect(submitCorporateAction).toHaveBeenCalledTimes(1);
    expect(submitCorporateAction).toHaveBeenCalledWith(expect.objectContaining({ numerator: 7, denominator: 6 }), proof(preview));
    await act(async () => { resolve({ accountId: "acc-1", ticker: "SYNTH", actionType: "SPLIT", numerator: 7, denominator: 6, actionDate: "2026-01-10", id: "synthetic-posted-action" }); });
  });
  it("[corporate historical eligibility]: current one-share holding after reductions → historical seven-for-six reaches canonical review without fictional cash-in-lieu", async () => {
    const preview = issued(true); vi.mocked(previewCorporateAction).mockResolvedValue(preview);
    await mount({ ...row, quantity: 1, costBasisAmount: 340, averageCostPerShare: 340 });
    for (const metric of ["before", "after", "fractional"]) expect(document.querySelector(`[data-testid='holding-split-${metric}-quantity'] > p:last-child`)?.textContent).toBe("Awaiting dated preview");
    await sevenSix(); await click();
    expect(previewCorporateAction).toHaveBeenCalledWith(expect.objectContaining({ accountId: "acc-1", ticker: "SYNTH", numerator: 7, denominator: 6, actionDate: "2026-01-10" }));
    expect(vi.mocked(previewCorporateAction).mock.calls[0]![0].cashInLieuAmount).toBeUndefined();
    expect(vi.mocked(previewCorporateAction).mock.calls[0]![0].cashInLieuCurrency).toBeUndefined();
    expect(input("holding-split-cash-in-lieu").value).toBe("");
    expect(submitCorporateAction).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("282.86");
    for (const [metric, value] of [["before", "6"], ["after", "7"], ["fractional", "0"]]) expect(document.querySelector(`[data-testid='holding-split-${metric}-quantity'] > p:last-child`)?.textContent).toBe(value);
    expect(Array.from(document.querySelectorAll("[data-testid='holding-split-dated-preview-row'] td")).map(cell => cell.textContent)).toEqual(["Synthetic Holding", "6", "7", "0"]);
    await click();
    expect(submitCorporateAction).toHaveBeenCalledWith(expect.objectContaining({ numerator: 7, denominator: 6, actionDate: "2026-01-10" }), proof(preview));
  });
  it("[corporate edited date]: changing reviewed input → new canonical review without posting old proof", async () => {
    vi.mocked(previewCorporateAction).mockResolvedValueOnce(issued(true)).mockResolvedValueOnce(issued(true, "synthetic-revised-date"));
    await mount(); await sevenSix(); await click(); await setInput("holding-split-date", "2026-01-11"); await click();
    expect(previewCorporateAction).toHaveBeenCalledTimes(2); expect(submitCorporateAction).not.toHaveBeenCalled(); await click(); expect(submitCorporateAction).toHaveBeenCalledWith(expect.objectContaining({ actionDate: "2026-01-11" }), proof(issued(true, "synthetic-revised-date")));
  });
  it("[corporate stale response]: rejected exact proof refreshes review → no automatic second post, next click uses refreshed proof", async () => {
    const refreshed = issued(true, "synthetic-refreshed-proof"); vi.mocked(previewCorporateAction).mockResolvedValueOnce(issued(true)).mockResolvedValueOnce(refreshed); vi.mocked(submitCorporateAction).mockRejectedValueOnce(new ApiError("source changed", 409, "capital_reduction_preview_stale")).mockImplementationOnce(async body => ({ ...body, id: "synthetic-action" }));
    await mount(); await sevenSix(); await click(); await click(); expect(submitCorporateAction).toHaveBeenCalledTimes(1); expect(previewCorporateAction).toHaveBeenCalledTimes(2);
    await click(); expect(submitCorporateAction).toHaveBeenLastCalledWith(expect.objectContaining({ numerator: 7, denominator: 6 }), proof(refreshed));
  });
  it("[corporate ambiguous network response]: retry retains issued proof and exact input without requesting new identity", async () => {
    vi.mocked(previewCorporateAction).mockResolvedValue(issued(true)); vi.mocked(submitCorporateAction).mockRejectedValueOnce(new Error("synthetic response lost")).mockImplementationOnce(async body => ({ ...body, id: "synthetic-action" }));
    await mount(); await sevenSix(); await click(); await click(); await click(); expect(previewCorporateAction).toHaveBeenCalledTimes(1); expect(submitCorporateAction).toHaveBeenCalledTimes(2); expect(vi.mocked(submitCorporateAction).mock.calls[1]).toEqual(vi.mocked(submitCorporateAction).mock.calls[0]);
  });
  it("[corporate ratio/fraction guards]: zero denominator blocked locally and actual server fractional rejection → no post until explicit cash-in-lieu", async () => {
    await mount({ ...row, quantity: 5 }); await setInput("holding-split-old-shares", "0"); expect(submit().disabled).toBe(true); await click(); expect(previewCorporateAction).not.toHaveBeenCalled();
    vi.mocked(previewCorporateAction).mockRejectedValueOnce(new ApiError("Fractional shares require cash-in-lieu", 422, "position_action_fractional_cash_in_lieu_required"));
    await setInput("holding-split-old-shares", "2"); await setInput("holding-split-new-shares", "1"); await click();
    expect(previewCorporateAction).toHaveBeenCalledTimes(1); expect(submitCorporateAction).not.toHaveBeenCalled();
    expect(document.querySelector("[data-testid='holding-split-submit-error']")?.textContent).toContain("Fractional shares require cash-in-lieu");
    const resolved: CapitalReductionSourceMutationPreviewDto = { ...issued(), positionActionPreview: { accountId: "acc-1", ticker: "SYNTH", actionType: "SPLIT", beforeQuantity: 5, afterQuantity: 2, fractionalQuantity: 0.5, blocked: false, blockingReason: null } };
    vi.mocked(previewCorporateAction).mockResolvedValueOnce(resolved);
    await setInput("holding-split-cash-in-lieu", "5"); expect(submit().disabled).toBe(false); await click(); expect(submitCorporateAction).toHaveBeenCalledWith(expect.objectContaining({ numerator: 1, denominator: 2, cashInLieuAmount: 5, cashInLieuCurrency: "TWD" }), proof(resolved));
  });
});
