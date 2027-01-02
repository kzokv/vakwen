import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { ChatGptTransactionDraftWidgetDto, McpTransactionDraftPostingPreviewDto, CapitalReductionDependentChangeDto } from "@vakwen/shared-types";
import { ChatGptTransactionDraftWidget } from "../../../components/chatgpt/ChatGptTransactionDraftWidget";
import { buildMockTransactionDraftWidgetData } from "../../../components/chatgpt/mockTransactionDraftWidgetData";

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
}

function buttonByText(text: string): HTMLButtonElement {
  const button = Array.from(document.querySelectorAll("button"))
    .find((candidate) => candidate.textContent?.includes(text));
  if (!button) throw new Error(`button not found: ${text}`);
  return button as HTMLButtonElement;
}

function controlByLabel(text: string): HTMLInputElement | HTMLTextAreaElement {
  const label = Array.from(document.querySelectorAll("label"))
    .find((candidate) => candidate.textContent?.includes(text));
  const control = label?.querySelector("input, textarea, select");
  if (!control) throw new Error(`control not found: ${text}`);
  return control as HTMLInputElement | HTMLTextAreaElement;
}

async function setControlValue(text: string, value: string) {
  const control = controlByLabel(text);
  const valueSetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), "value")?.set;
  await act(async () => {
    valueSetter?.call(control, value);
    control.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
}

function selectedPreview(initial: ChatGptTransactionDraftWidgetDto): McpTransactionDraftPostingPreviewDto {
  if (!initial.postingPreview) throw new Error("synthetic preview fixture missing");
  const rows = initial.rows.filter(row => initial.selectedRowIds.includes(row.id) && row.state === "ready").map(row => {
    const existing = initial.postingPreview!.rows.find(candidate => candidate.rowId === row.id);
    if (existing) return existing;
    const template = initial.postingPreview!.rows[0]!;
    const gross = row.quantity! * row.unitPrice!;
    return { ...template, rowId: row.id, rowNumber: row.rowNumber, accountId: row.accountId!, accountName: row.accountName!, ticker: row.ticker!, marketCode: row.marketCode!, type: row.type!, quantity: row.quantity!, unitPrice: row.unitPrice!, priceCurrency: row.priceCurrency!, tradeDate: row.tradeDate!, grossValueAmount: gross, commissionAmount: row.commissionAmount ?? 0, taxAmount: row.taxAmount ?? 0, netCashImpactAmount: row.type === "BUY" ? -gross - (row.commissionAmount ?? 0) - (row.taxAmount ?? 0) : gross - (row.commissionAmount ?? 0) - (row.taxAmount ?? 0), warnings: row.warnings.flatMap(warning => typeof warning === "object" && warning !== null && "message" in warning && typeof warning.message === "string" ? [warning.message] : []), suggestions: [] };
  });
  return { ...initial.postingPreview, selectedRowIds: rows.map(row => row.rowId), rows, dependentCapitalReductions: [] };
}
function dependentChange(): CapitalReductionDependentChangeDto {
  const reconciliation = { outstandingRepaymentAmount: 30, cashAmount: 0, feeAmount: 0, fractionalRealizedAmount: 0, outstandingFractionFeeAmount: 0, outstandingFractionProceedsAmount: 0, fractionalStatus: "PENDING" as const, reconciled: false };
  const calculation = { theoreticalQuantity: "1.5", wholeQuantity: 1, fractionalQuantity: "0.5", grossRepaymentAmount: 30, remainingCostAmount: 510, wholeCostAmount: 340, fractionalCostAmount: 170, estimatedFractionAmount: 28, allocations: [] };
  return { actionId: "synthetic-dependent-B", accountId: "tw-brokerage", ticker: "SYNTH", eventId: "synthetic-event-B", sourceRevision: 1, announcementVersion: 1, evidenceReferences: ["synthetic-delivery-B"], receiptIds: [], beforeDerivationRevision: 1, afterDerivationRevision: 2, beforeSourceDigest: "a".repeat(64), afterSourceDigest: "b".repeat(64), before: { calculation, reconciliation }, after: { calculation: { ...calculation, remainingCostAmount: 450, wholeCostAmount: 300, fractionalCostAmount: 150 }, reconciliation }, cashDeltaAmount: 0, feeDeltaAmount: 0, snapshotFromDate: "2026-03-06" };
}

describe("ChatGptTransactionDraftWidget", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    delete window.openai;
  });

  it("renders from the bridge and posts through app-visible low-level tools without direct API access", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    const posted: ChatGptTransactionDraftWidgetDto = {
      ...initial,
      batch: { ...initial.batch, version: initial.batch.version + 1 },
      rows: initial.rows.map((row) => initial.selectedRowIds.includes(row.id)
        ? {
            ...row,
            state: "confirmed",
            confirmedAt: "2026-05-27T11:00:00.000Z",
            confirmedTradeEventId: `txn-${row.id}`,
            version: row.version + 1,
          }
        : row),
      postingResult: {
        batchId: initial.batch.id,
        batchVersion: initial.batch.version + 1,
        postedRowIds: initial.selectedRowIds,
        createdTransactionIds: initial.selectedRowIds.map((rowId) => `txn-${rowId}`),
        remainingUnresolvedRowIds: ["row-3", "row-5"],
        requiresTypedConfirmation: false,
        typedConfirmationPhrase: null,
        grossValueAmount: 1_382_000,
        grossValueCurrency: "TWD",
        deepLinkUrl: initial.deepLinkUrl,
        auditEventIds: ["audit-1"],
      },
    };

    const canonical = selectedPreview(initial);
    const callTool = vi.fn()
      .mockResolvedValueOnce({ structuredContent: canonical })
      .mockResolvedValueOnce({ structuredContent: posted, _meta: { widget: posted, postResult: posted.postingResult } })
      .mockResolvedValueOnce({ structuredContent: posted, _meta: { widget: posted } });
    const setWidgetState = vi.fn();
    const setOpenInAppUrl = vi.fn();

    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "POST 3 TRADES" },
      callTool,
      setWidgetState,
      setOpenInAppUrl,
      notifyIntrinsicHeight: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(document.body.textContent).toContain("MCP Apps bridge only");
    expect(document.body.textContent).toContain("High-value confirmation");
    expect(setOpenInAppUrl).toHaveBeenCalledWith({ href: initial.deepLinkUrl });

    await act(async () => {
      buttonByText("Post selected").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flushEffects();

    expect(callTool).toHaveBeenNthCalledWith(1, initial.tools.previewPosting, { portfolioContextUserId: initial.batch.ownerUserId, batchId: initial.batch.id, rowIds: initial.selectedRowIds, expectedBatchVersion: initial.batch.version });
    expect(callTool).toHaveBeenCalledWith(
      "post_transaction_draft_rows",
      expect.objectContaining({
        portfolioContextUserId: initial.batch.ownerUserId,
        batchId: initial.batch.id,
        expectedBatchVersion: initial.batch.version,
        rowIds: initial.selectedRowIds,
      }),
    );
    expect(document.body.textContent).toContain("Latest posting result");
    expect(setWidgetState).toHaveBeenCalled();
  });

  it("keeps the widget in confirmation mode when the MCP post tool requires a phrase", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    initial.selectedRowIds = ["row-2"];
    initial.grossValueText = "USD 2.98K";
    const mcpConfirmationRequired = {
      outcome: "confirmation_required",
      batchId: initial.batch.id,
      batchVersion: initial.batch.version,
      postedRowIds: [],
      createdTransactionIds: [],
      remainingUnresolvedRowIds: [],
      confirmation: {
        selectedRowCount: 1,
        totalRowsRequested: 1,
        typedPhraseRequired: "POST 1 TRADES",
        typedPhraseSatisfied: false,
        grossValueTwd: 1_200_000,
      },
      deepLinkUrl: initial.deepLinkUrl,
      eventIds: [],
      rowErrors: [],
    };
    const callTool = vi.fn()
      .mockResolvedValueOnce({ structuredContent: selectedPreview(initial) })
      .mockResolvedValueOnce({ structuredContent: mcpConfirmationRequired })
      .mockResolvedValueOnce({ structuredContent: initial, _meta: { widget: initial } });

    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "" },
      callTool,
      setWidgetState: vi.fn(),
      notifyIntrinsicHeight: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    await act(async () => {
      buttonByText("Post selected").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flushEffects();

    expect(document.body.textContent).toContain("Confirmation required");
    expect(document.body.textContent).toContain("Type POST 1 TRADES before posting these rows.");
    expect(document.body.textContent).toContain("Typed confirmation required before posting.");
  });

  it("draft review: show purchase method, note and settlement beside the trade date", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    Object.assign(initial.rows[0], { purchaseMethod: "RECURRING", settlementDate: "2026-01-08", note: "First lot" });
    await act(async () => root.render(<ChatGptTransactionDraftWidget fallbackData={initial} />));
    await flushEffects();
    for (const text of ["Recurring", "First lot", "2026-01-08"]) {
      expect(document.body.textContent).toContain(text);
    }
  });

  it("widget: edit fees and clear snippet → send only changed fields", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    const callTool = vi.fn().mockResolvedValue({ structuredContent: initial, _meta: { widget: initial } });

    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "review", selectedRowIds: initial.selectedRowIds, editRowId: "row-3", confirmText: "" },
      callTool,
      setWidgetState: vi.fn(),
      notifyIntrinsicHeight: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    const select = document.querySelector("select") as HTMLSelectElement;
    const selectSetter = Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, "value")?.set;
    await act(async () => {
      selectSetter?.call(select, "USD Brokerage");
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await setControlValue("Commission", "0");
    await setControlValue("Tax", "0");
    await setControlValue("Note", "");
    await setControlValue("Source snippet", "");

    await act(async () => {
      buttonByText("Save row").dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await flushEffects();

    expect(callTool).toHaveBeenCalledWith("update_transaction_draft_rows", {
      portfolioContextUserId: initial.batch.ownerUserId,
      batchId: initial.batch.id,
      rows: [{
        rowId: "row-3",
        expectedVersion: 2,
        patch: {
          accountName: "USD Brokerage",
          commissionAmount: 0,
          sourceSnippet: null,
          taxAmount: 0,
        },
      }],
    });
  });

  it("renders account names and posting preview warnings", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(document.body.textContent).toContain("Cathay TW Brokerage");
    expect(document.body.textContent).toContain("Manual zero commission differs from calculated fee");
    expect(document.body.textContent).toContain("Post selected");
  });

  it("renders zh-TW widget chrome when locale is explicit", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "review", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget locale="zh-TW" />));
    await flushEffects();

    expect(document.body.textContent).toContain("Vakwen 交易草稿");
    expect(document.body.textContent).toContain("僅限 MCP Apps bridge");
    expect(document.body.textContent).toContain("在 Vakwen 開啟");
  });

  it("filters the server posting preview to the current ready selection", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: ["row-2"], editRowId: null, confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(document.querySelector('[data-testid="chatgpt-widget-preview-row-row-1"]')).toBeNull();
    expect(document.querySelector('[data-testid="chatgpt-widget-preview-row-row-2"]')).not.toBeNull();
    expect(document.body.textContent).not.toContain("Manual zero commission differs from calculated fee");
  });

  it("falls back to client preview rows when the server preview lacks the selected row", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: ["row-4"], editRowId: null, confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(document.querySelector('[data-testid="chatgpt-widget-preview-row-row-4"]')).not.toBeNull();
    expect(document.body.textContent).toContain("0050");
  });

  it("renders readable preview account names when the preview payload only carries account ids", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    if (!initial.postingPreview) throw new Error("posting preview missing in fixture");
    initial.postingPreview.rows = initial.postingPreview.rows.map((row) => ({
      ...row,
      accountName: row.rowId === "row-2" ? "" : row.accountName,
    }));
    initial.postingPreview.groups = initial.postingPreview.groups.map((group) => ({
      ...group,
      accountName: group.accountId === "us-brokerage" ? "" : group.accountName,
    }));

    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: ["row-2"], editRowId: null, confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(document.querySelector('[data-testid="chatgpt-widget-preview-row-row-2"]')?.textContent).toContain("USD Brokerage");
    expect(document.body.textContent).toContain("USD Brokerage");
  });

  it("prefills unresolved account edits from accountNameInput and shows row validation details", async () => {
    const initial = buildMockTransactionDraftWidgetData();

    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "review", selectedRowIds: initial.selectedRowIds, editRowId: "row-3", confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(controlByLabel("Account").value).toBe("AU Brokerage");
    expect(controlByLabel("Market").value).toBe("AU");
    expect(document.body.textContent).toContain("Validation details");
    expect(document.body.textContent).toContain("Account is ambiguous");
  });

  it("shows reconnect guidance when transaction:write has not been granted", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    initial.permissions = {
      ...initial.permissions,
      canPost: false,
      writeScopeGranted: false,
      requiresWriteReconsent: true,
    };

    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "" },
      notifyIntrinsicHeight: vi.fn(),
      setWidgetState: vi.fn(),
    };

    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();

    expect(document.body.textContent).toContain("Reconnect in ChatGPT and opt in during consent");
    expect(buttonByText("Post selected").disabled).toBe(true);
  });
  it("shared draft: refresh the owner on mount → drop stale funding on a portfolio switch", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    initial.mode = "post";
    initial.selectedRowIds = ["row-1"];
    initial.permissions.canFund = true;
    initial.batch.ownerUserId = "shared-owner";
    initial.rows[0]!.pointsFunding = { currency: "TWD", evidence: "USER_INSTRUCTION", cashAmount: 0 };
    const other = structuredClone(initial);
    other.batch.ownerUserId = "other-owner";
    other.batch.id = "other-batch";
    const callTool = vi.fn().mockResolvedValueOnce({ structuredContent: initial })
      .mockResolvedValueOnce({ structuredContent: { ...other, permissions: { ...other.permissions, canFund: false } } });
    window.openai = { toolOutput: initial, callTool };
    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();
    expect(callTool).toHaveBeenCalledWith(initial.tools.refresh, { batchId: initial.batch.id, portfolioContextUserId: "shared-owner" });
    expect(buttonByText("Post selected").disabled).toBe(false);
    window.openai.toolOutput = other;
    await act(async () => { window.dispatchEvent(new Event("openai:set_globals")); });
    await flushEffects();
    expect(callTool).toHaveBeenLastCalledWith(other.tools.refresh, { batchId: other.batch.id, portfolioContextUserId: "other-owner" });
    expect(buttonByText("Post selected").disabled).toBe(true);
  });

  it("[points draft]: funding revoked → retain payment and block posting", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    initial.selectedRowIds = ["row-1"];
    initial.permissions.canFund = false;
    initial.rows[0]!.pointsFunding = { currency: "TWD", evidence: "USER_INSTRUCTION", cashAmount: 0 };
    initial.mode = "post";
    await act(async () => root.render(<ChatGptTransactionDraftWidget fallbackData={initial} />));
    await flushEffects();
    expect(buttonByText("Post selected").disabled).toBe(true);
    expect(document.body.textContent).toContain("Reward funding is unavailable");
  });

  it("[points draft]: reviewed cash and contribution → second explicit review click posts the exact selected-row digest", async () => {
    const initial = buildMockTransactionDraftWidgetData(); initial.selectedRowIds = ["row-1"];
    const canonical = selectedPreview(initial); Object.assign(canonical.rows[0]!, {
      pointsFunding: { evidence: "BROKER_STATEMENT", currency: "TWD", cashAmount: 0 },
      netCashImpactAmount: 0, pointsRedemptionAmount: 1001.1234, bookedCostAmount: 1001.1234, sourceSnippet: "Reviewed payment excerpt",
    }); canonical.capitalReductionDependencyDigest = "d".repeat(64);
    const callTool = vi.fn().mockResolvedValueOnce({ structuredContent: canonical }).mockResolvedValue({ structuredContent: initial, _meta: { widget: initial } });
    window.openai = { toolOutput: initial, toolResponseMetadata: { widget: initial }, widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "POST 1 TRADES" }, callTool, setWidgetState: vi.fn(), notifyIntrinsicHeight: vi.fn() };
    await act(async () => root.render(<ChatGptTransactionDraftWidget />)); await flushEffects();
    await act(async () => { buttonByText("Post selected").click(); await Promise.resolve(); }); await flushEffects();
    expect(callTool).toHaveBeenCalledTimes(1); expect(callTool).toHaveBeenNthCalledWith(1, initial.tools.previewPosting, { portfolioContextUserId: initial.batch.ownerUserId, batchId: initial.batch.id, rowIds: ["row-1"], expectedBatchVersion: initial.batch.version });
    const review = document.querySelector('[aria-label="Review payments"]');
    expect(review?.textContent).toContain("1,001.1234");
    expect(review?.textContent).toContain("Points contribution");
    expect(review?.textContent).toContain("Reviewed payment excerpt");
    const postButton = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes("Confirm") && button.textContent?.toLowerCase().includes("post"));
    expect(postButton).toBeDefined();
    await act(async () => { postButton!.click(); await Promise.resolve(); }); await flushEffects();
    expect(callTool).toHaveBeenCalledWith(initial.tools.postRows, expect.objectContaining({ rowIds: ["row-1"], expectedRowVersions: [{ rowId: "row-1", expectedVersion: initial.rows[0]!.version }], capitalReductionDependencyDigest: canonical.capitalReductionDependencyDigest }));
  });
  it("[dependent draft]: canonical material preview → second explicit review click posts the exact selected-row digest", async () => {
    const initial = buildMockTransactionDraftWidgetData(); initial.selectedRowIds = ["row-1"];
    const canonical = selectedPreview(initial); canonical.dependentCapitalReductions = [dependentChange()]; canonical.capitalReductionDependencyDigest = "d".repeat(64);
    const callTool = vi.fn().mockResolvedValueOnce({ structuredContent: canonical }).mockResolvedValue({ structuredContent: initial, _meta: { widget: initial } });
    window.openai = { toolOutput: initial, toolResponseMetadata: { widget: initial }, widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "POST 1 TRADES" }, callTool, setWidgetState: vi.fn(), notifyIntrinsicHeight: vi.fn() };
    await act(async () => root.render(<ChatGptTransactionDraftWidget />)); await flushEffects();
    await act(async () => { buttonByText("Post selected").click(); await Promise.resolve(); }); await flushEffects();
    expect(callTool).toHaveBeenCalledTimes(1); expect(callTool).toHaveBeenNthCalledWith(1, initial.tools.previewPosting, { portfolioContextUserId: initial.batch.ownerUserId, batchId: initial.batch.id, rowIds: ["row-1"], expectedBatchVersion: initial.batch.version });
    expect(document.body.textContent).toContain("synthetic-event-B"); expect(document.body.textContent).toContain("340"); expect(document.body.textContent).toContain("300");
    const postButton = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes("Confirm") && button.textContent?.toLowerCase().includes("post"));
    expect(postButton).toBeDefined();
    await act(async () => { postButton!.click(); await Promise.resolve(); }); await flushEffects();
    expect(callTool).toHaveBeenCalledWith(initial.tools.postRows, expect.objectContaining({ rowIds: ["row-1"], expectedRowVersions: [{ rowId: "row-1", expectedVersion: initial.rows[0]!.version }], capitalReductionDependencyDigest: canonical.capitalReductionDependencyDigest }));
  });
  it("dependent draft posting: MCP rejects a stale proof → refresh and require another explicit confirmation", async () => {
    const initial = buildMockTransactionDraftWidgetData();
    initial.selectedRowIds = ["row-1"];
    const reviewed = {
      ...selectedPreview(initial),
      dependentCapitalReductions: [dependentChange()],
      capitalReductionDependencyDigest: "d".repeat(64),
    };
    const refreshed = { ...reviewed, capitalReductionDependencyDigest: "e".repeat(64) };
    const rejected = {
      isError: true,
      structuredContent: {
        code: "capital_reduction_confirmation_mismatch",
        statusCode: 409,
        message: "Review the exact dependent capital reduction effects before posting draft rows",
      },
    };
    const callTool = vi.fn()
      .mockResolvedValueOnce({ structuredContent: reviewed })
      .mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce({ structuredContent: refreshed })
      .mockResolvedValue({ structuredContent: initial, _meta: { widget: initial } });
    window.openai = {
      toolOutput: initial,
      toolResponseMetadata: { widget: initial },
      widgetState: { mode: "post", selectedRowIds: ["row-1"], editRowId: null, confirmText: "POST 1 TRADES" },
      callTool,
      setWidgetState: vi.fn(),
      notifyIntrinsicHeight: vi.fn(),
    };
    await act(async () => root.render(<ChatGptTransactionDraftWidget />));
    await flushEffects();
    await act(async () => buttonByText("Post selected").click());
    await flushEffects();
    await act(async () => buttonByText("Confirm posting with reviewed changes").click());
    await flushEffects();

    expect(callTool.mock.calls.map(([name]) => name)).toEqual([
      initial.tools.previewPosting, initial.tools.postRows, initial.tools.previewPosting,
    ]);
    expect(document.body.textContent).toContain("The posting preview was refreshed. Review it and confirm again.");
    expect(document.body.textContent).not.toContain("Selected rows posted.");
    await act(async () => buttonByText("Confirm posting with reviewed changes").click());
    await flushEffects();
    expect(callTool).toHaveBeenNthCalledWith(4, initial.tools.postRows, expect.objectContaining({
      rowIds: ["row-1"],
      capitalReductionDependencyDigest: refreshed.capitalReductionDependencyDigest,
    }));
  });

  it("[dependent draft selection]: canonical response for another selected row → rejects without posting", async () => {
    const initial = buildMockTransactionDraftWidgetData(); initial.selectedRowIds = ["row-2"];
    const canonical = selectedPreview(initial); canonical.selectedRowIds = ["row-1"];
    const callTool = vi.fn().mockResolvedValue({ structuredContent: canonical });
    window.openai = { toolOutput: initial, toolResponseMetadata: { widget: initial }, widgetState: { mode: "post", selectedRowIds: initial.selectedRowIds, editRowId: null, confirmText: "" }, callTool, setWidgetState: vi.fn(), notifyIntrinsicHeight: vi.fn() };
    await act(async () => root.render(<ChatGptTransactionDraftWidget />)); await flushEffects();
    await act(async () => { buttonByText("Post selected").click(); await Promise.resolve(); }); await flushEffects();
    expect(callTool).toHaveBeenCalledTimes(1); expect(document.body.textContent).toContain("preview");
    expect(callTool.mock.calls.some(([name]) => name === initial.tools.postRows)).toBe(false);
  });

});
