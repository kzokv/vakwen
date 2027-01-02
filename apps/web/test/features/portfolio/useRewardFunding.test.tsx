import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useRewardFunding } from "../../../features/portfolio/hooks/useRewardFunding";
import { clearContextCookie, writeContextCookie } from "../../../lib/context";
import { getJson } from "../../../lib/api";

vi.mock("../../../lib/api", () => ({ getJson: vi.fn() }));

function Access() {
  const { canFund, canCorrect } = useRewardFunding();
  return <output>{canFund ? "fund" : canCorrect ? "correct" : "off"}</output>;
}

it("portfolio switch: ignore stale owner responses → reflect pause and fail closed on refresh", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const enabled = { canFund: true, canCorrect: true };
  let release!: (value: typeof enabled) => void;
  const pending = new Promise<typeof enabled>(resolve => { release = resolve; });
  vi.mocked(getJson).mockResolvedValueOnce(enabled)
    .mockReturnValueOnce(pending)
    .mockResolvedValueOnce({ canFund: false, canCorrect: true })
    .mockRejectedValueOnce(new Error("unavailable"));
  try {
    await act(async () => root.render(<Access />));
    expect(container.textContent).toBe("fund");
    await act(async () => writeContextCookie("B"));
    expect(container.textContent).toBe("off");
    await act(async () => writeContextCookie("A"));
    expect(container.textContent).toBe("correct");
    await act(async () => release(enabled));
    expect(container.textContent).toBe("correct");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(container.textContent).toBe("off");
  } finally {
    act(() => root.unmount());
    clearContextCookie();
  }
});

it("overlapping refresh: a delayed grant cannot overwrite a newer revocation", async () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  let release!: () => void;
  vi.mocked(getJson).mockReturnValueOnce(new Promise(resolve => {
    release = () => resolve({ canFund: true, canCorrect: true });
  })).mockResolvedValueOnce({ canFund: false, canCorrect: false });
  try {
    await act(async () => root.render(<Access />));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await act(async () => release());
    expect(container.textContent).toBe("off");
  } finally {
    act(() => root.unmount());
  }
});
