import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { act } from "react";
import type { CapitalReductionSourceMutationPreviewDto, CapitalReductionDependentChangeDto, TradeConfirmationProofDto } from "@vakwen/shared-types";
import { ApiError } from "../../../lib/api";
import {
  useDividendPosting,
} from "../../../features/dividends/hooks/useDividendPosting";
import type { DividendPostingPayload, DividendPostingResult } from "../../../features/dividends/types";

const submitDividendPostingMock = vi.fn<(payload: DividendPostingPayload, proof?: TradeConfirmationProofDto) => Promise<DividendPostingResult>>();
const previewDividendPostingMock = vi.fn<(payload: DividendPostingPayload) => Promise<CapitalReductionSourceMutationPreviewDto>>();
const emptyPreview: CapitalReductionSourceMutationPreviewDto = { previewId: "synthetic-dividend-preview", dependentCapitalReductions: [], capitalReductionDependencyDigest: "a".repeat(64), confirmationDigest: "b".repeat(64), expiresAt: "2099-01-01T00:00:00Z" };
function materialPreview(id = "synthetic-material-preview"): CapitalReductionSourceMutationPreviewDto {
  const reconciliation = { outstandingRepaymentAmount: 30, cashAmount: 0, feeAmount: 0, fractionalRealizedAmount: 0, outstandingFractionFeeAmount: 0, outstandingFractionProceedsAmount: 0, fractionalStatus: "PENDING" as const, reconciled: false };
  const calculation = { theoreticalQuantity: "1.5", wholeQuantity: 1, fractionalQuantity: "0.5", grossRepaymentAmount: 30, remainingCostAmount: 510, wholeCostAmount: 340, fractionalCostAmount: 170, estimatedFractionAmount: 28, allocations: [] };
  const change: CapitalReductionDependentChangeDto = { actionId: "synthetic-dependent-B", accountId: "acc-1", ticker: "SYNTH", eventId: "synthetic-event-B", sourceRevision: 1, announcementVersion: 1, evidenceReferences: ["synthetic-delivery"], receiptIds: [], beforeDerivationRevision: 1, afterDerivationRevision: 2, beforeSourceDigest: "a".repeat(64), afterSourceDigest: "b".repeat(64), before: { calculation, reconciliation }, after: { calculation: { ...calculation, wholeCostAmount: 300, fractionalCostAmount: 150, remainingCostAmount: 450 }, reconciliation }, cashDeltaAmount: 0, feeDeltaAmount: 0, snapshotFromDate: "2026-03-06" };
  return { ...emptyPreview, previewId: id, dependentCapitalReductions: [change] };
}
function successfulPosting(): DividendPostingResult { return { dividendLedgerEntry: { id: "ledger-1", accountId: "acc-1", dividendEventId: "event-1", version: 1, reconciliationStatus: "open", sourceCompositionStatus: "provided" } }; }

vi.mock("../../../features/dividends/services/dividendService", () => ({
  submitDividendPosting: (payload: DividendPostingPayload, proof?: TradeConfirmationProofDto) => submitDividendPostingMock(payload, proof),
  previewDividendPosting: (payload: DividendPostingPayload) => previewDividendPostingMock(payload),
}));

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

const options = {
  versionConflictMessage: "This dividend was updated elsewhere — refresh to see latest.",
  stockEditNotAllowedMessage: "Only cash dividends can be edited in place.",
};

const payload: DividendPostingPayload = {
  dividendEventId: "event-1",
  accountId: "acc-1",
  receivedCashAmount: 120,
  receivedStockQuantity: 0,
  deductions: [],
  sourceCompositionStatus: "provided",
  sourceLines: [
    {
      sourceBucket: "DIVIDEND_INCOME",
      amount: 120,
      currencyCode: "TWD",
      source: "issuer_statement",
    },
  ],
};

let result!: ReturnType<typeof useDividendPosting>;

function Harness() {
  result = useDividendPosting(options);
  return null;
}

