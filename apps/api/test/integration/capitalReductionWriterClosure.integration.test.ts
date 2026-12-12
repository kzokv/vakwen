import { Buffer } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CapitalReductionSourceMutationPreviewDto, CapitalReductionTradePreviewDto, McpTransactionDraftPostingPreviewDto } from "@vakwen/shared-types";
import { buildApp } from "../../src/app.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { previewPostDividendReceipt } from "../../src/services/mcpDividends.js";
import type { McpRequestContext } from "../../src/mcp/types.js";
import { createAiConnectorConnection } from "../../src/services/mcpConnectorLifecycle.js";
import { createDividendEvent } from "../../src/services/dividends.js";
import { retryCapitalReductionGeneration } from "../../src/services/capitalReduction.js";
import { previewTradeDividendDeletion, confirmTradeDividendDeletion, previewAccountCutoffPurge, confirmAccountCutoffPurge } from "../../src/services/dividendDestructivePreview.js";
import { ownerContext, seedSequentialCapitalReductionFixture } from "../helpers/capitalReductionFixtures.js";
import type { Store } from "../../src/types/store.js";

function financial(store: Store) { const { capitalReductions, ...facts } = store.accounting.facts; return { facts, projections: store.accounting.projections, actions: capitalReductions?.actions.map(({ generation: _generation, ...source }) => source), audits: capitalReductions?.replayAudits }; }

