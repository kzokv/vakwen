import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapitalReductionSourceMutationPreviewDto, TradeConfirmationProofDto } from "@vakwen/shared-types";
import { buildApp } from "../../src/app.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { createDividendEvent, postDividend } from "../../src/services/dividends.js";
import type { Store } from "../../src/types/store.js";
import { seedSequentialCapitalReductionFixture } from "../helpers/capitalReductionFixtures.js";

type Kind = "stock create" | "stock update" | "position create";
const eventId = "synthetic-writer-stock-dividend";
function financial(store: Store) { const { capitalReductions, ...facts } = store.accounting.facts; return { facts, projections: store.accounting.projections, actions: capitalReductions?.actions.map(({ generation: _generation, ...source }) => source), replayAudits: capitalReductions?.replayAudits }; }
function proof(preview: CapitalReductionSourceMutationPreviewDto): TradeConfirmationProofDto { return { capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest }; }

describe("capital reduction HTTP source mutation review", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => { app = await buildApp({ persistenceBackend: "memory" }); });
  afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await app.close(); });
  async function arrange(kind: Kind) {
    const fixture = await seedSequentialCapitalReductionFixture(app.persistence, { beforeCapital: store => {
      createDividendEvent(store, { id: eventId, ticker: "SYNTH", marketCode: "TW", eventType: "STOCK", exDividendDate: "2026-01-09", paymentDate: "2026-01-10", cashDividendPerShare: 0, cashDividendCurrency: "TWD", stockDividendPerShare: 1 / 6, source: "synthetic" });
      if (kind === "stock update") postDividend(store, "user-1", { id: "synthetic-writer-original-stock", accountId: "acc-1", dividendEventId: eventId, receivedCashAmount: 0, receivedStockQuantity: 1, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" });
    } });
    const base = kind === "position create" ? { accountId: "acc-1", ticker: "SYNTH", actionType: "SPLIT", numerator: 7, denominator: 6, actionDate: "2026-01-10" }
      : { accountId: "acc-1", dividendEventId: eventId, receivedCashAmount: kind === "stock update" ? 1 : 0, receivedStockQuantity: kind === "stock update" ? 0 : 1, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure", ...(kind === "stock update" ? { dividendLedgerEntryId: "synthetic-writer-original-stock", expectedVersion: 1 } : {}) };
    const route = kind === "position create" ? "/corporate-actions" : "/portfolio/dividends/postings";
    return { fixture, base, route };
  }
  async function issued(route: string, base: object, headers: Record<string, string> = {}) {
    const response = await app.inject({ method: "POST", url: `${route}/preview`, headers, payload: base }); expect(response.statusCode, response.body).toBe(200);
    const preview = response.json<CapitalReductionSourceMutationPreviewDto>(); expect(preview.dependentCapitalReductions).toHaveLength(2); return preview;
  }
  async function submit(route: string, base: object, extra: object = {}, headers: Record<string, string> = {}) { return app.inject({ method: "POST", url: route, headers: { "idempotency-key": "synthetic-reviewed-source", ...headers }, payload: { ...base, ...extra } }); }
  for (const kind of ["stock create", "stock update", "position create"] as const) {
    it.each(["missing", "tampered", "changed input", "stale", "expiry", "revoked"])(`[writer ${kind} %s]: issued material effects are bound → denial leaves all financial facts and history unchanged`, async fault => {
      const { route, base } = await arrange(kind), preview = await issued(route, base);
      const submitted = proof(preview); let input: object = base;
      if (fault === "tampered") submitted.capitalReductionDependencyDigest = "0".repeat(64);
      if (fault === "changed input") input = kind === "position create" ? { ...base, numerator: 8 } : { ...base, receivedCashAmount: 2 };
      if (fault === "stale") { const store = await app.persistence.loadStore("user-1"); store.feeProfiles[0]!.name = "Synthetic edited after review"; await app.persistence.saveStore(store); }
      if (fault === "expiry") { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.parse(preview.expiresAt) + 1); }
      if (fault === "revoked") { await app.persistence.resolveOrCreateUser("google", "synthetic-source-backup-admin", { email: "synthetic-source-backup-admin@example.test" }, { role: "admin" }); await app.persistence.changeUserRole("user-1", "viewer", { actorUserId: "user-1" }); }
      const before = structuredClone(financial(await app.persistence.loadStore("user-1")));
      const response = await submit(route, input, fault === "missing" ? {} : submitted); expect(response.statusCode, response.body).toBe(fault === "revoked" ? 403 : 409);
      expect(financial(await app.persistence.loadStore("user-1"))).toEqual(before);
    });
    it(`[writer ${kind} exact]: reviewed source changes actual dependent costs → pinned B history, real origin and stable retry`, async () => {
      const { fixture, route, base } = await arrange(kind), before = structuredClone(await app.persistence.loadStore("user-1")), preview = await issued(route, base);
      if (kind === "position create") expect(preview.positionActionPreview).toEqual({ accountId: fixture.accountId, ticker: "SYNTH", actionType: "SPLIT", beforeQuantity: 6, afterQuantity: 7, fractionalQuantity: 0, blocked: false, blockingReason: null });
      const expected = kind === "stock update" ? { wholeCostAmount: 340, fractionalCostAmount: 170 } : { wholeCostAmount: 282.86, fractionalCostAmount: 141.43 };
      expect(preview.dependentCapitalReductions.find(change => change.actionId === fixture.actionB.id)!.after.calculation).toMatchObject(expected);
      const response = await submit(route, base, proof(preview)); expect(response.statusCode, response.body).toBe(200);
      const after = structuredClone(await app.persistence.loadStore("user-1")), nextB = after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!;
      expect(nextB.calculation).toMatchObject(expected); expect(nextB.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions);
      const audit = after.accounting.facts.capitalReductions!.replayAudits!.find(row => row.origin.operationId === preview.previewId)!;
      expect(audit).toBeDefined(); expect(audit.origin.kind).toBe(kind === "position create" ? "POSITION_ACTION" : "DIVIDEND_MUTATION");
      const retry = await submit(route, base, proof(preview)); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json()).toEqual(response.json());
      const repeated = await app.persistence.loadStore("user-1"); expect(repeated.accounting.facts.dividendLedgerEntries).toEqual(after.accounting.facts.dividendLedgerEntries); expect(repeated.accounting.facts.positionActions).toEqual(after.accounting.facts.positionActions); expect(repeated.accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits);
    });
  }
  it("[delegated source atomic audit]: audit publication fails after source staging → whole rollback, exact proof retry records actor and scoped impacts once", async () => {
    const { route, base } = await arrange("position create");
    const actor = await app.persistence.resolveOrCreateUser("google", "synthetic-source-delegate", { email: "synthetic-source-delegate@example.test" }, { role: "viewer" });
    const grant = await app.persistence.createShareGrant({ ownerUserId: "user-1", granteeUserId: actor.userId, auditInput: { actorUserId: "user-1" } }); await app.persistence.setShareCapabilities({ shareId: grant.id, capabilities: ["portfolio:mcp_read", "transaction:write"], grantedByUserId: "user-1" });
    const headers = { "x-user-id": actor.userId, "x-user-role": "viewer", "x-context-user-id": "user-1" }, preview = await issued(route, base, headers), before = structuredClone(financial(await app.persistence.loadStore("user-1")));
    const original = app.persistence.withTransactionWriteLock.bind(app.persistence); let fail = true;
    app.persistence.withTransactionWriteLock = (async (owner, execute) => original(owner, writer => execute({ ...writer, appendAuditLog: async input => { if (fail) { fail = false; throw new Error("synthetic delegated audit publication failure"); } return writer.appendAuditLog(input); } }))) as typeof app.persistence.withTransactionWriteLock;
    try { const failed = await submit(route, base, proof(preview), headers); expect(failed.statusCode, failed.body).toBe(500); expect(financial(await app.persistence.loadStore("user-1"))).toEqual(before); } finally { app.persistence.withTransactionWriteLock = original; }
    const posted = await submit(route, base, proof(preview), headers); expect(posted.statusCode, posted.body).toBe(200);
    const audit = await app.persistence.listAuditLog({ page: 1, limit: 100, actorUserId: actor.userId, targetUserId: "user-1", actions: ["delegated_portfolio_write"] });
    expect(audit.items).toHaveLength(1); expect(audit.items[0]!.metadata).toMatchObject({ delegatedByUserId: actor.userId, shareId: grant.id, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, dependentCapitalReductions: preview.dependentCapitalReductions });
  });
  it("[stock update reversal replacement]: later sale after paid stock → distinct stable reserved replacement/reversal identities and exact cost change", async () => {
    const { fixture, route, base } = await arrange("stock update");
    const sale = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-source-later-sale" }, payload: { accountId: fixture.accountId, ticker: "SYNTH", marketCode: "TW", type: "SELL", quantity: 1, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-04-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false } }); expect(sale.statusCode, sale.body).toBe(200);
    const before = structuredClone(await app.persistence.loadStore("user-1"));
    expect(before.accounting.facts.tradeEvents.find(trade => trade.id === sale.json().id)!.realizedPnlAmount).toBe(-182.86);
    const preview = await issued(route, base); expect(financial(await app.persistence.loadStore("user-1"))).toEqual(financial(before));
    expect(preview.dependentCapitalReductions.find(change => change.actionId === fixture.actionB.id)!.after.calculation).toMatchObject({ wholeCostAmount: 340, fractionalCostAmount: 170 });
    const response = await submit(route, base, proof(preview)); expect(response.statusCode, response.body).toBe(200);
    const after = structuredClone(await app.persistence.loadStore("user-1")), ledger = after.accounting.facts.dividendLedgerEntries;
    const original = ledger.find(row => row.id === "synthetic-writer-original-stock")!, reversal = ledger.find(row => row.reversalOfDividendLedgerEntryId === original.id)!, replacement = response.json().dividendLedgerEntry;
    expect(original).toBeDefined(); expect(reversal).toBeDefined(); expect(new Set([original.id, reversal.id, replacement.id]).size).toBe(3);
    expect(replacement).toMatchObject({ receivedStockQuantity: 0, receivedCashAmount: 1 });
    expect(after.accounting.facts.tradeEvents.find(trade => trade.id === sale.json().id)!.realizedPnlAmount).toBe(-240);
    expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions);
    const retry = await submit(route, base, proof(preview)); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json().dividendLedgerEntry.id).toBe(replacement.id);
    const repeated = await app.persistence.loadStore("user-1"); expect(repeated.accounting.facts.dividendLedgerEntries).toEqual(ledger); expect(repeated.accounting.facts.positionActions).toEqual(after.accounting.facts.positionActions); expect(repeated.accounting.facts.cashLedgerEntries).toEqual(after.accounting.facts.cashLedgerEntries); expect(repeated.accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits);
  });

  it.each(["commit", "fault"])("[Memory atomic visibility %s]: pause after staged source before delegated audit → public reads expose only complete prior state", async outcome => {
    const { fixture, route, base } = await arrange("position create");
    const actor = await app.persistence.resolveOrCreateUser("google", "synthetic-visibility-delegate", { email: "synthetic-visibility-delegate@example.test" }, { role: "viewer" });
    const grant = await app.persistence.createShareGrant({ ownerUserId: "user-1", granteeUserId: actor.userId, auditInput: { actorUserId: "user-1" } }); await app.persistence.setShareCapabilities({ shareId: grant.id, capabilities: ["portfolio:mcp_read", "transaction:write"], grantedByUserId: "user-1" });
    const headers = { "x-user-id": actor.userId, "x-user-role": "viewer", "x-context-user-id": "user-1" }, preview = await issued(route, base, headers);
    const otherOwner = await app.persistence.resolveOrCreateUser("google", "synthetic-independent-owner", { email: "synthetic-independent-owner@example.test" });
    await app.persistence.upsertInstruments(otherOwner.userId, [{ ticker: "SIDE", type: "STOCK", marketCode: "TW", name: "Synthetic Independent Owner" }]);
    const otherAccountId = (await app.persistence.loadStore(otherOwner.userId)).accounts[0]!.id;
    const baseline = structuredClone(await app.persistence.loadStore("user-1")), auditBefore = structuredClone(await app.persistence.listAuditLog({ page: 1, limit: 100, targetUserId: "user-1" })), revisionBefore = await app.persistence.getAccountAccountingRevision("user-1", fixture.accountId);
    const snapshotsBefore = await app.persistence.listHoldingSnapshots("user-1", { accountIds: [fixture.accountId], startDate: "2026-01-01", endDate: "2026-12-31", includeProvisional: true, limit: 1000, offset: 0 });
    let entered!: () => void, release!: () => void; const reached = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { release = done; });
    const original = app.persistence.withTransactionWriteLock.bind(app.persistence);
    app.persistence.withTransactionWriteLock = (async (owner, execute) => original(owner, writer => execute({ ...writer, appendAuditLog: async input => { entered(); await gate; if (outcome === "fault") throw new Error("synthetic interrupted staged audit"); return writer.appendAuditLog(input); } }))) as typeof app.persistence.withTransactionWriteLock;
    const posting = submit(route, base, proof(preview), headers);
    try {
      await Promise.race([reached, posting.then(response => { throw new Error(`source finished before audit gate: ${response.statusCode} ${response.body}`); })]);
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        const visible = await Promise.race([app.persistence.loadStore("user-1"), new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error("public read blocked by staged writer")), 2000); })]);
        expect(visible).toEqual(baseline);
      } finally { if (timeout) clearTimeout(timeout); }
      expect(await app.persistence.listAuditLog({ page: 1, limit: 100, targetUserId: "user-1" })).toEqual(auditBefore); expect(await app.persistence.getAccountAccountingRevision("user-1", fixture.accountId)).toBe(revisionBefore);
      const independent = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "x-user-id": otherOwner.userId, "x-user-role": "member", "idempotency-key": "synthetic-independent-owner-buy" }, payload: { accountId: otherAccountId, ticker: "SIDE", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 10, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false } }); expect(independent.statusCode, independent.body).toBe(200);
      await new Promise<void>(resolve => setImmediate(resolve));
      const independentState = structuredClone(await app.persistence.loadStore(otherOwner.userId)), independentRevision = await app.persistence.getAccountAccountingRevision(otherOwner.userId, otherAccountId);
      const independentSnapshots = await app.persistence.listHoldingSnapshots(otherOwner.userId, { accountIds: [otherAccountId], startDate: "2026-01-01", endDate: "2026-12-31", includeProvisional: true, limit: 1000, offset: 0 });
      release(); const response = await posting;
      if (outcome === "fault") {
        expect(response.statusCode, response.body).toBe(500); expect(await app.persistence.loadStore("user-1")).toEqual(baseline); expect(await app.persistence.listAuditLog({ page: 1, limit: 100, targetUserId: "user-1" })).toEqual(auditBefore); expect(await app.persistence.getAccountAccountingRevision("user-1", fixture.accountId)).toBe(revisionBefore);
        expect(await app.persistence.listHoldingSnapshots("user-1", { accountIds: [fixture.accountId], startDate: "2026-01-01", endDate: "2026-12-31", includeProvisional: true, limit: 1000, offset: 0 })).toEqual(snapshotsBefore);
      } else {
        expect(response.statusCode, response.body).toBe(200); const committed = await app.persistence.loadStore("user-1"); expect(committed.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.calculation).toMatchObject({ wholeCostAmount: 282.86, fractionalCostAmount: 141.43 }); expect((await app.persistence.listAuditLog({ page: 1, limit: 100, targetUserId: "user-1" })).items).toHaveLength(auditBefore.items.length + 1);
      }
      expect(await app.persistence.loadStore(otherOwner.userId)).toEqual(independentState); expect(await app.persistence.getAccountAccountingRevision(otherOwner.userId, otherAccountId)).toBe(independentRevision);
      expect(await app.persistence.listHoldingSnapshots(otherOwner.userId, { accountIds: [otherAccountId], startDate: "2026-01-01", endDate: "2026-12-31", includeProvisional: true, limit: 1000, offset: 0 })).toEqual(independentSnapshots);
    } finally { release(); await posting; app.persistence.withTransactionWriteLock = original; }
  });

  async function seedUnconverted() {
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Unconverted Source" }]);
    const store = await app.persistence.loadStore("user-1"); createTransaction(store, "user-1", { id: "synthetic-source-unconverted-buy", accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    createDividendEvent(store, { id: "synthetic-fresh-eligible-event", ticker: "SYNTH", marketCode: "TW", eventType: "STOCK", exDividendDate: "2026-01-10", paymentDate: "2026-01-20", cashDividendPerShare: 0, cashDividendCurrency: "TWD", stockDividendPerShare: 0.5, stockDistributionRatio: 0.5, stockDistributionRatioState: "authoritative", source: "synthetic" }); await app.persistence.saveStore(store);
  }
  it("[SOURCE-REVIEW-F01 fresh locked calculation]: earlier buy commits after outer calculation before owner lock → stored version uses current8 shares and expected4", async () => {
    await seedUnconverted(); const original = app.persistence.withTransactionWriteLock.bind(app.persistence);
    let entered!: () => void, release!: () => void; const reached = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { release = done; }); let armed = true;
    app.persistence.withTransactionWriteLock = (async (owner, execute) => { if (armed) { armed = false; entered(); await gate; } return original(owner, execute); }) as typeof app.persistence.withTransactionWriteLock;
    const posting = submit("/portfolio/dividends/postings", { accountId: "acc-1", dividendEventId: "synthetic-fresh-eligible-event", receivedCashAmount: 0, receivedStockQuantity: 3, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure", calculation: { method: "provider_ratio", acknowledgeHighRatio: true, acknowledgeDrift: true } });
    try {
      await Promise.race([reached, posting.then(response => { throw new Error(`source finished before outer-calculation gate: ${response.statusCode} ${response.body}`); })]);
      const laterBuy = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-fresh-eligible-second-buy" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 2, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-05", commissionAmount: 0, taxAmount: 0, isDayTrade: false } }); expect(laterBuy.statusCode, laterBuy.body).toBe(200);
      release(); const response = await posting; expect(response.statusCode, response.body).toBe(200);
      const store = await app.persistence.loadStore("user-1"), calculation = store.accounting.facts.dividendCalculationVersions.find(version => version.dividendEventId === "synthetic-fresh-eligible-event" && !version.supersededAt)!;
      expect(store.accounting.facts.tradeEvents.reduce((quantity, trade) => quantity + trade.quantity, 0)).toBe(8);
      expect(calculation).toMatchObject({ expectedWholeShares: 4 });
      expect(store.accounting.facts.dividendLedgerEntries.find(entry => entry.dividendEventId === "synthetic-fresh-eligible-event")).toMatchObject({ receivedStockQuantity: 3, expectedStockQuantity: 4, activeCalculationId: calculation.id });
    } finally { release(); await posting; app.persistence.withTransactionWriteLock = original; }
  });
  it.each(["SPLIT", "REVERSE_SPLIT"] as const)("[SOURCE-REVIEW-F02 %s exact response]: consumed proof after later legitimate source change → original full replay response and no repeated effects", async actionType => {
    await seedUnconverted(); const route = "/corporate-actions", base = { accountId: "acc-1", ticker: "SYNTH", actionType, numerator: actionType === "SPLIT" ? 2 : 1, denominator: actionType === "SPLIT" ? 1 : 2, actionDate: "2026-01-10" };
    const previewResponse = await app.inject({ method: "POST", url: `${route}/preview`, payload: base }); expect(previewResponse.statusCode, previewResponse.body).toBe(200); const preview = previewResponse.json<CapitalReductionSourceMutationPreviewDto>();
    const first = await submit(route, base, proof(preview)); expect(first.statusCode, first.body).toBe(200); expect(first.json().replaySummary).toBeDefined();
    const laterBuy = await app.inject({ method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": "synthetic-corporate-later-buy" }, payload: { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-20", commissionAmount: 0, taxAmount: 0, isDayTrade: false } }); expect(laterBuy.statusCode, laterBuy.body).toBe(200);
    const beforeRetry = structuredClone(financial(await app.persistence.loadStore("user-1"))), retry = await submit(route, base, proof(preview)); expect(retry.statusCode, retry.body).toBe(200); expect(retry.json()).toEqual(first.json()); expect(financial(await app.persistence.loadStore("user-1"))).toEqual(beforeRetry);
  });

  it("[source settings result binding]: settings change with empty capital dependency rows → old issued calculation proof rejects without writes", async () => {
    await seedUnconverted(); const store = await app.persistence.loadStore("user-1"), event = store.marketData.dividendEvents.find(row => row.id === "synthetic-fresh-eligible-event")!;
    Object.assign(event, { stockDistributionAmountRaw: 5, stockProviderValueUnit: "TWD_PER_SHARE", stockDistributionRatio: null, stockDistributionRatioState: "unresolved" }); await app.persistence.saveStore(store);
    const settings = await app.persistence.patchAccountMarketDividendSettings("user-1", { accountId: "acc-1", marketCode: "TW", fallbackParValue: "10", auditInput: { actorUserId: "user-1" } });
    const body = { accountId: "acc-1", dividendEventId: "synthetic-fresh-eligible-event", receivedCashAmount: 0, receivedStockQuantity: 3, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure", calculation: { method: "derived_from_par_value", acknowledgeHighRatio: true, acknowledgeDrift: true } };
    const response = await app.inject({ method: "POST", url: "/portfolio/dividends/postings/preview", payload: body }); expect(response.statusCode, response.body).toBe(200); const preview = response.json<CapitalReductionSourceMutationPreviewDto>(); expect(preview.dependentCapitalReductions).toEqual([]);
    await app.persistence.patchAccountMarketDividendSettings("user-1", { accountId: "acc-1", marketCode: "TW", fallbackParValue: "20", expectedVersion: settings.version, auditInput: { actorUserId: "user-1" } });
    const baseline = structuredClone(await app.persistence.loadStore("user-1")), currentSettings = await app.persistence.getAccountMarketDividendSettings("user-1", "acc-1", "TW");
    const denied = await submit("/portfolio/dividends/postings", body, proof(preview)); expect(denied.statusCode, denied.body).toBe(409); expect(await app.persistence.loadStore("user-1")).toEqual(baseline); expect(await app.persistence.getAccountMarketDividendSettings("user-1", "acc-1", "TW")).toEqual(currentSettings);
  });

});
