import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QuoteSnapshot } from "@vakwen/domain";
import type { CapitalReductionInputDto } from "@vakwen/shared-types";
import { PostgresPersistence } from "../../src/persistence/postgres.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { previewCapitalReduction, confirmCapitalReduction, previewCapitalReductionAnnouncement, confirmCapitalReductionAnnouncement, retryCapitalReductionGeneration } from "../../src/services/capitalReduction.js";
import { commitPositionReplay } from "../../src/services/replayPositionHistory.js";
import { buildCapitalReductionPortfolioSummary } from "../../src/services/capitalReductionReporting.js";
import { amendInput, capitalReductionInput, confirmation, ownerContext, postCapitalReduction, seedCapitalReductionHolding } from "../helpers/capitalReductionFixtures.js";

const databaseUrl = process.env.POSTGRES_TEST_DB_URL ?? process.env.DB_URL;
const redisUrl = process.env.POSTGRES_TEST_REDIS_URL ?? process.env.REDIS_URL;
if (process.env.RUN_POSTGRES_INTEGRATION === "1" && process.env.VAKWEN_MANAGED_CI_STACK !== "1") throw new Error("Use npm run test:integration:full:host or npm run test:integration:full:container");
const postgres = process.env.RUN_POSTGRES_INTEGRATION === "1" && databaseUrl && redisUrl ? describe : describe.skip;

