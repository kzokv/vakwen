import type { Locator } from "@playwright/test";
import { BasePage, type TElementLocatorHelpers } from "@vakwen/test-framework/core";
import type { ObservedCall, ToolResult } from "../../assistants/capital-review/types.js";
interface Elements extends TElementLocatorHelpers {
  region: (id: string) => Locator;
  action: (reference: string) => Locator;
  audit: (reference: string) => Locator;
  dependent: (region: string, reference: string) => Locator;
  cells: (region: string, reference: string, label: string) => Locator;
  selectRow: (rowNumber: number) => Locator;
  postDraft: Locator;
  widgetPost: Locator;
  alert: Locator;
  deductionRemoveButtons: Locator;
}
export class CapitalReductionReviewPage extends BasePage<Elements> {
  inspection?: CapitalReductionReviewPage;
  private calls: ObservedCall[] = [];
  private pending: Promise<void>[] = [];
  private observing = false;
  protected initializeElements(): void {
    const region = (id: string) => id === "main" ? this.page.getByRole("main").last() : this.locate(id);
    const dependent = (id: string, reference: string) => region(id).getByTestId("capital-reduction-dependent-change").filter({ has: this.page.getByRole("heading", { name: new RegExp(` · ${reference}$`) }) });
    const action = (reference: string) => this.locate("capital-reduction-action").filter({ has: this.page.getByRole("heading", { name: new RegExp(` · ${reference}$`) }) });
    this._elements = {
      ...this.locatorHelpers(), region, dependent, action,
      audit: reference => action(reference).locator("details > summary").filter({ hasText: /Audit history|稽核歷史/ }).first(),
      cells: (id, reference, label) => dependent(id, reference).getByRole("row").filter({ has: this.page.getByRole("rowheader", { name: label, exact: true }) }).getByRole("cell"),
      selectRow: rowNumber => this.page.getByRole("checkbox", { name: new RegExp(`(?:Select draft row|選取.*) ${rowNumber}$`) }),
      postDraft: this.locate("ai-inbox-panel").getByRole("button", { name: /Post selected|Confirm posting with reviewed changes|確認入帳|入帳選取/i }),
      widgetPost: this.locate("chatgpt-widget-post-button"),
      alert: this.page.getByRole("alert"),
      deductionRemoveButtons: this.locate("dividend-posting-form").getByTestId(/^dividend-remove-deduction-/),
    };
  }
  observe(): void {
    if (this.observing) return;
    this.observing = true;
    this.page.on("response", response => {
      const path = new URL(response.url()).pathname;
      if (response.request().method() !== "POST" || !/\/portfolio\/transactions|\/ai\/transaction-drafts|\/portfolio\/dividends\/postings|^\/corporate-actions/.test(path)) return;
      const body = response.request().postDataJSON() as Record<string, unknown> | null;
      const call: ObservedCall = { path, status: response.status(), body: body ?? {} };
      this.calls.push(call);
      this.pending.push(response.json().then(value => { call.response = value as Record<string, unknown>; }).catch(() => undefined));
    });
  }
  async observed(): Promise<ObservedCall[]> { await Promise.all(this.pending); return this.calls; }
  async capture(path: string, region: string): Promise<void> {
    const disclosure = this.elements.region(region).getByTestId("capital-reduction-dependent-changes").first();
    await disclosure.scrollIntoViewIfNeeded();
    await this.page.screenshot({ path, fullPage: true });
    // App surfaces scroll inside the viewport; preserve the upper image and
    // capture cash/fees in the same unchanged review after scrolling its final row.
    await disclosure.getByRole("table").last().getByRole("row").last().scrollIntoViewIfNeeded();
    await this.page.screenshot({ path: path.replace(/\.png$/i, "-lower.png"), fullPage: true });
  }
  async overflow(region: string): Promise<number> {
    return this.elements.region(region).evaluate(node => node.scrollWidth - node.clientWidth);
  }
  async installHost(initial: ToolResult, forward: (name: string, args: Record<string, unknown>) => Promise<ToolResult>, locale: string): Promise<void> {
    await this.page.exposeBinding("__vakwenRealMcpTool", (_source, name: string, args: Record<string, unknown>) => forward(name, args));
    await this.page.addInitScript(({ payload, hostLocale }) => {
      type Host = Window & { __vakwenRealMcpTool?: (name: string, args: Record<string, unknown>) => Promise<unknown>; openai?: { toolOutput: unknown; toolResponseMetadata: unknown; locale: string; widgetState?: unknown; callTool: (name: string, args: Record<string, unknown>) => Promise<unknown>; setWidgetState: (state: unknown) => void; setOpenInAppUrl: (_input: unknown) => void; notifyIntrinsicHeight: () => void } };
      const host = window as Host;
      host.openai = {
        toolOutput: payload.structuredContent, toolResponseMetadata: payload._meta, locale: hostLocale,
        callTool: (name, args) => {
          if (!host.__vakwenRealMcpTool) throw new Error("Actual MCP host binding missing");
          return host.__vakwenRealMcpTool(name, args);
        },
        setWidgetState(state) { this.widgetState = state; }, setOpenInAppUrl() {}, notifyIntrinsicHeight() {},
      };
    }, { payload: initial, hostLocale: locale });
  }
  async ordinaryHoldingText(ticker: string): Promise<string> {
    return this.page.getByTestId(`holding-child-row-${ticker}-TW-acc-1`).textContent().then(value => value ?? "");
  }
  async pageText(): Promise<string> { return this.page.getByRole("main").first().innerText(); }
  async openInspection(url: string): Promise<void> { const page = await this.page.context().newPage(); await page.goto(url); this.inspection = new CapitalReductionReviewPage(page); }
  async closeInspection(): Promise<void> {
    if (!this.inspection) throw new Error("Mutation preview inspection is not open");
    await this.inspection.page.close();
    delete this.inspection;
    await this.page.bringToFront();
  }
}
