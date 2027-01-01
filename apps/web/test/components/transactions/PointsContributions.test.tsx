import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeAll, expect, it, vi } from "vitest";
import { getJson } from "../../../lib/api";
import { PointsContributions } from "../../../components/transactions/PointsContributions";

beforeAll(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});

vi.mock("../../../lib/api", () => ({ getJson: vi.fn() }));

it.each(["en", "zh-TW"] as const)("contribution report %s: open and page → keep totals separate and filter a program", async locale => {
  const node = document.createElement("div");
  document.body.appendChild(node);
  const root = createRoot(node);
  const read = vi.mocked(getJson).mockReset();
  const result = {
    offset: 0, limit: 20, total: 21,
    totals: [
      { currency: "TWD", amount: 9900, unallocatedAmount: 900, unknownAmount: 1000,
        programs: [{ program: "A", amount: 6000 }, { program: "B", amount: 2000 }] },
      { currency: "USD", amount: 0.1234, unallocatedAmount: 0, unknownAmount: 0, programs: [{ program: "C", amount: 0.1234 }] },
    ],
    items: [{ accountName: "Broker", ticker: "2330", marketCode: "TW", currency: "TWD", tradeDate: "2026-01-06",
      amount: 900, category: "UNALLOCATED", program: null }],
  };
  read.mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, offset: 20 }).mockResolvedValue({ ...result, items: [], total: 0, totals: [] });
  const click = async (id: string) => act(async () => { node.querySelector<HTMLButtonElement>('[data-testid="' + id + '"]')!.click(); });
  try {
    await act(async () => root.render(<PointsContributions accounts={[]} locale={locale} />));
    expect(read).not.toHaveBeenCalled();
    await click("points-report-toggle");
    expect(node.textContent).toContain(locale === "en" ? "Unknown program" : "未知計畫");
    expect(node.textContent).toContain(locale === "en" ? "Unallocated" : "未分配");
    expect(node.textContent).toContain("9,900");
    expect(node.textContent).toContain("0.1234");
    await click("points-report-next");
    expect(read.mock.calls[1]![0]).toContain("offset=20");
    expect(node.textContent).toContain("9,900");
    node.querySelector<HTMLInputElement>('input[name="program"]')!.value = "A";
    await click("points-report-apply");
    expect(read.mock.calls[2]![0]).toContain("program=A");
    expect(read.mock.calls[2]![0]).toContain("offset=0");
    expect(node.textContent).not.toContain("9,900");
  } finally { act(() => root.unmount()); node.remove(); }
});

it("portfolio change: unmount during read → discard the prior response and localize the new failure", async () => {
  const node = document.createElement("div");
  const root = createRoot(node);
  const read = vi.mocked(getJson).mockReset();
  let finish!: (value: unknown) => void;
  read.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce(new Error("private error"));
  const open = async () => act(async () => { node.querySelector<HTMLButtonElement>("button")!.click(); });
  try {
    await act(async () => root.render(<PointsContributions key="first" accounts={[]} locale="en" />));
    await open();
    await act(async () => root.render(<PointsContributions key="next" accounts={[]} locale="zh-TW" />));
    expect(read.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    await open();
    await act(async () => finish({ total: 0 }));
    expect(node.querySelector('[role="alert"]')?.textContent).toContain("無法載入點數投入");
    expect(node.textContent).not.toContain("private error");
  } finally { act(() => root.unmount()); }
});
