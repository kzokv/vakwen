import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { McpTransactionDraftPostingPreviewDto } from "@vakwen/shared-types";
import { buildApp } from "../../src/app.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { createAiConnectorConnection } from "../../src/services/mcpConnectorLifecycle.js";
import { capitalReductionInput, postCapitalReduction } from "../helpers/capitalReductionFixtures.js";
import type { Store } from "../../src/types/store.js";

type Channel = "HTTP" | "MCP";
function financialState(store: Store) {
  const { capitalReductions, ...facts } = store.accounting.facts;
  return { facts, projections: store.accounting.projections, actions: capitalReductions?.actions, replayAudits: capitalReductions?.replayAudits };
}

describe("capital reduction selected draft review through public HTTP and MCP", () => {
  let app: Awaited<ReturnType<typeof buildApp>>, sessionId: string, headers: Record<string, string>;
  beforeEach(async () => {
    app = await buildApp({ persistenceBackend: "memory" }); await seedScope("SYNTH", "acc-1");
    await app.persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
    const connection = await createAiConnectorConnection(app, { userId: "user-1", provider: "chatgpt", displayName: "Synthetic Draft QA", scopes: ["portfolio:mcp_read", "transaction_draft:create", "transaction_draft:edit", "transaction:write"] }, { actorUserId: "user-1", ipAddress: "127.0.0.1" });
    headers = { authorization: `Bearer vakwen-dev.${Buffer.from(JSON.stringify({ userId: "user-1", connectionId: connection.id, clientId: "chatgpt" })).toString("base64url")}`, accept: "application/json, text/event-stream" };
    const initialized = await app.inject({ method: "POST", url: "/mcp", headers, payload: { jsonrpc: "2.0", id: "synthetic-draft-init", method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-draft-qa", version: "1" } } } });
    expect(initialized.statusCode).toBe(200); sessionId = String(initialized.headers["mcp-session-id"]);
  });
  afterEach(async () => { vi.restoreAllMocks(); await app.close(); });
  async function seedScope(ticker: string, accountId: string) {
    await app.persistence.upsertInstruments("user-1", [{ ticker, type: "STOCK", marketCode: "TW", name: `Synthetic ${ticker} Draft Stock` }]);
    const store = await app.persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: `synthetic-draft-original-${ticker}`, accountId, ticker, marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await app.persistence.saveStore(store);
    const a = capitalReductionInput(accountId, { ticker, confirmedWholeQuantity: 3 });
    a.announcement = { ...a.announcement, ticker, eventId: `synthetic-draft-${ticker}-A`, officialReference: `synthetic-draft-${ticker}-source-A`, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
    const b = capitalReductionInput(accountId, { ticker, confirmedWholeQuantity: 1 });
    b.announcement = { ...a.announcement, eventId: `synthetic-draft-${ticker}-B`, officialReference: `synthetic-draft-${ticker}-source-B`, reductionDate: "2026-03-01", suspensionStartDate: "2026-03-02", suspensionEndDate: "2026-03-05", exchangeRecordDate: "2026-03-04", conversionDate: "2026-03-06", scheduledPaymentDate: "2026-03-10" };
    await postCapitalReduction(app.persistence, a); await postCapitalReduction(app.persistence, b);
  }
  async function call<T>(name: string, args: Record<string, unknown>) {
    const response = await app.inject({ method: "POST", url: "/mcp", headers: { ...headers, "mcp-session-id": sessionId }, payload: { jsonrpc: "2.0", id: `synthetic-${name}`, method: "tools/call", params: { name, arguments: args } } });
    expect(response.statusCode, response.body).toBe(200);
    const line = response.body.trim().startsWith("{") ? response.body : response.body.split("\n").find(row => row.startsWith("data: "))!.slice(6);
    return JSON.parse(line) as { result?: { isError?: boolean; structuredContent: T }; error?: { message: string } };
  }
  function candidate(rowNumber: number, accountId = "acc-1", ticker = "SYNTH", quantity = 1, unitPrice = 1) {
    return { rowNumber, recordType: "trade", accountId, ticker, marketCode: "TW", type: "BUY", quantity, unitPrice, priceCurrency: "TWD", tradeDate: "2026-01-01", commissionAmount: 0, taxAmount: 0 };
  }
  async function batch(candidates = [candidate(1), { ...candidate(2, "acc-1", "SYNTH", 1, 2), tradeDate: "2026-04-01" }]) {
    const created = await call<{ batch: { id: string } }>("create_transaction_draft_batch", { sourceLabel: "Synthetic capital dependency review", candidates });
    expect(created.result?.isError, JSON.stringify(created)).not.toBe(true); expect(created.error).toBeUndefined();
    const aggregate = await app.persistence.getAiTransactionDraftBatch(created.result!.structuredContent.batch.id); expect(aggregate).not.toBeNull();
    expect(aggregate!.rows.every(row => row.state === "ready")).toBe(true); return aggregate!;
  }
  async function preview(channel: Channel, aggregate: Awaited<ReturnType<typeof batch>>, rowIds: string[]) {
    if (channel === "MCP") {
      const result = await call<McpTransactionDraftPostingPreviewDto>("get_transaction_draft_posting_preview", { batchId: aggregate.batch.id, expectedBatchVersion: aggregate.batch.version, rowIds });
      expect(result.result?.isError, JSON.stringify(result)).not.toBe(true); return result.result!.structuredContent;
    }
    const result = await app.inject({ method: "POST", url: `/ai/transaction-drafts/${aggregate.batch.id}/posting-preview`, payload: { expectedBatchVersion: aggregate.batch.version, rowIds } });
    expect(result.statusCode, result.body).toBe(200); return result.json<McpTransactionDraftPostingPreviewDto>();
  }
  async function post(channel: Channel, aggregate: Awaited<ReturnType<typeof batch>>, rowIds: string[], digest?: string) {
    const input = { batchId: aggregate.batch.id, expectedBatchVersion: aggregate.batch.version, expectedRowVersions: rowIds.map(rowId => ({ rowId, expectedVersion: aggregate.rows.find(row => row.id === rowId)!.version })), rowIds, idempotencyKey: `synthetic-reviewed-${aggregate.batch.id}`, ...(digest === undefined ? {} : { capitalReductionDependencyDigest: digest }) };
    if (channel === "MCP") { const result = await call<{ outcome: string }>("post_transaction_draft_rows", input); return { ok: !result.error && !result.result?.isError, content: result, statusCode: 200 }; }
    const { batchId, ...payload } = input;
    const result = await app.inject({ method: "POST", url: `/ai/transaction-drafts/${batchId}/confirm`, payload });
    return { ok: result.statusCode === 200, content: result.json() as unknown, statusCode: result.statusCode };
  }
  it("draft component: render accounts and posting preview → no full-store read", async () => {
    const aggregate = await batch();
    const load = vi.spyOn(app.persistence, "loadStore");
    const response = await call("get_transaction_draft_batch_component", { batchId: aggregate.batch.id });
    expect(response.result?.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.error).toBeUndefined();
    expect(load).not.toHaveBeenCalled();
  });

  it("trade previews: HTTP trade and selected MCP draft → each requests only its replay symbols", async () => {
    await app.persistence.upsertInstruments("user-1", [{ ticker: "OTHER", marketCode: "TW", type: "STOCK" }]);
    const aggregate = await batch([candidate(1), candidate(2, "acc-1", "OTHER")]);
    const loadOptions: unknown[] = [];
    const lock = app.persistence.withTransactionWriteLock.bind(app.persistence);
    vi.spyOn(app.persistence, "withTransactionWriteLock").mockImplementation((owner, execute) =>
      lock(owner, writer => execute({
        ...writer,
        loadStore: (id, options) => {
          loadOptions.push(options);
          return writer.loadStore(id, options);
        },
      })),
    );
    const response = await app.inject({
      method: "POST", url: "/portfolio/transactions/preview", payload: candidate(1),
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(loadOptions).toEqual([{ marketDataTickers: ["SYNTH"] }]);
    loadOptions.length = 0;
    await preview("MCP", aggregate, [aggregate.rows.find(row => row.ticker === "OTHER")!.id]);
    expect(loadOptions).toEqual([{ marketDataTickers: ["OTHER"] }]);
  });

  it("issued proofs: preview again over HTTP and MCP → exclude prior proofs from simulation and retain them for confirmation", async () => {
    const aggregate = await batch();
    const selected = [aggregate.rows[0]!.id];
    const http = () => app.inject({ method: "POST", url: "/portfolio/transactions/preview", payload: candidate(1) });
    const first = await http();
    expect(first.statusCode).toBe(200);
    const issued = await preview("MCP", aggregate, selected);
    const saves = vi.spyOn(MemoryPersistence.prototype, "saveStore");
    expect((await http()).statusCode).toBe(200);
    await preview("MCP", aggregate, selected);
    expect(saves.mock.calls.length).toBeGreaterThanOrEqual(2);
    for (const [store] of saves.mock.calls) {
      const facts = store.accounting.facts.capitalReductions;
      expect(facts?.tradePreviews).toBeUndefined();
      expect(facts?.draftPostingPreviews).toBeUndefined();
    }
    const persisted = (await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!;
    expect(persisted.tradePreviews?.map(r => r.preview.previewId)).toContain(first.json().previewId);
    expect(persisted.draftPostingPreviews?.map(r => r.digest)).toContain(issued.capitalReductionDependencyDigest);
  });

  for (const channel of ["HTTP", "MCP"] as const) {
    it.each(["missing", "tampered", "selection", "edited row", "source", "revoked"])(`[REVIEW-F02 draft ${channel} %s]: review binding/access drift → no source, cash, row confirmation or audit writes`, async fault => {
      let aggregate = await batch(); const selected = [aggregate.rows[0]!.id];
      const issued = await preview(channel, aggregate, selected); expect(issued.dependentCapitalReductions).toHaveLength(2); expect(issued.selectedRowIds).toEqual(selected);
      let digest = issued.capitalReductionDependencyDigest, rowIds = selected;
      if (fault === "missing") digest = undefined;
      if (fault === "tampered") digest = "f".repeat(64);
      if (fault === "selection") rowIds = [aggregate.rows[1]!.id];
      if (fault === "edited row") {
        const edited = await call("update_transaction_draft_rows", { batchId: aggregate.batch.id, rows: [{ rowId: selected[0], expectedVersion: aggregate.rows[0]!.version, patch: { unitPrice: 2 } }] });
        expect(edited.result?.isError, JSON.stringify(edited)).not.toBe(true); aggregate = (await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id))!;
      }
      if (fault === "source") {
        const changed = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-draft-source-change" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 5, priceCurrency: "TWD", tradeDate: "2026-04-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false } }); expect(changed.statusCode, changed.body).toBe(200);
      }
      if (fault === "revoked") {
        await app.persistence.resolveOrCreateUser("google", "synthetic-backup-admin", { email: "synthetic-backup-admin@example.test" }, { role: "admin" });
        await app.persistence.changeUserRole("user-1", "viewer", { actorUserId: "user-1" });
      }
      const before = financialState(await app.persistence.loadStore("user-1")), beforeBatch = structuredClone(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id));
      const result = await post(channel, aggregate, rowIds, digest); expect(result.ok, JSON.stringify(result.content)).toBe(false);
      expect(financialState(await app.persistence.loadStore("user-1"))).toEqual(before); expect(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id)).toEqual(beforeBatch);
    });
    it(`[REVIEW-F02 draft ${channel}]: exact selected preview → one immutable-source derivation and stable retry`, async () => {
      const aggregate = await batch(), selected = [aggregate.rows[0]!.id], issued = await preview(channel, aggregate, selected);
      const before = structuredClone(await app.persistence.loadStore("user-1"));
      const result = await post(channel, aggregate, selected, issued.capitalReductionDependencyDigest); expect(result.ok, JSON.stringify(result.content)).toBe(true);
      const after = structuredClone(await app.persistence.loadStore("user-1"));
      expect(after.accounting.facts.tradeEvents).toHaveLength(before.accounting.facts.tradeEvents.length + 1);
      expect(after.accounting.facts.capitalReductions!.actions.find(row => row.eventId.endsWith("-B"))!.calculation).toMatchObject({ wholeCostAmount: 283.43, fractionalCostAmount: 141.71 });
      expect(after.accounting.facts.capitalReductions!.actions.map(row => row.revisions)).toEqual(before.accounting.facts.capitalReductions!.actions.map(row => row.revisions));
      const saved = (await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id))!;
      expect(saved.rows.find(row => row.id === selected[0])!.state).toBe("confirmed"); expect(saved.rows.find(row => row.id !== selected[0])!.state).toBe("ready");
      expect(saved.events.filter(row => row.eventType === "rows_confirmed")).toHaveLength(1);
      expect(saved.events.find(row => row.eventType === "rows_confirmed")!.metadata).toMatchObject({ capitalReductionDependencyDigest: issued.capitalReductionDependencyDigest, dependentCapitalReductions: issued.dependentCapitalReductions });
      const retry = await post(channel, aggregate, selected, issued.capitalReductionDependencyDigest); expect(retry.ok, JSON.stringify(retry.content)).toBe(true);
      expect((await app.persistence.loadStore("user-1")).accounting.facts.tradeEvents).toEqual(after.accounting.facts.tradeEvents);
      expect((await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits);
      expect(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id)).toEqual(saved);
    });
  }
  it("[delegated real share draft]: selected owner context with current capabilities → reviewed source commits once with real share lineage", async () => {
    const delegate = await app.persistence.resolveOrCreateUser("google", "synthetic-capital-draft-delegate", { email: "synthetic-capital-draft-delegate@example.test", name: "Synthetic Draft Delegate" });
    const grant = await app.persistence.createShareGrant({ ownerUserId: "user-1", granteeUserId: delegate.userId, auditInput: { actorUserId: "user-1" } });
    const capabilities = ["portfolio:mcp_read", "transaction_draft:create", "transaction_draft:edit", "transaction:write"] as const;
    await app.persistence.setShareCapabilities({ shareId: grant.id, capabilities: [...capabilities], grantedByUserId: "user-1" });
    const connection = await createAiConnectorConnection(app, { userId: delegate.userId, provider: "chatgpt", displayName: "Synthetic Delegated Draft QA", scopes: [...capabilities] }, { actorUserId: delegate.userId, ipAddress: "127.0.0.1" });
    headers = { authorization: `Bearer vakwen-dev.${Buffer.from(JSON.stringify({ userId: delegate.userId, connectionId: connection.id, clientId: "chatgpt" })).toString("base64url")}`, accept: "application/json, text/event-stream" };
    const initialized = await app.inject({ method: "POST", url: "/mcp", headers, payload: { jsonrpc: "2.0", id: "synthetic-delegated-draft-init", method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-delegated-draft", version: "1" } } } });
    expect(initialized.statusCode, initialized.body).toBe(200); sessionId = String(initialized.headers["mcp-session-id"]);
    const contexts = await call<{ portfolios: Array<{ label: string; email: string | null; isSelf: boolean }> }>("list_portfolio_contexts", {});
    const owner = contexts.result!.structuredContent.portfolios.find(row => !row.isSelf); expect(owner).toBeDefined();
    const portfolio = { label: owner!.label, ...(owner!.email ? { email: owner!.email } : {}) };
    const created = await call<{ batch: { id: string } }>("create_transaction_draft_batch", { portfolio, sourceLabel: "Synthetic real-share capital review", candidates: [candidate(1)] });
    expect(created.result?.isError, JSON.stringify(created)).not.toBe(true);
    const aggregate = (await app.persistence.getAiTransactionDraftBatch(created.result!.structuredContent.batch.id))!, row = aggregate.rows[0]!;
    expect(aggregate.batch).toMatchObject({ ownerUserId: "user-1", createdByUserId: delegate.userId, shareId: grant.id, connectorConnectionId: connection.id }); expect(row.state).toBe("ready");
    async function review() {
      const result = await call<McpTransactionDraftPostingPreviewDto>("get_transaction_draft_posting_preview", { portfolio, batchId: aggregate.batch.id, expectedBatchVersion: aggregate.batch.version, rowIds: [row.id] });
      expect(result.result?.isError, JSON.stringify(result)).not.toBe(true); expect(result.result!.structuredContent.dependentCapitalReductions).toHaveLength(2); return result.result!.structuredContent;
    }
    const issued = await review();
    const confirmation = { portfolio, batchId: aggregate.batch.id, expectedBatchVersion: aggregate.batch.version, expectedRowVersions: [{ rowId: row.id, expectedVersion: row.version }], rowIds: [row.id], idempotencyKey: "synthetic-real-share-draft-post", capitalReductionDependencyDigest: issued.capitalReductionDependencyDigest };
    await app.persistence.setShareCapabilities({ shareId: grant.id, capabilities: capabilities.filter(capability => capability !== "transaction:write"), grantedByUserId: "user-1" });
    const deniedBefore = structuredClone(financialState(await app.persistence.loadStore("user-1")));
    const denied = await call<{ statusCode: number }>("post_transaction_draft_rows", confirmation);
    expect(denied.result?.isError).toBe(true); expect(denied.result!.structuredContent.statusCode).toBe(403);
    expect(financialState(await app.persistence.loadStore("user-1"))).toEqual(deniedBefore); expect(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id)).toEqual(aggregate);
    await app.persistence.setShareCapabilities({ shareId: grant.id, capabilities: [...capabilities], grantedByUserId: "user-1" });
    confirmation.capitalReductionDependencyDigest = (await review()).capitalReductionDependencyDigest;
    const before = structuredClone(await app.persistence.loadStore("user-1")), actorBefore = structuredClone(await app.persistence.loadStore(delegate.userId));
    const posted = await call<{ outcome: string; createdTransactionIds: string[] }>("post_transaction_draft_rows", confirmation);
    expect(posted.result?.isError, JSON.stringify(posted)).not.toBe(true); expect(posted.result!.structuredContent.outcome).toBe("posted");
    const after = await app.persistence.loadStore("user-1"), tradeId = posted.result!.structuredContent.createdTransactionIds[0]!;
    expect(after.accounting.facts.tradeEvents).toHaveLength(before.accounting.facts.tradeEvents.length + 1);
    expect(after.accounting.facts.cashLedgerEntries.filter(entry => entry.relatedTradeEventId === tradeId)).toEqual([expect.objectContaining({ amount: -1, source: "trade_settlement", relatedTradeEventId: tradeId })]);
    expect(after.accounting.facts.cashLedgerEntries.filter(entry => entry.relatedCapitalReductionId)).toEqual(before.accounting.facts.cashLedgerEntries.filter(entry => entry.relatedCapitalReductionId));
    expect(after.accounting.facts.capitalReductions!.actions.find(action => action.eventId.endsWith("-B"))!.calculation).toMatchObject({ wholeCostAmount: 283.43, fractionalCostAmount: 141.71 });
    expect(after.accounting.facts.capitalReductions!.actions.map(action => action.revisions)).toEqual(before.accounting.facts.capitalReductions!.actions.map(action => action.revisions));
    const saved = (await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id))!;
    expect(saved.batch.shareId).toBe(grant.id); expect(saved.rows[0]).toMatchObject({ state: "confirmed", confirmedByUserId: delegate.userId, confirmedTradeEventId: tradeId });
    expect(saved.events.filter(event => event.eventType === "rows_confirmed")).toEqual([expect.objectContaining({ ownerUserId: "user-1", actorUserId: delegate.userId, connectorConnectionId: connection.id, metadata: expect.objectContaining({ capitalReductionDependencyDigest: confirmation.capitalReductionDependencyDigest, dependentCapitalReductions: issued.dependentCapitalReductions }) })]);
    expect(await app.persistence.loadStore(delegate.userId)).toEqual(actorBefore);
    const retry = await call("post_transaction_draft_rows", confirmation); expect(retry).toEqual(posted);
    expect((await app.persistence.loadStore("user-1")).accounting.facts.tradeEvents).toEqual(after.accounting.facts.tradeEvents); expect((await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits); expect(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id)).toEqual(saved);
  });
  it.each(["success", "dependent conflict", "row persistence failure"])("[REVIEW-F02 multi-scope draft %s]: whole reviewed batch commits or rolls back across both scopes", async mode => {
    const other = await app.persistence.createAccount({ userId: "user-1", name: "Synthetic Second Draft Account", defaultCurrency: "TWD", accountType: "broker", auditInput: { actorUserId: "user-1" } });
    await seedScope("OTHER", other.account.id);
    const aggregate = await batch([candidate(1), candidate(2, other.account.id, "OTHER", mode === "dependent conflict" ? 2 : 1)]), rowIds = aggregate.rows.map(row => row.id);
    const before = financialState(await app.persistence.loadStore("user-1")), beforeBatch = structuredClone(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id));
    if (mode === "dependent conflict") {
      const result = await app.inject({ method: "POST", url: `/ai/transaction-drafts/${aggregate.batch.id}/posting-preview`, payload: { rowIds, expectedBatchVersion: aggregate.batch.version } });
      expect(result.statusCode, result.body).toBe(409); expect(result.body).toContain("capital_reduction_dependent_conflict");
    } else {
      const issued = await preview("HTTP", aggregate, rowIds); expect(issued.dependentCapitalReductions).toHaveLength(4);
      let writes = 0, faultReached = false;
      if (mode === "row persistence failure") {
        const original = MemoryPersistence.prototype.saveAiTransactionDraftRow;
        vi.spyOn(MemoryPersistence.prototype, "saveAiTransactionDraftRow").mockImplementation(async function (this: MemoryPersistence, input) {
          if (input.batchId === aggregate.batch.id && input.state === "confirmed" && ++writes === 2) { faultReached = true; throw new Error("synthetic second-scope row save failure"); }
          return original.call(this, input);
        });
      }
      const result = await post("HTTP", aggregate, rowIds, issued.capitalReductionDependencyDigest);
      expect(result.ok, JSON.stringify(result.content)).toBe(mode === "success");
      if (mode === "row persistence failure") { expect(writes).toBe(2); expect(faultReached).toBe(true); expect(result.statusCode).toBe(500); expect(result.content).toEqual({ error: "internal_error" }); }
    }
    if (mode === "success") {
      const store = await app.persistence.loadStore("user-1"); expect(store.accounting.facts.tradeEvents).toHaveLength(4);
      expect(store.accounting.facts.capitalReductions!.actions.filter(row => row.eventId.endsWith("-B")).every(row => row.calculation.wholeCostAmount === 283.43 && row.calculation.fractionalCostAmount === 141.71)).toBe(true);
      expect((await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id))!.rows.every(row => row.state === "confirmed")).toBe(true);
    } else {
      expect(financialState(await app.persistence.loadStore("user-1"))).toEqual(before); expect(await app.persistence.getAiTransactionDraftBatch(aggregate.batch.id)).toEqual(beforeBatch);
    }
  });
});
