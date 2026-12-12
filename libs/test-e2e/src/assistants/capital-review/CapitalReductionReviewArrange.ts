import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import type { AccountCapitalReductionDto, CapitalReductionAnnouncementPreviewDto, CapitalReductionInputDto, CapitalReductionPreviewDto, CapitalReductionTradePreviewDto, PostedTransactionMutationPreviewDto } from "@vakwen/shared-types";
import { Step } from "@vakwen/test-framework/decorators";
import { BaseArrange } from "@vakwen/test-framework/mixins";
import { apiUrl } from "../../utils/url.js";
import type { CapitalReductionReviewPage } from "../../pages/capital-review/CapitalReductionReviewPage.js";
import type { CashComponent, FinancialRead, ReviewBatch, ReviewScene, ToolResult } from "./types.js";
export async function publicJson<T>(request: APIRequestContext, userId: string, path: string, method = "GET", data?: object, extraHeaders: Record<string, string> = {}): Promise<T> {
  const response = await request.fetch(apiUrl(path), { method, headers: { "x-user-id": userId, "idempotency-key": randomUUID(), ...extraHeaders }, ...(data === undefined ? {} : { data }) });
  if (!response.ok()) throw new Error(`${method} ${path}: ${response.status()} ${await response.text()}`);
  return response.json() as Promise<T>;
}
export function eventInput(ticker: string, event: "A" | "B"): CapitalReductionInputDto {
  const month = event === "A" ? "02" : "03";
  return { operation: "POST", accountId: "acc-1", ticker, confirmedWholeQuantity: event === "A" ? 3 : 1, evidenceReference: `${ticker}-delivery-${event}`, reason: "Synthetic sequential disclosure", repaymentReceipts: [],
    announcement: { eventId: `${ticker}-event-${event}`, version: 1, ticker, marketCode: "TW", venue: "TWSE", instrumentType: "STOCK", currency: "TWD", officialReference: `${ticker}-${event}`, sourceUrl: `https://example.test/${ticker}/${event}`, publishedDate: "2026-01-01", reductionDate: `2026-${month}-01`, suspensionStartDate: `2026-${month}-02`, suspensionEndDate: `2026-${month}-05`, exchangeRecordDate: `2026-${month}-04`, conversionDate: `2026-${month}-06`, scheduledPaymentDate: `2026-${month}-10`, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10", payoutRounding: "FLOOR", officialReferencePrice: "57.80", fractionReferencePrice: "56.70" } };
}
export async function financialRead(request: APIRequestContext, userId: string, ticker: string): Promise<FinancialRead> {
  const [list, holdings, trades, ledger] = await Promise.all([
    publicJson<{ actions: AccountCapitalReductionDto[] }>(request, userId, `/portfolio/capital-reductions?accountId=acc-1&ticker=${ticker}`),
    publicJson<Array<{ ticker: string; accountId: string; quantity: number; costBasisAmount: number }>>(request, userId, "/portfolio/holdings"),
    publicJson<Array<{ id: string; type: string; quantity: number; unitPrice: number; commissionAmount: number; taxAmount: number }>>(request, userId, `/portfolio/transactions?accountId=acc-1&ticker=${ticker}&limit=100`),
    publicJson<{ entries: CashComponent[] }>(request, userId, "/portfolio/cash-ledger?accountId=acc-1&limit=100"),
  ]);
  const a = list.actions.find(row => row.revisions.at(-1)?.input.announcement.officialReference === `${ticker}-A`);
  const b = list.actions.find(row => row.revisions.at(-1)?.input.announcement.officialReference === `${ticker}-B`);
  if (!a || !b) throw new Error("Expected both genuine sequential actions");
  const holding = holdings.find(row => row.accountId === "acc-1" && row.ticker === ticker);
  return { aWhole: a.calculation.wholeCostAmount, aFraction: a.calculation.fractionalCostAmount, aGross: a.calculation.grossRepaymentAmount, bWhole: b.calculation.wholeCostAmount, bFraction: b.calculation.fractionalCostAmount, bGross: b.calculation.grossRepaymentAmount, bReceivable: b.reconciliation.outstandingRepaymentAmount, bCash: b.reconciliation.cashAmount, bFee: b.reconciliation.feeAmount, bResult: b.reconciliation.fractionalRealizedAmount, quantity: holding?.quantity ?? 0, stockCost: holding?.costBasisAmount ?? 0, tradeCount: trades.length, acquisitionCost: trades.filter(row => row.type === "BUY").reduce((sum, row) => sum + row.quantity * row.unitPrice + row.commissionAmount + row.taxAmount, 0), commission: trades.filter(row => row.type === "BUY").reduce((sum, row) => sum + row.commissionAmount, 0), capitalCash: ledger.entries.filter(row => Boolean(row.relatedCapitalReductionId)).map(row => ({ id: row.id, entryType: row.entryType, entryDate: row.entryDate, amount: row.amount, currency: row.currency, ...(row.relatedCapitalReductionId ? { relatedCapitalReductionId: row.relatedCapitalReductionId } : {}), ...(row.sourceReference ? { sourceReference: row.sourceReference } : {}), ...(row.source ? { source: row.source } : {}) })) };
}
export class CapitalReductionReviewArrange extends BaseArrange {
  declare protected readonly _instance: CapitalReductionReviewPage;
  private mcp?: { authorization: string; session: string };
  readonly toolCalls: Array<{ name: string; args: Record<string, unknown>; result: ToolResult }> = [];
  private get uid(): string { if (!this.userId) throw new Error("Synthetic identity required"); return this.userId; }
  json<T>(path: string, method = "GET", data?: object, userId = this.uid, headers: Record<string, string> = {}): Promise<T> { return publicJson<T>(this.request, userId, path, method, data, headers); }
  @Step()
  async canonical(ticker: string, userId = this.uid): Promise<void> {
    await this.json("/__e2e/seed-instruments", "POST", { instruments: [{ ticker, name: "Synthetic Sequential Stock", instrumentType: "STOCK", marketCode: "TW", barsBackfillStatus: "ready" }] }, userId);
    await this.json("/__e2e/seed-daily-bars", "POST", { bars: [{ ticker, marketCode: "TW", barDate: "2026-01-30", open: 31, high: 31, low: 31, close: 31, volume: 1000 }, { ticker, marketCode: "TW", barDate: "2026-03-20", open: 60.25, high: 60.25, low: 60.25, close: 60.25, volume: 1000 }] }, userId);
  }
  @Step()
  async publishHistoryAnnouncement(ticker: string, version: number, suspensionStartDate: string): Promise<void> {
    const { accountId, announcement } = eventInput(ticker, "A");
    const preview = await this.json<CapitalReductionAnnouncementPreviewDto>(
      "/portfolio/capital-reductions/announcements/preview", "POST",
      { accountId, announcement: { ...announcement, version, suspensionStartDate }, reason: "Synthetic close evidence" },
    );
    if (preview.blockers.length) throw new Error(`Announcement blocked: ${JSON.stringify(preview.blockers)}`);
    const { previewId, fingerprint, confirmationDigest, confirmationSummary } = preview;
    await this.json("/portfolio/capital-reductions/announcements/confirm", "POST",
      { previewId, fingerprint, confirmationDigest, confirmationSummary, confirmed: true });
  }
  @Step()
  async postAction(input: CapitalReductionInputDto, userId = this.uid): Promise<AccountCapitalReductionDto> {
    const p = await this.json<CapitalReductionPreviewDto>("/portfolio/capital-reductions/preview", "POST", input, userId);
    if (p.blockers.length) throw new Error(`Synthetic action blocked: ${JSON.stringify(p.blockers)}`);
    return this.json("/portfolio/capital-reductions/confirm", "POST", { previewId: p.previewId, fingerprint: p.fingerprint, confirmationDigest: p.confirmationDigest, confirmationSummary: p.confirmationSummary, confirmed: true }, userId);
  }
  @Step()
  async postTrade(ticker: string, quantity: number, unitPrice: number, tradeDate: string, calculated = false, userId = this.uid): Promise<{ id: string }> {
    const data = { accountId: "acc-1", ticker, marketCode: "TW", type: "BUY", quantity, unitPrice, priceCurrency: "TWD", tradeDate, isDayTrade: false, ...(calculated ? {} : { commissionAmount: 0, taxAmount: 0 }) };
    const proof = await this.json<CapitalReductionTradePreviewDto>("/portfolio/transactions/preview", "POST", data, userId);
    return this.json("/portfolio/transactions", "POST", { ...data, capitalReductionPreviewId: proof.previewId, capitalReductionDependencyDigest: proof.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: proof.confirmationDigest }, userId);
  }
  @Step()
  async feeRate(rate: number): Promise<void> {
    const settings = await this.json<{ feeProfiles: Array<Record<string, unknown>> }>("/settings/fee-config");
    const profile = settings.feeProfiles.find(row => row.accountId === "acc-1") ?? settings.feeProfiles[0];
    if (!profile || typeof profile.id !== "string") throw new Error("Synthetic account fee profile required");
    const keys = ["name", "boardCommissionRate", "commissionDiscountPercent", "minimumCommissionAmount", "commissionCurrency", "commissionRoundingMode", "taxRoundingMode", "stockSellTaxRateBps", "stockDayTradeTaxRateBps", "etfSellTaxRateBps", "bondEtfSellTaxRateBps", "commissionChargeMode"];
    const body = Object.fromEntries(keys.map(key => [key, profile[key]]));
    await this.json(`/fee-profiles/${profile.id}`, "PATCH", { ...body, boardCommissionRate: rate, commissionDiscountPercent: 0, minimumCommissionAmount: 0, commissionRoundingMode: "ROUND" });
  }
  @Step()
  async seedPair(ticker: string, settled = false, calculated = false): Promise<ReviewScene> {
    await this.canonical(ticker); if (calculated) await this.feeRate(0);
    const trade = await this.postTrade(ticker, 6, 100, "2026-01-02", calculated);
    const A = await this.postAction(eventInput(ticker, "A"));
    const inputB = eventInput(ticker, "B");
    if (settled) inputB.fractionSettlement = { id: `${ticker}-B-fraction`, evidenceReference: `${ticker}-B-fraction-evidence`, receivedDate: "2026-03-12", grossAmount: 200, processingFeeAmount: 0, feeOffsetAmount: 0, cashAmount: 200, feeCashPaidAmount: 0 };
    const B = await this.postAction(inputB);
    const state = await financialRead(this.request, this.uid, ticker);
    return { ticker, A, B, originalTradeId: trade.id, capitalCash: state.capitalCash, settled };
  }
  @Step()
  async receiveTen(scene: ReviewScene): Promise<void> {
    const list = await this.json<{ actions: AccountCapitalReductionDto[] }>(`/portfolio/capital-reductions?accountId=acc-1&ticker=${scene.ticker}`);
    const b = list.actions.find(row => row.id === scene.B.id); if (!b) throw new Error("B disappeared");
    const prior = b.revisions.at(-1)!.input;
    await this.postAction({ ...prior, operation: "RECONCILE", actionId: b.id, expectedRevision: b.revision, reason: "Actual late receipt invalidates review", repaymentReceipts: [...prior.repaymentReceipts, { id: randomUUID(), evidenceReference: `${scene.ticker}-later-ten`, receivedDate: "2026-03-13", grossAmount: 10, cashAmount: 10, feeAmount: 0 }] });
  }
  @Step()
  async publishOtherOwner(ticker: string): Promise<string> {
    const owner = `${this.uid}-public-owner`;
    await this.json("/__e2e/reset", "POST", {}, owner); await this.canonical(ticker, owner);
    const input = eventInput(ticker, "B");
    const p = await this.json<CapitalReductionPreviewDto>("/portfolio/capital-reductions/announcements/preview", "POST", { accountId: "acc-1", announcement: input.announcement, reason: `${ticker}-PRIVATE-OWNER-REGISTRATION` }, owner);
    await this.json("/portfolio/capital-reductions/announcements/confirm", "POST", { previewId: p.previewId, fingerprint: p.fingerprint, confirmationDigest: p.confirmationDigest, confirmationSummary: p.confirmationSummary, confirmed: true }, owner);
    await this.canonical(ticker); return `${ticker}-PRIVATE-OWNER-REGISTRATION`;
  }
  @Step()
  async seedStockDividend(ticker: string): Promise<string> {
    // The existing six-share acquisition is the true eligibility source.
    // eligibleQuantity=0 prevents this seed route from inserting another BUY.
    const result = await this.json<{ dividendEvent: { id: string } }>("/__e2e/seed-dividend-event", "POST", {
      accountId: "acc-1", ticker, eventType: "CASH_AND_STOCK", exDividendDate: "2026-01-09", paymentDate: "2026-01-10",
      cashDividendPerShare: 1 / 6, cashDividendCurrency: "TWD", stockDividendPerShare: 0.5,
      stockDistributionAmountRaw: 0.5, stockProviderValueUnit: "RATIO", stockProviderSource: "synthetic-provider",
      stockDistributionRatio: 0.5, stockDistributionRatioState: "authoritative", eligibleQuantity: 0,
    });
    return result.dividendEvent.id;
  }
  @Step()
  async connectMcp(): Promise<void> {
    const fresh = await this.json<{ freshAuthToken: string }>("/admin/mcp/fresh-auth", "POST", {});
    await this.json("/admin/mcp/settings", "PATCH", { enabled: true, allowedProviders: { self_hosted: true }, allowedClientKinds: { generic_mcp: true }, groupToggles: { read: true, drafts: true, write: true }, bearerFallback: { enabled: true, allowedClientKinds: ["generic_mcp"], allowedToolGroups: ["read", "drafts", "write"] } }, this.uid, { "x-vakwen-fresh-auth-at": fresh.freshAuthToken });
    const connection = await this.json<{ bearerToken: string }>("/ai/connectors/bearer", "POST", { clientKind: "generic_mcp", displayName: "Synthetic real MCP browser host", scopes: ["portfolio:mcp_read", "transaction_draft:create", "transaction_draft:edit", "transaction:write"], lifetimeDays: 1 });
    const authorization = `Bearer ${connection.bearerToken}`;
    const response = await this.request.post(apiUrl("/mcp"), { headers: { authorization, accept: "application/json, text/event-stream" }, data: { jsonrpc: "2.0", id: randomUUID(), method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-browser-host", version: "1" } } } });
    if (!response.ok()) throw new Error(`Actual MCP initialization rejected: ${response.status()}`);
    const session = response.headers()["mcp-session-id"]; if (!session) throw new Error("MCP session header missing");
    this.mcp = { authorization, session };
  }
  @Step()
  async callMcp(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    if (!this.mcp) throw new Error("Actual authorized MCP grant required; mocked harness is not accepted");
    const response = await this.request.post(apiUrl("/mcp"), { headers: { authorization: this.mcp.authorization, "mcp-session-id": this.mcp.session, accept: "application/json, text/event-stream" }, data: { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } } });
    if (!response.ok()) throw new Error(`Actual MCP tool transport rejected: ${response.status()}`);
    const raw = await response.text(); const json = raw.trim().startsWith("{") ? raw : raw.split("\n").find(line => line.startsWith("data: "))?.slice(6);
    if (!json) throw new Error("Actual MCP response contained no JSON result");
    const envelope = JSON.parse(json) as { result?: ToolResult; error?: { message: string } };
    if (envelope.error || !envelope.result) throw new Error(envelope.error?.message ?? "MCP result missing");
    this.toolCalls.push({ name, args, result: envelope.result }); return envelope.result;
  }
  @Step()
  async createDraft(scene: ReviewScene): Promise<ReviewBatch> {
    await this.connectMcp();
    const candidate = (rowNumber: number, unitPrice: number, tradeDate: string) => ({ rowNumber, recordType: "trade", accountId: "acc-1", ticker: scene.ticker, marketCode: "TW", type: "BUY", quantity: 1, unitPrice, priceCurrency: "TWD", tradeDate, commissionAmount: 0, taxAmount: 0 });
    const created = await this.callMcp("create_transaction_draft_batch", { sourceLabel: `${scene.ticker}-financial-review`, candidates: [candidate(1, 200, "2026-01-03"), candidate(2, 60, "2026-03-20")] });
    if (created.isError) throw new Error("Real connector did not authorize draft creation; capability gap, not a browser pass");
    const value = created.structuredContent as { batch: { id: string } };
    return this.json(`/ai/transaction-drafts/${value.batch.id}`);
  }
  @Step()
  async editOriginal(scene: ReviewScene): Promise<void> {
    const p = await this.json<PostedTransactionMutationPreviewDto>("/portfolio/transactions/mutations/update-preview", "POST", { reason: "Synthetic prior price correction", items: [{ transactionId: scene.originalTradeId, patch: { unitPrice: 110, feeOverrideMode: "preserve_recorded" } }] });
    await this.json(`/portfolio/transactions/mutations/previews/${p.previewId}/confirm`, "POST", { previewVersion: p.previewVersion, operation: p.operation, fingerprint: p.fingerprint, confirmationSummary: p.confirmationSummary, confirmationDigest: p.confirmationDigest });
  }
}