describe("capital reduction complete writer contracts", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); });
  afterEach(async () => { await app.close(); });
  async function currentDividendRow(accountId: string, eventId: string) {
    const result = await app.persistence.listDividendReviewRows("user-1", { accountId, tickers: ["SYNTH"], fromPaymentDate: "2026-01-01", toPaymentDate: "2026-01-31", page: 1, limit: 100, sortBy: "paymentDate", sortOrder: "asc" });
    const row = result.rows.find(candidate => candidate.dividendEventId === eventId);
    expect(row).toMatchObject({ accountId, dividendEventId: eventId, eligibleQuantity: 6 });
    return row!.id;
  }
  async function addEarlierShare(late = false) {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence);
    const input = { accountId: fixture.accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 1, priceCurrency: "TWD", tradeDate: late ? "2026-04-01" : "2026-01-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false };
    const response = await app.inject({ method: "POST", url: "/portfolio/transactions/preview", payload: input }); expect(response.statusCode, response.body).toBe(200); const preview = response.json<CapitalReductionTradePreviewDto>();
    const payload = { ...input, capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest };
    const posted = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-writer-N" }, payload }); expect(posted.statusCode, posted.body).toBe(200);
    return { fixture, preview, payload, tradeId: posted.json().id as string };
  }
  it.each(["trade delete", "account cutoff"])("[destructive %s]: valid source removal → disclosed current roots match immutable audit and no phantom B revision", async operation => {
    const { fixture, tradeId } = await addEarlierShare(operation === "account cutoff"), before = structuredClone(await app.persistence.loadStore("user-1"));
    const preview = operation === "trade delete" ? await previewTradeDividendDeletion(app.persistence, { ownerUserId: "user-1", actorUserId: "user-1", tradeEventId: tradeId, reason: "Synthetic remove N" }) : await previewAccountCutoffPurge(app.persistence, { ownerUserId: "user-1", actorUserId: "user-1", accountId: fixture.accountId, cutoffDate: "2026-04-01", reason: "Synthetic cutoff removes only later N" });
    if (operation === "trade delete") expect(preview.dependentCapitalReductions.find(change => change.actionId === fixture.actionB.id)!.after.calculation).toMatchObject({ wholeCostAmount: 340, fractionalCostAmount: 170 });
    else expect(preview.dependentCapitalReductions).toEqual([]);
    const input = { ownerUserId: "user-1", actorUserId: "user-1", previewId: preview.preview.previewId, previewVersion: preview.preview.previewVersion, fingerprint: preview.preview.fingerprint };
    const confirmed = operation === "trade delete" ? await confirmTradeDividendDeletion(app.persistence, { ...input, tradeEventId: tradeId }) : await confirmAccountCutoffPurge(app.persistence, { ...input, accountId: fixture.accountId });
    expect(confirmed.capitalReductionDependencyDigest).toBe(preview.capitalReductionDependencyDigest); expect(confirmed.dependentCapitalReductions).toEqual(preview.dependentCapitalReductions);
    const after = await app.persistence.loadStore("user-1"); expect(after.accounting.facts.tradeEvents.some(trade => trade.id === tradeId)).toBe(false); expect(after.accounting.facts.tradeEvents.some(trade => trade.id === fixture.buyId)).toBe(true);
    expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions);
    const audit = await app.persistence.listAuditLog({ page: 1, limit: 50, actions: ["dividend_destructive_confirmed"] }); expect(audit.items).toHaveLength(1); expect(audit.items[0]!.metadata).toMatchObject({ capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, dependentCapitalReductions: preview.dependentCapitalReductions });
  });
  it.each(["saveStore", "saveAccountingStore", "first live save"])("[trusted %s]: changed source with old capital roots → explicit invariant rejection and unchanged live state", async writer => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence), before = structuredClone(await app.persistence.loadStore("user-1")), stale = structuredClone(before);
    stale.accounting.facts.tradeEvents.find(trade => trade.id === fixture.buyId)!.unitPrice = 110;
    if (writer === "first live save") {
      const fresh = new MemoryPersistence({ seedCatalog: false, seedDevBypassUser: false });
      try { await expect(fresh.saveStore(stale)).rejects.toMatchObject({ code: "capital_reduction_replay_required" }); } finally { await fresh.close(); }
    } else await expect(writer === "saveStore" ? app.persistence.saveStore(stale) : app.persistence.saveAccountingStore("user-1", stale.accounting)).rejects.toMatchObject({ code: "capital_reduction_replay_required" });
    expect(financial(await app.persistence.loadStore("user-1"))).toEqual(financial(before));
  });
  it("[trusted replay staging]: explicit ephemeral replay factory → canonical changed-source state commits without bypassing default live invariants", async () => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence), draft = structuredClone(await app.persistence.loadStore("user-1"));
    draft.accounting.facts.tradeEvents.find(trade => trade.id === fixture.buyId)!.unitPrice = 110;
    const staging = MemoryPersistence.forAccountingReplay();
    try {
      await staging.saveStore(draft);
      const { commitPositionReplay } = await import("../../src/services/replayPositionHistory.js");
      await commitPositionReplay(staging, "user-1", fixture.accountId, "SYNTH", { marketCode: "TW" });
      await app.persistence.saveStore(await staging.loadStore("user-1"));
      expect((await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.calculation).toMatchObject({ wholeCostAmount: 380, fractionalCostAmount: 190 });
    } finally { await staging.close(); }
  });
  it("[private consumed trade proof merge]: canonical public save omits new private collection → exact original proof retry retains source identity and audit/current state", async () => {
    const { fixture, preview, payload, tradeId } = await addEarlierShare(); await new Promise<void>(resolve => setImmediate(resolve)); await retryCapitalReductionGeneration(app.persistence, ownerContext(), fixture.actionA.id); await new Promise<void>(resolve => setImmediate(resolve));
    const before = structuredClone(await app.persistence.loadStore("user-1")), legacyShape = structuredClone(before);
    delete legacyShape.accounting.facts.capitalReductions!.tradePreviews;
    await app.persistence.saveStore(legacyShape);
    const merged = await app.persistence.loadStore("user-1"); expect(merged.accounting.facts.capitalReductions!.tradePreviews!.find(record => record.preview.previewId === preview.previewId)?.result?.[0]?.id).toBe(tradeId);
    const retry = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-writer-N" }, payload }); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json().id).toBe(tradeId);
    const repeated = await app.persistence.loadStore("user-1"); expect(repeated.accounting.facts.tradeEvents).toEqual(before.accounting.facts.tradeEvents); expect(repeated.accounting.facts.capitalReductions!.replayAudits).toEqual(before.accounting.facts.capitalReductions!.replayAudits); expect(repeated.accounting.facts.capitalReductions!.actions.map(action => action.generation)).toEqual(before.accounting.facts.capitalReductions!.actions.map(action => action.generation));
  });
  it("[MCP dividend actual tools]: preview exposes same dependent calculation → tampered confirmation denied, exact source and retry commit once", async () => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence, { beforeCapital: store => { createDividendEvent(store, { id: "synthetic-mcp-writer-stock", ticker: "SYNTH", marketCode: "TW", eventType: "STOCK", exDividendDate: "2026-01-09", paymentDate: "2026-01-10", cashDividendPerShare: 0, cashDividendCurrency: "TWD", stockDividendPerShare: 1 / 6, source: "synthetic" }); } });
    await app.persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
    const headers = { authorization: `Bearer vakwen-dev.${Buffer.from(JSON.stringify({ userId: "user-1", scopes: ["portfolio:mcp_read", "dividend:write"] })).toString("base64url")}`, accept: "application/json, text/event-stream" };
    const initialized = await app.inject({ method: "POST", url: "/mcp", headers, payload: { jsonrpc: "2.0", id: "synthetic-writer-init", method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-writer", version: "1" } } } }); expect(initialized.statusCode).toBe(200); const sessionId = String(initialized.headers["mcp-session-id"]);
    async function call<T>(name: string, args: object) { const response = await app.inject({ method: "POST", url: "/mcp", headers: { ...headers, "mcp-session-id": sessionId }, payload: { jsonrpc: "2.0", id: `synthetic-${name}`, method: "tools/call", params: { name, arguments: args } } }); expect(response.statusCode, response.body).toBe(200); return JSON.parse(response.body.trim().startsWith("{") ? response.body : response.body.split("\n").find(line => line.startsWith("data: "))!.slice(6)) as { result: { isError?: boolean; structuredContent: T } }; }
    const contexts = await call<{ portfolios: Array<{ isSelf: boolean; label: string; email?: string }> }>("list_portfolio_contexts", {}), self = contexts.result.structuredContent.portfolios.find(row => row.isSelf)!;
    const input = { portfolio: { label: self.label, ...(self.email ? { email: self.email } : {}) }, rowId: await currentDividendRow(fixture.accountId, "synthetic-mcp-writer-stock"), receivedCashAmount: 0, receivedStockQuantity: 1, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" };
    const issued = await call<CapitalReductionSourceMutationPreviewDto & { confirmationSummary: string }>("preview_post_dividend_receipt", input); expect(issued.result.isError, JSON.stringify(issued)).not.toBe(true); const preview = issued.result.structuredContent;
    expect(preview.dependentCapitalReductions.find(change => change.actionId === fixture.actionB.id)!.after.calculation).toMatchObject({ wholeCostAmount: 282.86, fractionalCostAmount: 141.43 });
    const before = structuredClone(financial(await app.persistence.loadStore("user-1"))), confirmed = { ...input, idempotencyKey: "synthetic-mcp-writer-post", confirmationSummary: preview.confirmationSummary, confirmationDigest: preview.confirmationDigest };
    const bad = await call("post_dividend_receipt", { ...confirmed, confirmationDigest: "0".repeat(64) }); expect(bad.result.isError).toBe(true); expect(financial(await app.persistence.loadStore("user-1"))).toEqual(before);
    const posted = await call<{ dividendLedgerEntryId: string }>("post_dividend_receipt", confirmed); expect(posted.result.isError, JSON.stringify(posted)).not.toBe(true);
    const amendmentInput = { portfolio: input.portfolio, rowId: posted.result.structuredContent.dividendLedgerEntryId, receivedCashAmount: 1, receivedStockQuantity: 0, deductions: [] };
    const amendmentPreview = await call<CapitalReductionSourceMutationPreviewDto & { confirmationSummary: string }>("preview_amend_dividend_receipt", amendmentInput); expect(amendmentPreview.result.isError, JSON.stringify(amendmentPreview)).not.toBe(true);
    const amended = await call("amend_dividend_receipt", { ...amendmentInput, idempotencyKey: "synthetic-mcp-writer-amend", confirmationSummary: amendmentPreview.result.structuredContent.confirmationSummary, confirmationDigest: amendmentPreview.result.structuredContent.confirmationDigest }); expect(amended.result.isError, JSON.stringify(amended)).not.toBe(true);
    await new Promise<void>(resolve => setImmediate(resolve)); await retryCapitalReductionGeneration(app.persistence, ownerContext(), fixture.actionA.id); await new Promise<void>(resolve => setImmediate(resolve));
    const afterAmendment = structuredClone(await app.persistence.loadStore("user-1")), retry = await call<{ dividendLedgerEntryId: string }>("post_dividend_receipt", confirmed); expect(retry.result.isError, JSON.stringify(retry)).not.toBe(true);
    expect(retry.result.structuredContent).toEqual(posted.result.structuredContent);
    const repeated = await app.persistence.loadStore("user-1"); expect(repeated.accounting.facts.dividendLedgerEntries).toEqual(afterAmendment.accounting.facts.dividendLedgerEntries); expect(repeated.accounting.facts.cashLedgerEntries).toEqual(afterAmendment.accounting.facts.cashLedgerEntries); expect(repeated.accounting.facts.capitalReductions!.replayAudits).toEqual(afterAmendment.accounting.facts.capitalReductions!.replayAudits); expect(repeated.accounting.facts.capitalReductions!.actions.map(action => action.generation)).toEqual(afterAmendment.accounting.facts.capitalReductions!.actions.map(action => action.generation));
  });
  it.each(["saveStore", "saveAccountingStoreWithAudit"])("[Memory live alias %s]: mutate public read then reject incomplete source save → exact durable state and audits remain detached baseline", async writer => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence);
    const baseline = structuredClone(await app.persistence.loadStore("user-1"));
    const baselineAudit = structuredClone(await app.persistence.listAuditLog({ page: 1, limit: 100 }));
    const publicRead = await app.persistence.loadStore("user-1");
    publicRead.accounting.facts.tradeEvents.find(trade => trade.id === fixture.buyId)!.unitPrice = 110;
    let rejected: unknown;
    try {
      if (writer === "saveStore") await app.persistence.saveStore(publicRead);
      else await app.persistence.saveAccountingStoreWithAudit("user-1", publicRead.accounting, { actorUserId: "user-1", targetUserId: "user-1", action: "dividend_destructive_confirmed", metadata: { syntheticAttempt: "incomplete capital source save" } });
    } catch (error) { rejected = error; }
    expect.soft(rejected).toMatchObject({ code: "capital_reduction_replay_required" });
    expect(await app.persistence.loadStore("user-1")).toEqual(baseline);
    expect(await app.persistence.listAuditLog({ page: 1, limit: 100 })).toEqual(baselineAudit);
  });

  it.each(["public store", "accounting getter", "trade getter", "accepted save input"])("[Memory detached %s]: later caller mutation of nested source/proof data → durable accepted state remains exact", async surface => {
    const { fixture } = await addEarlierShare(); await new Promise<void>(resolve => setImmediate(resolve)); await retryCapitalReductionGeneration(app.persistence, ownerContext(), fixture.actionA.id); await new Promise<void>(resolve => setImmediate(resolve));
    const accepted = await app.persistence.loadStore("user-1"); await app.persistence.saveStore(accepted);
    const baseline = structuredClone(await app.persistence.loadStore("user-1"));
    if (surface === "trade getter") { const trade = (await app.persistence.getTradeEvent("user-1", fixture.buyId))!; trade.unitPrice = 999; if (trade.feeSnapshot) trade.feeSnapshot.boardCommissionRate = 999; }
    else {
      const source = surface === "accepted save input" ? accepted.accounting : surface === "accounting getter" ? await app.persistence.loadAccountingStore("user-1") : (await app.persistence.loadStore("user-1")).accounting;
      source.facts.tradeEvents[0]!.unitPrice = 999; source.facts.cashLedgerEntries[0]!.amount = 999; source.facts.positionActions[0]!.quantity = 999;
      source.facts.capitalReductions!.actions[0]!.revisions[0]!.input.reason = "synthetic caller overwrite";
      source.facts.capitalReductions!.tradePreviews![0]!.preview.confirmationDigest = "0".repeat(64);
    }
    expect(await app.persistence.loadStore("user-1")).toEqual(baseline);
  });

  it.each(["source", "draft"])("[private consumed %s proof merge]: public canonical reconstruction omits optional cache → original retry and complete committed state survive", async kind => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence);
    async function postRoute(url: string, payload: object) { return app.inject({ method: "POST", url, payload }); }
    let retry!: () => ReturnType<typeof postRoute>; let firstBody: unknown; let collection: "sourceMutationPreviews" | "draftPostingPreviews";
    if (kind === "source") {
      const body = { accountId: fixture.accountId, ticker: "SYNTH", actionType: "SPLIT", numerator: 7, denominator: 6, actionDate: "2026-01-10" };
      const response = await app.inject({ method: "POST", url: "/corporate-actions/preview", payload: body }); expect(response.statusCode, response.body).toBe(200); const preview = response.json<CapitalReductionSourceMutationPreviewDto>();
      const payload = { ...body, capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest };
      retry = () => postRoute("/corporate-actions", payload); const first = await retry(); expect(first.statusCode, first.body).toBe(200); firstBody = first.json(); collection = "sourceMutationPreviews";
    } else {
      await app.persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
      const connection = await createAiConnectorConnection(app, { userId: "user-1", provider: "chatgpt", displayName: "Synthetic Merge Draft", scopes: ["portfolio:mcp_read", "transaction:write", "transaction_draft:create", "transaction_draft:edit"] }, { actorUserId: "user-1" });
      const headers = { authorization: `Bearer vakwen-dev.${Buffer.from(JSON.stringify({ userId: "user-1", connectionId: connection.id, clientId: "chatgpt" })).toString("base64url")}`, accept: "application/json, text/event-stream" };
      const initialized = await app.inject({ method: "POST", url: "/mcp", headers, payload: { jsonrpc: "2.0", id: "synthetic-merge-init", method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-merge", version: "1" } } } }); expect(initialized.statusCode).toBe(200);
      const created = await app.inject({ method: "POST", url: "/mcp", headers: { ...headers, "mcp-session-id": String(initialized.headers["mcp-session-id"]) }, payload: { jsonrpc: "2.0", id: "synthetic-merge-create", method: "tools/call", params: { name: "create_transaction_draft_batch", arguments: { candidates: [{ rowNumber: 1, recordType: "trade", accountId: fixture.accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 1, priceCurrency: "TWD", tradeDate: "2026-01-01", commissionAmount: 0, taxAmount: 0 }] } } } });
      const encoded = created.body.trim().startsWith("{") ? created.body : created.body.split("\n").find(line => line.startsWith("data: "))!.slice(6), result = JSON.parse(encoded) as { result: { isError?: boolean; structuredContent: { batch: { id: string } } } }; expect(result.result.isError, created.body).not.toBe(true);
      const aggregate = (await app.persistence.getAiTransactionDraftBatch(result.result.structuredContent.batch.id))!, row = aggregate.rows[0]!;
      const response = await app.inject({ method: "POST", url: `/ai/transaction-drafts/${aggregate.batch.id}/posting-preview`, payload: { rowIds: [row.id], expectedBatchVersion: aggregate.batch.version } }); expect(response.statusCode, response.body).toBe(200); const preview = response.json<McpTransactionDraftPostingPreviewDto>();
      const payload = { rowIds: [row.id], expectedBatchVersion: aggregate.batch.version, expectedRowVersions: [{ rowId: row.id, expectedVersion: row.version }], idempotencyKey: "synthetic-merge-draft-post", capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest };
      retry = () => postRoute(`/ai/transaction-drafts/${aggregate.batch.id}/confirm`, payload); const first = await retry(); expect(first.statusCode, first.body).toBe(200); firstBody = first.json(); collection = "draftPostingPreviews";
    }
    await new Promise<void>(resolve => setImmediate(resolve)); await retryCapitalReductionGeneration(app.persistence, ownerContext(), fixture.actionA.id); await new Promise<void>(resolve => setImmediate(resolve));
    const baseline = structuredClone(await app.persistence.loadStore("user-1")), legacyShape = structuredClone(baseline); delete legacyShape.accounting.facts.capitalReductions![collection]; await app.persistence.saveStore(legacyShape);
    expect((await app.persistence.loadStore("user-1")).accounting.facts.capitalReductions![collection]).toEqual(baseline.accounting.facts.capitalReductions![collection]);
    const repeated = await retry(); expect(repeated.statusCode, repeated.body).toBe(200); expect(repeated.json()).toEqual(firstBody);
    const final = await app.persistence.loadStore("user-1"); expect(final.accounting.facts.tradeEvents).toEqual(baseline.accounting.facts.tradeEvents); expect(final.accounting.facts.positionActions).toEqual(baseline.accounting.facts.positionActions); expect(final.accounting.facts.capitalReductions!.replayAudits).toEqual(baseline.accounting.facts.capitalReductions!.replayAudits); expect(final.accounting.facts.capitalReductions!.actions.map(action => action.generation)).toEqual(baseline.accounting.facts.capitalReductions!.actions.map(action => action.generation));
  });

  it("[MCP missing server callback]: trusted-looking scoped context without current request authorization →403 and no financial preview/source writes", async () => {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence, { beforeCapital: store => { createDividendEvent(store, { id: "synthetic-missing-callback-stock", ticker: "SYNTH", marketCode: "TW", eventType: "STOCK", exDividendDate: "2026-01-09", paymentDate: "2026-01-10", cashDividendPerShare: 0, cashDividendCurrency: "TWD", stockDividendPerShare: 1 / 6, source: "synthetic" }); } });
    const requestContext: McpRequestContext = { auth: { token: "synthetic-without-server-hook", clientId: "synthetic-fixture", sessionUserId: "user-1", connection: null, scopes: ["portfolio:mcp_read", "dividend:write"], toolToggles: {}, expiresAt: null, authMode: "dev_token" }, resolvedContext: { sessionUserId: "user-1", portfolioContextUserId: "user-1", shareId: null, shareCapabilities: [] }, requestId: "synthetic-no-hook", sourceIp: "127.0.0.1", userAgent: "synthetic-test", logger: app.log };
    const before = structuredClone(await app.persistence.loadStore("user-1"));
    await expect(previewPostDividendReceipt({ app, requestContext }, { rowId: await currentDividendRow(fixture.accountId, "synthetic-missing-callback-stock"), receivedCashAmount: 0, receivedStockQuantity: 1, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" })).rejects.toMatchObject({ statusCode: 403, code: "mcp_authorization_context_required" });
    expect(await app.persistence.loadStore("user-1")).toEqual(before);
  });

});