describe("useDividendPosting", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    submitDividendPostingMock.mockReset();
    previewDividendPostingMock.mockReset(); previewDividendPostingMock.mockResolvedValue(emptyPreview);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root.render(createElement(Harness));
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("returns the posting result on success", async () => {
    submitDividendPostingMock.mockResolvedValue({
      dividendLedgerEntry: {
        id: "ledger-1",
        accountId: "acc-1",
        dividendEventId: "event-1",
        version: 1,
        reconciliationStatus: "open",
        sourceCompositionStatus: "provided",
      },
    });

    await act(async () => {
      const response = await result.submit(payload);
      expect(response?.dividendLedgerEntry.id).toBe("ledger-1");
    });

    expect(previewDividendPostingMock).toHaveBeenCalledWith(payload);
    expect(submitDividendPostingMock).toHaveBeenCalledWith(payload, { capitalReductionPreviewId: emptyPreview.previewId, capitalReductionDependencyDigest: emptyPreview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: emptyPreview.confirmationDigest });
    expect(result.errorMessage).toBe("");
    expect(result.isSubmitting).toBe(false);
  });

  it("[dividend posting]: stale preview → explains recovery and waits for explicit resubmission", async () => {
    submitDividendPostingMock.mockRejectedValueOnce(new ApiError("changed", 409, "capital_reduction_preview_stale"))
      .mockResolvedValueOnce(successfulPosting());
    await act(async () => { expect(await result.submit(payload)).toBeNull(); });
    expect(result.errorMessage).toContain("Review the dividend");
    expect(submitDividendPostingMock).toHaveBeenCalledTimes(1);
    await act(async () => { expect(await result.submit(payload)).toEqual(successfulPosting()); });
    expect(previewDividendPostingMock).toHaveBeenCalledTimes(2);
  });

  it("maps version conflicts to the dedicated message", async () => {
    submitDividendPostingMock.mockRejectedValue(
      new ApiError("conflict", 409, "dividend_version_conflict"),
    );

    await act(async () => {
      const response = await result.submit(payload);
      expect(response).toBeNull();
    });

    expect(result.errorMessage).toBe(options.versionConflictMessage);
    expect(result.isSubmitting).toBe(false);
  });

  it("maps stock edit rejections to the dedicated message", async () => {
    submitDividendPostingMock.mockRejectedValue(
      new ApiError("unsupported", 422, "stock_dividend_in_place_edit_unsupported"),
    );

    await act(async () => {
      const response = await result.submit(payload);
      expect(response).toBeNull();
    });

    expect(result.errorMessage).toBe(options.stockEditNotAllowedMessage);
  });
  it("[material dividend]: first submit reviews exact effects → second explicit submit posts issued proof", async () => {
    const preview = materialPreview(); previewDividendPostingMock.mockResolvedValue(preview); submitDividendPostingMock.mockResolvedValue(successfulPosting());
    await act(async () => { expect(await result.submit(payload)).toBeNull(); });
    expect(submitDividendPostingMock).not.toHaveBeenCalled(); expect(result.capitalReductionPreview).toEqual(preview); expect(result.message).toContain("Review");
    await act(async () => { expect((await result.submit(payload))?.dividendLedgerEntry.id).toBe("ledger-1"); });
    expect(previewDividendPostingMock).toHaveBeenCalledTimes(1); expect(submitDividendPostingMock).toHaveBeenCalledWith(payload, { capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest });
  });
  it("[ambiguous dividend response]: connection failure after reviewed post → retry uses same issued proof without another preview", async () => {
    const preview = materialPreview(); previewDividendPostingMock.mockResolvedValue(preview); submitDividendPostingMock.mockRejectedValueOnce(new Error("synthetic connection lost")).mockResolvedValueOnce(successfulPosting());
    await act(async () => { await result.submit(payload); }); await act(async () => { expect(await result.submit(payload)).toBeNull(); });
    expect(result.capitalReductionPreview).toEqual(preview);
    await act(async () => { expect((await result.submit(payload))?.dividendLedgerEntry.id).toBe("ledger-1"); });
    expect(previewDividendPostingMock).toHaveBeenCalledTimes(1); expect(submitDividendPostingMock).toHaveBeenCalledTimes(2); expect(submitDividendPostingMock.mock.calls[1]).toEqual(submitDividendPostingMock.mock.calls[0]);
  });
  it("[dividend source conflict]: rejected reviewed proof → refreshes effects without posting, another explicit submit uses refreshed proof", async () => {
    const first = materialPreview(), refreshed = { ...materialPreview("synthetic-refreshed-preview"), confirmationDigest: "c".repeat(64) };
    previewDividendPostingMock.mockResolvedValueOnce(first).mockResolvedValueOnce(refreshed); submitDividendPostingMock.mockRejectedValueOnce(new ApiError("changed", 409, "capital_reduction_preview_stale")).mockResolvedValueOnce(successfulPosting());
    await act(async () => { await result.submit(payload); }); await act(async () => { await result.submit(payload); });
    expect(submitDividendPostingMock).toHaveBeenCalledTimes(1); expect(result.capitalReductionPreview).toEqual(refreshed);
    expect(result.message).toContain("refreshed");
    expect(result.errorMessage).toBe("");
    await act(async () => { await result.submit(payload); }); expect(submitDividendPostingMock).toHaveBeenLastCalledWith(payload, { capitalReductionPreviewId: refreshed.previewId, capitalReductionDependencyDigest: refreshed.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: refreshed.confirmationDigest });
  });

});
