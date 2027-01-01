import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const mockFetchAiInboxBadge = vi.fn();
const mockFetchDraftBatches = vi.fn();
const mockFetchDraftBatch = vi.fn();

vi.mock("../../../features/ai-inbox/service", () => ({
  fetchAiInboxBadge: (...args: unknown[]) => mockFetchAiInboxBadge(...args),
  fetchDraftBatches: (...args: unknown[]) => mockFetchDraftBatches(...args),
  fetchDraftBatch: (...args: unknown[]) => mockFetchDraftBatch(...args),
  archiveDraftBatch: vi.fn(),
  confirmDraftRows: vi.fn(),
  deleteDraftBatch: vi.fn(),
  transitionDraftRows: vi.fn(),
  updateDraftRow: vi.fn(),
}));

vi.mock("../../../hooks/useEventStream", () => ({
  useEventStream: vi.fn(),
}));

import { updateDraftRow } from "../../../features/ai-inbox/service";
import { AiInboxPanel } from "../../../components/transactions/AiInboxPanel";
import { buildMockTransactionDraftWidgetData } from "../../../components/chatgpt/mockTransactionDraftWidgetData";

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

async function flushEffects() {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("AiInboxPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    const widget = buildMockTransactionDraftWidgetData();
    mockFetchAiInboxBadge.mockReset();
    mockFetchDraftBatches.mockReset();
    mockFetchDraftBatch.mockReset();
    mockFetchAiInboxBadge.mockResolvedValue({
      openBatchCount: 1,
      actionRequiredRowCount: 2,
      readyRowCount: 3,
      latestBatchId: widget.batch.id,
    });
    mockFetchDraftBatches.mockResolvedValue([
      {
        ...widget.batch,
        deepLinkUrl: widget.deepLinkUrl ?? "/transactions?tab=ai-inbox",
      },
    ]);
    mockFetchDraftBatch.mockResolvedValue({
      batch: {
        ...widget.batch,
        deepLinkUrl: widget.deepLinkUrl ?? "/transactions?tab=ai-inbox",
      },
      rows: widget.rows,
      unsupportedItems: widget.unsupportedItems,
      deepLinkUrl: widget.deepLinkUrl ?? "/transactions?tab=ai-inbox",
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("inbox: edit a purchase method → retain the row note and settlement date", async () => {
    const widget = buildMockTransactionDraftWidgetData();
    const row = { ...widget.rows[0], note: "First lot", settlementDate: "2026-01-08", purchaseMethod: "RECURRING" };
    mockFetchDraftBatch.mockResolvedValue({ ...widget, rows: [row] });
    await act(async () => root.render(<AiInboxPanel locale="en" />));
    await flushEffects();
    expect(container.textContent).toContain("First lot");
    expect(container.textContent).toContain("Recurring");
    const click = async (label: string) => {
      const button = Array.from(container.querySelectorAll("button")).find((entry) => entry.textContent?.includes(label));
      await act(async () => { button!.click(); });
    };
    await click("Edit row");
    const method = container.querySelector('[data-testid="tx-purchase-method"]') as HTMLSelectElement;
    method.value = "ONE_TIME";
    act(() => { method.dispatchEvent(new Event("change", { bubbles: true })); });
    await click("Save row");
    expect(updateDraftRow).toHaveBeenCalledWith(widget.batch.id, row.id, row.version,
      expect.objectContaining({ purchaseMethod: "ONE_TIME", settlementDate: "2026-01-08", note: "First lot" }));
  });

  it("surfaces connector provenance and deep-link handoff details for mcp batches", async () => {
    await act(async () => root.render(<AiInboxPanel locale="en" />));
    await flushEffects();

    expect(document.body.textContent).toContain("Connector provenance");
    expect(document.body.textContent).toContain("ChatGPT connector");
    expect(document.body.textContent).toContain("capped snippets");
    expect(document.body.textContent).toContain("Open deep link");
  });

  it("disables mutation controls for read-only shared-context permissions", async () => {
    await act(async () => root.render(
      <AiInboxPanel
        locale="en"
        permissions={{
          canReadAiDrafts: true,
          canManageAccounts: false,
          canManageSharing: false,
          canWriteTransactions: false,
          canWriteDividends: false,
          canCreateDrafts: false,
          canEditDrafts: false,
          canArchiveDrafts: false,
          canDeleteDrafts: false,
          hasAnyDelegatedWrite: false,
        }}
      />,
    ));
    await flushEffects();

    const buttonByText = (text: string) =>
      Array.from(document.querySelectorAll("button"))
        .find((button) => button.textContent?.includes(text)) as HTMLButtonElement | undefined;
    expect(buttonByText("Exclude")?.disabled).toBe(true);
    expect(buttonByText("Reinclude")?.disabled).toBe(true);
    expect(buttonByText("Reject")?.disabled).toBe(true);
    expect(buttonByText("Archive")?.disabled).toBe(true);
    expect(buttonByText("Delete")?.disabled).toBe(true);
    expect(buttonByText("Post selected")?.disabled).toBe(true);
    expect(buttonByText("Edit row")?.disabled).toBe(true);
    expect(
      Array.from(document.querySelectorAll("input[type='checkbox']"))
        .every((input) => (input as HTMLInputElement).disabled),
    ).toBe(true);
  });

  it("renders zh-TW AI Inbox copy when locale is explicit", async () => {
    await act(async () => root.render(<AiInboxPanel locale="zh-TW" />));
    await flushEffects();

    expect(document.body.textContent).toContain("草稿批次");
    expect(document.body.textContent).toContain("連接器來源");
    expect(document.body.textContent).toContain("開啟深層連結");
  });

  it("renders deleted posted-transaction lineage as a terminal localized status", async () => {
    const widget = buildMockTransactionDraftWidgetData();
    mockFetchDraftBatch.mockResolvedValue({
      batch: { ...widget.batch, deepLinkUrl: widget.deepLinkUrl ?? "/transactions?tab=ai-inbox" },
      rows: widget.rows.map((row, index) => index === 0 ? {
        ...row,
        state: "confirmed" as const,
        displayState: "posted_transaction_deleted" as const,
        statusCopy: "Posted transaction deleted",
        deletedPostedTransaction: {
          deletedAt: "2026-07-16T10:00:00.000Z",
          deletedByUserId: "user-1",
          mutationRunId: "run-1",
        },
      } : row),
      unsupportedItems: widget.unsupportedItems,
      deepLinkUrl: widget.deepLinkUrl ?? "/transactions?tab=ai-inbox",
    });

    await act(async () => root.render(<AiInboxPanel locale="zh-TW" />));
    await flushEffects();

    expect(document.body.textContent).toContain("已刪除已送出交易");
  });
});
