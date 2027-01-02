import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CapitalReductionTradePreviewDto } from "@vakwen/shared-types";
import type { Store } from "../../src/types/store.js";
import { buildApp } from "../../src/app.js";
import { createTransaction, type CreateTransactionInput } from "../../src/services/portfolio.js";
import { capitalReductionInput, postCapitalReduction } from "../helpers/capitalReductionFixtures.js";

const earlierBuy = { accountId: "acc-1", ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 1, priceCurrency: "TWD", tradeDate: "2026-01-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false } satisfies Omit<CreateTransactionInput, "id">;
type Channel = "ordinary" | "legacy AI";
function body(channel: Channel, change: Partial<typeof earlierBuy> = {}) {
  const trade = { ...earlierBuy, ...change };
  return channel === "ordinary" ? trade : { accountId: trade.accountId, proposals: [{ type: trade.type, ticker: trade.ticker, quantity: trade.quantity, unitPrice: trade.unitPrice, priceCurrency: trade.priceCurrency, tradeDate: trade.tradeDate, isDayTrade: trade.isDayTrade }] };
}
function proof(preview: CapitalReductionTradePreviewDto) {
  return { capitalReductionPreviewId: preview.previewId, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: preview.confirmationDigest };
}
function financialState(accounting: Store["accounting"]) {
  const { capitalReductions, ...facts } = accounting.facts;
  return { facts, projections: accounting.projections, actions: capitalReductions?.actions, replayAudits: capitalReductions?.replayAudits };
}

describe("capital reduction ordinary and legacy AI trade review binding", () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  beforeEach(async () => {
    app = await buildApp({ persistenceBackend: "memory" });
    await app.persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Trade Proof Stock" }]);
    const store = await app.persistence.loadStore("user-1");
    for (const profile of store.feeProfiles) { profile.boardCommissionRate = 0; profile.minimumCommissionAmount = 0; }
    createTransaction(store, "user-1", { ...earlierBuy, id: "synthetic-proof-original-six", quantity: 6, unitPrice: 100, tradeDate: "2026-01-02", type: "BUY" });
    await app.persistence.saveStore(store);
    const a = capitalReductionInput("acc-1", { confirmedWholeQuantity: 3 });
    a.announcement = { ...a.announcement, eventId: "synthetic-proof-A", officialReference: "synthetic-proof-source-A", ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
    const b = capitalReductionInput("acc-1", { confirmedWholeQuantity: 1 });
    b.announcement = { ...a.announcement, eventId: "synthetic-proof-B", officialReference: "synthetic-proof-source-B", reductionDate: "2026-03-01", suspensionStartDate: "2026-03-02", suspensionEndDate: "2026-03-05", exchangeRecordDate: "2026-03-04", conversionDate: "2026-03-06", scheduledPaymentDate: "2026-03-10" };
    await postCapitalReduction(app.persistence, a); await postCapitalReduction(app.persistence, b);
  });
  afterEach(async () => { vi.useRealTimers(); await app.close(); });
  async function preview(channel: Channel, change: Partial<typeof earlierBuy> = {}) {
    const response = await app.inject({ method: "POST", url: channel === "ordinary" ? "/portfolio/transactions/preview" : "/ai/transactions/preview", payload: body(channel, change) });
    expect(response.statusCode, response.body).toBe(200); return response.json<CapitalReductionTradePreviewDto>();
  }
  async function post(channel: Channel, extra: Record<string, unknown> = {}, change: Partial<typeof earlierBuy> = {}, key = "synthetic-proof-post") {
    return app.inject({ method: "POST", url: channel === "ordinary" ? "/portfolio/transactions" : "/ai/transactions/confirm", headers: { "idempotency-key": key }, payload: { ...body(channel, change), ...extra } });
  }
  it("legacy AI preview: supplied commission differs → show policy comparison", async () => {
    const payload = body("legacy AI") as { accountId: string; proposals: object[] };
    const response = await app.inject({ method: "POST", url: "/ai/transactions/preview",
      payload: { ...payload, proposals: [{ ...payload.proposals[0], commissionAmount: 1, taxAmount: 0 }] } });
    expect(response.json()).toMatchObject({ rows: [{ commissionAmount: 1, calculatedCommissionAmount: 0, commissionMismatch: true }] });
  });

  it("sale after two reductions: history → match the retained cost and proceeds", async () => {
    const result = await app.inject({ method: "POST", url: "/portfolio/transactions",
      headers: { "idempotency-key": "after-reductions" },
      payload: { ...earlierBuy, type: "SELL", unitPrice: 600, tradeDate: "2026-04-01" } });
    expect(result.statusCode, result.body).toBe(200);
    const history = (await app.inject({ method: "GET", url: "/transactions/history?type=SELL" })).json();
    expect(history.items[0].realizedPnlBreakdown).toMatchObject({ status: "available",
      preSaleOpenQuantity: 1, realizedPnlAmount: history.items[0].realizedPnlAmount });
  });

  it("legacy AI preview: resolve account and validate bindings → no full-store read", async () => {
    const load = vi.spyOn(app.persistence, "loadStore");
    await preview("legacy AI");
    expect(load).not.toHaveBeenCalled();
  });

  it("reserves a native trade instant while binding confirmation to the original timestamp input", async () => {
    const raw = { ...earlierBuy, tradeTimestamp: "2026-01-01T23:59:59.9999995Z" };
    const response = await app.inject({ method: "POST", url: "/portfolio/transactions/preview", payload: raw });
    expect(response.statusCode, response.body).toBe(200);
    const issued = response.json<CapitalReductionTradePreviewDto>();
    expect(issued.dependentCapitalReductions).toHaveLength(2);
    const ledger = await app.persistence.loadStore("user-1");
    const reserved = ledger.accounting.facts.capitalReductions!.tradePreviews!.find(row => row.preview.previewId === issued.previewId)!.trades[0]!;
    expect(reserved).toMatchObject({ tradeDate: "2026-01-01", tradeTimestamp: "2026-01-02T00:00:00.000Z" });
    const commit = (tradeTimestamp: string, key: string) => app.inject({
      method: "POST", url: "/portfolio/transactions", headers: { "idempotency-key": key },
      payload: { ...raw, tradeTimestamp, ...proof(issued) },
    });
    const changed = await commit("2026-01-01T23:59:59.9999996Z", "synthetic-rounded-same-instant");
    expect(changed.statusCode, changed.body).toBe(409);
    expect(financialState((await app.persistence.loadStore("user-1")).accounting)).toEqual(financialState(ledger.accounting));
    const posted = await commit(raw.tradeTimestamp, "synthetic-native-reservation");
    expect(posted.statusCode, posted.body).toBe(200);
    const after = await app.persistence.loadStore("user-1");
    expect(after.accounting.facts.tradeEvents.find(trade => trade.id === reserved.id)).toEqual(reserved);
    const invalid = structuredClone(after);
    invalid.accounting.facts.tradeEvents.find(trade => trade.id === reserved.id)!.tradeTimestamp = raw.tradeTimestamp;
    await expect(app.persistence.saveStore(invalid)).rejects.toMatchObject({ code: "accounting_timestamp_precision_required" });
    expect(financialState((await app.persistence.loadStore("user-1")).accounting)).toEqual(financialState(after.accounting));
    const retry = await commit(raw.tradeTimestamp, "synthetic-native-reservation");
    expect(retry.statusCode, retry.body).toBe(200);
    expect(financialState((await app.persistence.loadStore("user-1")).accounting)).toEqual(financialState(after.accounting));
  });

  for (const channel of ["ordinary", "legacy AI"] as const) {
    it(`[REVIEW-F02 ${channel}]: missing material review → reject with every financial source and projection unchanged`, async () => {
      const before = financialState((await app.persistence.loadStore("user-1")).accounting);
      const response = await post(channel); expect(response.statusCode, response.body).toBe(409); expect(response.json().error).toBe("capital_reduction_preview_required");
      expect(financialState((await app.persistence.loadStore("user-1")).accounting)).toEqual(before);
    });
    it.each(["dependency", "confirmation", "input", "source", "expiry", "revoked"])(`[REVIEW-F02 ${channel} %s]: invalid reviewed proof → no financial writes`, async fault => {
      const issued = await preview(channel); expect(issued.dependentCapitalReductions).toHaveLength(2);
      const submitted = proof(issued); let changed: Partial<typeof earlierBuy> = {};
      if (fault === "dependency") submitted.capitalReductionDependencyDigest = "0".repeat(64);
      if (fault === "confirmation") submitted.capitalReductionConfirmationDigest = "0".repeat(64);
      if (fault === "input") changed = { unitPrice: 2 };
      if (fault === "source") {
        const change = await post("ordinary", {}, { tradeDate: "2026-04-01", unitPrice: 2 }, "synthetic-unrelated-source-change"); expect(change.statusCode, change.body).toBe(200);
      }
      if (fault === "expiry") { vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.parse(issued.expiresAt) + 1); }
      if (fault === "revoked") {
        await app.persistence.resolveOrCreateUser("google", "synthetic-backup-admin", { email: "synthetic-backup-admin@example.test" }, { role: "admin" });
        await app.persistence.changeUserRole("user-1", "viewer", { actorUserId: "user-1" });
      }
      const before = financialState((await app.persistence.loadStore("user-1")).accounting);
      const response = await post(channel, submitted, changed);
      expect(response.statusCode, response.body).toBe(fault === "revoked" ? 403 : 409);
      expect(financialState((await app.persistence.loadStore("user-1")).accounting)).toEqual(before);
    });
    it(`[REVIEW-F02 ${channel}]: exact review → reserved trade, rational cent conservation and durable proof retry once`, async () => {
      const issued = await preview(channel), before = structuredClone(await app.persistence.loadStore("user-1"));
      const reserved = before.accounting.facts.capitalReductions!.tradePreviews!.find(row => row.preview.previewId === issued.previewId)!.trades;
      expect(reserved).toHaveLength(1); expect(reserved[0]).toMatchObject({ quantity: 1, unitPrice: 1, commissionAmount: 0, taxAmount: 0 });
      const first = await post(channel, proof(issued)); expect(first.statusCode, first.body).toBe(200);
      const after = structuredClone(await app.persistence.loadStore("user-1")), actions = after.accounting.facts.capitalReductions!.actions;
      expect(after.accounting.facts.tradeEvents.find(row => row.id === reserved[0]!.id)).toEqual(reserved[0]);
      expect(actions.find(row => row.eventId === "synthetic-proof-A")!.calculation).toMatchObject({ wholeCostAmount: 455.14, fractionalCostAmount: 75.86, grossRepaymentAmount: 70 });
      expect(actions.find(row => row.eventId === "synthetic-proof-B")!.calculation).toMatchObject({ wholeCostAmount: 283.43, fractionalCostAmount: 141.71, grossRepaymentAmount: 30 });
      const nextA = actions.find(row => row.eventId === "synthetic-proof-A")!.calculation, nextB = actions.find(row => row.eventId === "synthetic-proof-B")!.calculation;
      expect([nextA.grossRepaymentAmount, nextB.grossRepaymentAmount, nextA.fractionalCostAmount, nextB.wholeCostAmount, nextB.fractionalCostAmount].reduce((cents, amount) => cents + Math.round(amount * 100), 0)).toBe(60100);
      expect(actions.map(row => row.revisions)).toEqual(before.accounting.facts.capitalReductions!.actions.map(row => row.revisions));
      const retry = await post(channel, proof(issued)); expect(retry.statusCode, retry.body).toBe(200);
      const repeated = await app.persistence.loadStore("user-1");
      expect(repeated.accounting.facts.tradeEvents).toEqual(after.accounting.facts.tradeEvents);
      expect(repeated.accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits);
      expect(repeated.accounting.facts.capitalReductions!.actions.map(row => row.derivation)).toEqual(actions.map(row => row.derivation));
      expect(repeated.accounting.facts.capitalReductions!.actions.map(row => row.generation)).toEqual(actions.map(row => row.generation));
    });
    it(`[REVIEW-F02 ${channel} no dependency]: ordinary post remains valid, supplied mismatched proof is still rejected`, async () => {
      const change = { tradeDate: "2026-04-01", unitPrice: 10 };
      const issued = await preview(channel, change); expect(issued.dependentCapitalReductions).toEqual([]);
      const before = financialState((await app.persistence.loadStore("user-1")).accounting);
      const bad = await post(channel, { ...proof(issued), capitalReductionConfirmationDigest: "f".repeat(64) }, change);
      expect(bad.statusCode).toBe(409); expect(financialState((await app.persistence.loadStore("user-1")).accounting)).toEqual(before);
      const accepted = await post(channel, {}, change); expect(accepted.statusCode, accepted.body).toBe(200);
    });
  }
});