postgres("capital reduction independent review real Postgres parity", () => {
  let persistence: PostgresPersistence, pool: Pool, accountId: string;
  beforeEach(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    await pool.query("DROP SCHEMA IF EXISTS market_data CASCADE"); await pool.query("DROP SCHEMA IF EXISTS public CASCADE"); await pool.query("CREATE SCHEMA public"); await pool.query("GRANT ALL ON SCHEMA public TO public");
    persistence = new PostgresPersistence({ databaseUrl: databaseUrl!, redisUrl: redisUrl! }); await persistence.init(); await persistence.ensureDevBypassUser();
    await persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Review Parity Stock" }]);
    accountId = (await persistence.loadStore("user-1")).accounts[0]!.id;
  });
  afterEach(async () => { await persistence?.close(); await pool?.end(); });
  function terms(event: "A" | "B", quantity: number): CapitalReductionInputDto {
    const input = capitalReductionInput(accountId, { confirmedWholeQuantity: quantity, evidenceReference: `synthetic-delivery-${event}` });
    input.announcement = { ...input.announcement, eventId: `synthetic-event-${event}`, officialReference: `synthetic-source-${event}`, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
    if (event === "B") input.announcement = { ...input.announcement, reductionDate: "2026-03-01", suspensionStartDate: "2026-03-02", suspensionEndDate: "2026-03-05", exchangeRecordDate: "2026-03-04", conversionDate: "2026-03-06", scheduledPaymentDate: "2026-03-10" };
    return input;
  }
  async function pair(settled = false) {
    const store = await persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-review-buy", accountId, ticker: "SYNTH", marketCode: "TW", quantity: 6, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", type: "BUY", commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    await persistence.saveStore(store);
    const inputA = terms("A", 3), inputB = terms("B", 1);
    const actionA = await postCapitalReduction(persistence, inputA);
    if (settled) inputB.fractionSettlement = { id: "synthetic-B-fraction", evidenceReference: "synthetic-B-fraction-proof", receivedDate: "2026-03-12", grossAmount: 200, processingFeeAmount: 0, feeOffsetAmount: 0, cashAmount: 200, feeCashPaidAmount: 0 };
    const actionB = await postCapitalReduction(persistence, inputB);
    expect(actionB.calculation).toMatchObject({ wholeCostAmount: 340, fractionalCostAmount: 170 });
    return { inputA, actionA, actionB };
  }
  it.each(["pending", "settled"])("[REVIEW-F02 PG %s]: cascade A amendment → durable B derivation, immutable confirmation and stable replay", async state => {
    const { inputA, actionA, actionB } = await pair(state === "settled");
    const before = structuredClone(await persistence.loadStore("user-1"));
    const cashBefore = await pool.query("SELECT id,entry_type,amount,currency,source,source_reference,related_capital_reduction_id FROM cash_ledger_entries ORDER BY id");
    const preview = await previewCapitalReduction(persistence, ownerContext(), amendInput(actionA, { operation: "AMEND", announcement: { ...inputA.announcement, version: 2, repaymentPerOldShare: "20" } }));
    expect(preview.blockers).toEqual([]); expect(preview.capitalReductionDependencyDigest).toMatch(/^[a-f0-9]{64}$/);
    const dependent = preview.dependentCapitalReductions!.find(row => row.actionId === actionB.id)!;
    expect(dependent.after.calculation).toMatchObject({ wholeCostAmount: 300, fractionalCostAmount: 150 });
    await confirmCapitalReduction(persistence, ownerContext(), confirmation(preview));
    await persistence.close(); persistence = new PostgresPersistence({ databaseUrl: databaseUrl!, redisUrl: redisUrl! }); await persistence.init();
    const reloaded = await persistence.loadStore("user-1"), nextB = reloaded.accounting.facts.capitalReductions!.actions.find(row => row.id === actionB.id)!;
    expect(nextB.revisions).toEqual(actionB.revisions); expect(nextB.revision).toBe(actionB.revision);
    expect(nextB.derivation).toMatchObject({ revision: dependent.afterDerivationRevision, sourceDigest: dependent.afterSourceDigest });
    expect(nextB.calculation).toMatchObject({ wholeCostAmount: 300, fractionalCostAmount: 150, grossRepaymentAmount: 30 });
    if (state === "settled") expect(nextB.reconciliation).toMatchObject({ fractionalRealizedAmount: 50, cashAmount: 200, feeAmount: 0 });
    expect(reloaded.accounting.projections.holdings.find(row => row.ticker === "SYNTH")).toMatchObject({ quantity: 1, costBasisAmount: 300 });
    expect((await pool.query("SELECT history FROM account_capital_reductions WHERE id=$1", [actionB.id])).rows[0].history).toEqual(nextB);
    expect((await pool.query("SELECT id,entry_type,amount,currency,source,source_reference,related_capital_reduction_id FROM cash_ledger_entries ORDER BY id")).rows).toEqual(cashBefore.rows);
    expect(reloaded.accounting.facts.tradeEvents).toEqual(before.accounting.facts.tradeEvents);
    await expect(confirmCapitalReduction(persistence, ownerContext(), confirmation(preview))).resolves.toMatchObject({ id: actionA.id, revision: 2 });
    await commitPositionReplay(persistence, "user-1", accountId, "SYNTH", { marketCode: "TW" });
    const repeated = (await persistence.loadStore("user-1")).accounting.facts.capitalReductions!;
    expect(repeated.replayAudits).toEqual(reloaded.accounting.facts.capitalReductions!.replayAudits);
    expect(repeated.actions.map(row => row.derivation)).toEqual(reloaded.accounting.facts.capitalReductions!.actions.map(row => row.derivation));
    expect(120 + 30 + nextB.calculation.wholeCostAmount + nextB.calculation.fractionalCostAmount).toBe(600);
  });
  it("[REVIEW-F02 PG rollback]: failure publishing B after upstream source change → source, dependent roots, audit and preview retry remain atomic", async () => {
    const { inputA, actionA, actionB } = await pair();
    const preview = await previewCapitalReduction(persistence, ownerContext(), amendInput(actionA, { operation: "AMEND", announcement: { ...inputA.announcement, version: 2, repaymentPerOldShare: "20" } }));
    expect(preview.blockers).toEqual([]);
    const before = structuredClone((await persistence.loadStore("user-1")).accounting);
    const sqlBefore = await pool.query("SELECT id,history FROM account_capital_reductions ORDER BY id");
    await pool.query("CREATE FUNCTION synthetic_fail_dependent_root() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.event_id='synthetic-event-B' AND (NEW.history->'calculation'->>'wholeCostAmount')::numeric=300 THEN RAISE EXCEPTION 'synthetic dependent publication failure'; END IF; RETURN NEW; END $$");
    await pool.query("CREATE TRIGGER synthetic_fail_dependent_root BEFORE INSERT OR UPDATE ON account_capital_reductions FOR EACH ROW EXECUTE FUNCTION synthetic_fail_dependent_root()");
    await expect(confirmCapitalReduction(persistence, ownerContext(), confirmation(preview))).rejects.toThrow(/synthetic dependent publication failure/);
    const after = (await persistence.loadStore("user-1")).accounting;
    expect(after.projections).toEqual(before.projections); expect(after.facts.tradeEvents).toEqual(before.facts.tradeEvents); expect(after.facts.positionActions).toEqual(before.facts.positionActions); expect(after.facts.cashLedgerEntries).toEqual(before.facts.cashLedgerEntries);
    expect(after.facts.capitalReductions!.actions).toEqual(before.facts.capitalReductions!.actions); expect(after.facts.capitalReductions!.replayAudits).toEqual(before.facts.capitalReductions!.replayAudits);
    expect((await pool.query("SELECT id,history FROM account_capital_reductions ORDER BY id")).rows).toEqual(sqlBefore.rows);
    expect((await pool.query("SELECT event_id FROM capital_reduction_announcements WHERE event_id=$1 AND version=2", [actionA.eventId])).rows).toHaveLength(0);
    await pool.query("DROP TRIGGER synthetic_fail_dependent_root ON account_capital_reductions");
    await expect(confirmCapitalReduction(persistence, ownerContext(), confirmation(preview))).resolves.toMatchObject({ id: actionA.id, revision: 2 });
    expect((await persistence.loadStore("user-1")).accounting.facts.capitalReductions!.actions.find(row => row.id === actionB.id)!.calculation.wholeCostAmount).toBe(300);
  });
  it("[REVIEW-F01 PG]: another owner's public announcement → post-event buyer retains ordinary stock and no private financial obligation", async () => {
    const owner = await persistence.resolveOrCreateUser("google", "synthetic-public-announcement-owner", { email: "synthetic-public-announcement-owner@example.test" });
    const fixture = await seedCapitalReductionHolding(persistence, owner.userId);
    const announcement = capitalReductionInput(fixture.accountId).announcement;
    const publication = await previewCapitalReductionAnnouncement(persistence, ownerContext(owner.userId), { accountId: fixture.accountId, announcement, reason: "synthetic-owner-private-evidence" });
    expect(publication.blockers).toEqual([]); await confirmCapitalReductionAnnouncement(persistence, ownerContext(owner.userId), confirmation(publication));
    const store = await persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-post-event-pg-buy", accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 10, unitPrice: 60.25, priceCurrency: "TWD", tradeDate: "2026-03-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await persistence.saveStore(store);
    const reloaded = await persistence.loadStore("user-1");
    const quote: QuoteSnapshot = { ticker: "SYNTH", marketCode: "TW", close: 60.25, previousClose: 60, change: 0.25, changePercent: null, asOf: "2026-03-02", source: "synthetic-pg-new-share-quote", isProvisional: false };
    expect(buildCapitalReductionPortfolioSummary(reloaded, [quote], "2026-03-02")).toMatchObject({ deliveredStockValueAmount: 602.5, navAmount: 0, valuationComplete: true, returnsComplete: true, outstandingRepaymentAmount: 0, pendingFractionValueAmount: 0 });
    expect(reloaded.accounting.facts.capitalReductions!.announcements).toContainEqual(announcement); expect(reloaded.accounting.facts.capitalReductions!.actions).toHaveLength(0);
    expect(JSON.stringify(reloaded.accounting.facts.capitalReductions)).not.toContain("synthetic-owner-private-evidence");
    expect((await pool.query("SELECT id FROM account_capital_reductions WHERE account_id=$1", [accountId])).rows).toHaveLength(0);
  });
  it("[REVIEW-F03 PG]: later full sale and reload → dated summary includes542 shares and exact outstanding assets", async () => {
    await seedCapitalReductionHolding(persistence);
    await postCapitalReduction(persistence, capitalReductionInput(accountId));
    const store = await persistence.loadStore("user-1");
    createTransaction(store, "user-1", { id: "synthetic-pg-later-full-sale", accountId, ticker: "SYNTH", marketCode: "TW", type: "SELL", quantity: 542, unitPrice: 70, priceCurrency: "TWD", tradeDate: "2026-02-15", commissionAmount: 0, taxAmount: 0, isDayTrade: false }); await persistence.saveStore(store);
    await commitPositionReplay(persistence, "user-1", accountId, "SYNTH", { marketCode: "TW" });
    const reloaded = await persistence.loadStore("user-1"); expect(reloaded.accounting.projections.holdings).toHaveLength(0);
    const quote: QuoteSnapshot = { ticker: "SYNTH", marketCode: "TW", close: 60.25, previousClose: 60, change: 0.25, changePercent: null, asOf: "2026-02-09", source: "synthetic-pg-dated-new-share-quote", isProvisional: false };
    expect(buildCapitalReductionPortfolioSummary(reloaded, [quote], "2026-02-09")).toMatchObject({ deliveredStockValueAmount: 32655.5, outstandingRepaymentAmount: 4579, pendingFractionValueAmount: 2, cashBalanceAmount: -30000, navAmount: 7236.5, valuationComplete: true });
  });
  it("[GENERATION PG atomic publication]: wallet insert failure after holding writes → batch rollback preserves committed source and real retry", async () => {
    const { inputA, actionA } = await pair();
    await postCapitalReduction(persistence, amendInput(actionA, { operation: "AMEND", announcement: { ...inputA.announcement, version: 2, repaymentPerOldShare: "20" } }));
    const before = structuredClone((await persistence.loadStore("user-1")).accounting);
    const holdingsBefore = await pool.query("SELECT * FROM daily_holding_snapshots ORDER BY account_id,ticker,snapshot_date");
    const walletsBefore = await pool.query("SELECT * FROM currency_wallet_snapshots ORDER BY account_id,currency,date");
    await pool.query("CREATE FUNCTION synthetic_fail_wallet_publication() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic wallet publication failure'; END $$");
    await pool.query("CREATE TRIGGER synthetic_fail_wallet_publication BEFORE INSERT OR UPDATE ON currency_wallet_snapshots FOR EACH ROW EXECUTE FUNCTION synthetic_fail_wallet_publication()");
    await retryCapitalReductionGeneration(persistence, ownerContext(), actionA.id);
    const failed = (await persistence.loadStore("user-1")).accounting;
    expect((await pool.query("SELECT * FROM daily_holding_snapshots ORDER BY account_id,ticker,snapshot_date")).rows).toEqual(holdingsBefore.rows);
    expect((await pool.query("SELECT * FROM currency_wallet_snapshots ORDER BY account_id,currency,date")).rows).toEqual(walletsBefore.rows);
    expect(failed.facts.capitalReductions!.actions.every(row => row.generation.status === "failed")).toBe(true);
    expect(failed.facts.tradeEvents).toEqual(before.facts.tradeEvents); expect(failed.facts.positionActions).toEqual(before.facts.positionActions); expect(failed.facts.cashLedgerEntries).toEqual(before.facts.cashLedgerEntries);
    expect(failed.facts.capitalReductions!.actions.map(row => [row.revisions, row.calculation, row.derivation])).toEqual(before.facts.capitalReductions!.actions.map(row => [row.revisions, row.calculation, row.derivation]));
    expect(buildCapitalReductionPortfolioSummary(await persistence.loadStore("user-1"), [], "2026-03-09")).toMatchObject({ generationStatus: "failed", returnsComplete: false });
    await pool.query("DROP TRIGGER synthetic_fail_wallet_publication ON currency_wallet_snapshots");
    await retryCapitalReductionGeneration(persistence, ownerContext(), actionA.id);
    const recovered = (await persistence.loadStore("user-1")).accounting;
    expect(recovered.facts.capitalReductions!.actions.every(row => row.generation.status === "current")).toBe(true);
    expect(recovered.facts.capitalReductions!.replayAudits).toEqual(before.facts.capitalReductions!.replayAudits); expect(recovered.facts.cashLedgerEntries).toEqual(before.facts.cashLedgerEntries);
    expect((await pool.query("SELECT * FROM daily_holding_snapshots")).rows.length).toBeGreaterThan(0); expect((await pool.query("SELECT * FROM currency_wallet_snapshots")).rows.length).toBeGreaterThan(0);
  });

});
