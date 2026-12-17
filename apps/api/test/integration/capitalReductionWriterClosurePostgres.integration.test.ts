import { Buffer } from "node:buffer";
import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("@vakwen/config", async importOriginal => { const original = await importOriginal<typeof import("@vakwen/config")>(); return { ...original, Env: { ...original.Env, AUTH_MODE: "dev_bypass", getDatabaseUrl: () => process.env.POSTGRES_TEST_DB_URL ?? process.env.DB_URL ?? original.Env.getDatabaseUrl(), getRedisUrl: () => process.env.POSTGRES_TEST_REDIS_URL ?? process.env.REDIS_URL ?? original.Env.getRedisUrl() } }; });
import { buildApp } from "../../src/app.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { PostgresPersistence } from "../../src/persistence/postgres.js";
import { createDividendEvent, postDividend } from "../../src/services/dividends.js";
import { previewCapitalReductionTrades, commitCapitalReductionTrades } from "../../src/services/capitalReductionTradePreview.js";
import { previewTradeDividendDeletion, confirmTradeDividendDeletion } from "../../src/services/dividendDestructivePreview.js";
import { executeReplayRun } from "../../src/services/mcpPortfolioMaintenance.js";
import { ownerContext } from "../helpers/capitalReductionFixtures.js";
import { previewRecompute, confirmRecompute } from "../../src/services/recompute.js";
import { seedSequentialCapitalReductionFixture, amendInput, confirmation } from "../helpers/capitalReductionFixtures.js";
import type { RecomputeJob, Store } from "../../src/types/store.js";
import { createAiConnectorConnection } from "../../src/services/mcpConnectorLifecycle.js";
import type { CapitalReductionSourceMutationPreviewDto, CapitalReductionPreviewDto, McpTransactionDraftPostingPreviewDto } from "@vakwen/shared-types";

const databaseUrl = process.env.POSTGRES_TEST_DB_URL ?? process.env.DB_URL, redisUrl = process.env.POSTGRES_TEST_REDIS_URL ?? process.env.REDIS_URL;
if (process.env.RUN_POSTGRES_INTEGRATION === "1" && process.env.VAKWEN_MANAGED_CI_STACK !== "1") throw new Error("Use npm run test:integration:full:host or npm run test:integration:full:container");
const postgres = process.env.RUN_POSTGRES_INTEGRATION === "1" && databaseUrl && redisUrl ? describe : describe.skip;
function financial(store: Store) { const { capitalReductions, ...facts } = store.accounting.facts; return { facts, projections: store.accounting.projections, actions: capitalReductions?.actions, audits: capitalReductions?.replayAudits }; }

postgres("capital reduction private proof and complete writer real Postgres", () => {
  let persistence: PostgresPersistence, pool: Pool, app: Awaited<ReturnType<typeof buildApp>> | undefined;
  beforeEach(async () => {
    pool = new Pool({ connectionString: databaseUrl }); await pool.query("DROP SCHEMA IF EXISTS market_data CASCADE"); await pool.query("DROP SCHEMA IF EXISTS public CASCADE"); await pool.query("CREATE SCHEMA public"); await pool.query("GRANT ALL ON SCHEMA public TO public");
    persistence = new PostgresPersistence({ databaseUrl: databaseUrl!, redisUrl: redisUrl! }); await persistence.init(); await persistence.ensureDevBypassUser();
  });
  afterEach(async () => { if (app) await app.close(); else await persistence?.close(); app = undefined; await pool?.end(); });

  async function openDividendApp() {
    await persistence.close();
    app = await buildApp({ persistenceBackend: "postgres", postgresPoolMax: 1, registerWorkers: false });
    if (!(app.persistence instanceof PostgresPersistence)) throw new Error("expected Postgres");
    persistence = app.persistence;
    return app;
  }

  async function seedCashEvents(tickers: string[]) {
    await pool.query(`INSERT INTO market_data.dividend_events
      (id,ticker,market_code,event_type,ex_dividend_date,payment_date,cash_dividend_per_share,cash_dividend_currency,source)
      SELECT ticker,ticker,'TW','CASH','2026-01-01','2026-02-01',1,'TWD','fixture'
      FROM unnest($1::text[]) AS t(ticker)`, [tickers]);
  }

  const postings = "/portfolio/dividends/postings";
  async function fullStorePreview(payload: Record<string, unknown>) {
    const lock = persistence.withTransactionWriteLock.bind(persistence);
    const legacy = vi.spyOn(persistence, "withTransactionWriteLock").mockImplementation((owner, execute) =>
      lock(owner, writer => execute({ ...writer, loadDividendProofCatalog: undefined })));
    try {
      const issued = await app!.inject({ method: "POST", url: postings + "/preview", payload });
      expect(issued.statusCode, issued.body).toBe(200);
      return issued.json<CapitalReductionSourceMutationPreviewDto>();
    } finally {
      legacy.mockRestore();
    }
  }

  async function scopedPreview(payload: Record<string, unknown>) {
    const stage = vi.spyOn(MemoryPersistence.prototype, "saveStore");
    try {
      const response = await app!.inject({ method: "POST", url: postings + "/preview", payload });
      expect(response.statusCode, response.body).toBe(200);
      const draft = stage.mock.calls[0]![0];
      return { scoped: response.json<CapitalReductionSourceMutationPreviewDto>(), draft };
    } finally {
      stage.mockRestore();
    }
  }

  function postWithProof(payload: Record<string, unknown>, proof: CapitalReductionSourceMutationPreviewDto) {
    return app!.inject({ method: "POST", url: postings, headers: { "idempotency-key": proof.previewId },
      payload: { ...payload, capitalReductionPreviewId: proof.previewId,
        capitalReductionDependencyDigest: proof.capitalReductionDependencyDigest,
        capitalReductionConfirmationDigest: proof.confirmationDigest } });
  }

  it("dividend posting: relevant drift blocks posting → unrelated drift and sync timestamps allow rollback and retry", async () => {
    const server = await openDividendApp();
    const accountId = (await persistence.loadStore("user-1")).accounts[0]!.id;
    await persistence.upsertInstruments("user-1", ["SYNTH", "OTHER"].map(ticker => ({ ticker, marketCode: "TW", type: "STOCK" })));
    await seedCashEvents(["SYNTH", "OTHER"]);
    const payload = { accountId, dividendEventId: "SYNTH", receivedCashAmount: 1, receivedStockQuantity: 0,
      deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" };
    const proof = await fullStorePreview(payload);
    const { scoped, draft } = await scopedPreview(payload);
    expect(draft.instruments.map(row => row.ticker)).toEqual(["SYNTH"]);
    expect(draft.marketData.dividendEvents.map(row => row.id)).toEqual(["SYNTH"]);
    const records = (await persistence.loadStore("user-1")).accounting.facts.capitalReductions!.sourceMutationPreviews!;
    const byId = (id: string) => records.find(row => row.preview.previewId === id)!.accountingDigest;
    expect(byId(scoped.previewId)).toBe(byId(proof.previewId));
    const post = () => postWithProof(payload, proof);
    const before = (await persistence.loadStore("user-1")).accounting;
    await pool.query("UPDATE market_data.dividend_events SET cash_dividend_per_share=2 WHERE id='OTHER'");
    await pool.query("UPDATE market_data.dividend_events SET cash_dividend_per_share=2 WHERE id='SYNTH'");
    const stale = await post();
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.body).toContain("capital_reduction_preview_stale");
    expect((await persistence.loadStore("user-1")).accounting).toEqual(before);
    await pool.query("UPDATE market_data.dividend_events SET cash_dividend_per_share=1, ingested_at=now() WHERE id='SYNTH'");
    await pool.query(`CREATE FUNCTION reject_source_proof() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic proof failure'; END $$;
      CREATE TRIGGER reject_source_proof BEFORE UPDATE ON capital_reduction_state
      FOR EACH ROW EXECUTE FUNCTION reject_source_proof()`);
    const failed = await post();
    expect(failed.statusCode, failed.body).toBe(500);
    expect((await persistence.loadStore("user-1")).accounting).toEqual(before);
    await pool.query("DROP TRIGGER reject_source_proof ON capital_reduction_state");
    const committed = await post();
    expect(committed.statusCode, committed.body).toBe(200);
    expect((await post()).json()).toEqual(committed.json());
    const entry = committed.json().dividendLedgerEntry;
    const mismatch = await server.inject({ method: "POST", url: postings + "/preview",
      payload: { ...payload, dividendEventId: "OTHER", dividendLedgerEntryId: entry.id, expectedVersion: entry.version } });
    expect(mismatch.statusCode, mismatch.body).toBe(400);
    expect(mismatch.body).toContain("dividend_event_mismatch");
    expect((await persistence.loadStore("user-1")).accounting.facts.dividendLedgerEntries).toHaveLength(1);
  });

  it("stock dividend: replay across two tickers → full-store proof commits without another account's catalog", async () => {
    await openDividendApp();
    const eventId = "fixture-stock-dividend";
    const first = await seedSequentialCapitalReductionFixture(persistence, { beforeCapital(store) {
      createDividendEvent(store, { id: eventId, ticker: "SYNTH", marketCode: "TW", eventType: "STOCK",
        exDividendDate: "2026-01-09", paymentDate: "2026-01-10", cashDividendPerShare: 0,
        cashDividendCurrency: "TWD", stockDividendPerShare: 1 / 6, source: "synthetic" });
    } });
    const accountId = first.accountId;
    await seedSequentialCapitalReductionFixture(persistence, { accountId, ticker: "SECOND" });
    const other = await persistence.createAccount({ userId: "user-1", name: "Unrelated account", defaultCurrency: "TWD",
      accountType: "broker", auditInput: { actorUserId: "user-1" } });
    await persistence.upsertInstruments("user-1", [{ ticker: "CASHONLY", marketCode: "TW", type: "STOCK" }]);
    await seedCashEvents(["CASHONLY"]);
    await seedSequentialCapitalReductionFixture(persistence, { accountId: other.account.id, ticker: "OTHER", beforeCapital(store) {
      postDividend(store, "user-1", { id: "other-receipt", accountId: other.account.id, dividendEventId: "CASHONLY",
        receivedCashAmount: 1, receivedStockQuantity: 0, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" });
    } });
    const payload = { accountId, dividendEventId: eventId, receivedCashAmount: 0, receivedStockQuantity: 1,
      deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" };
    const proof = await fullStorePreview(payload);
    const { scoped, draft } = await scopedPreview(payload);
    expect(draft.instruments.map(row => row.ticker).sort()).toEqual(["SECOND", "SYNTH"]);
    expect(draft.marketData.dividendEvents.map(row => row.id)).toEqual([eventId]);
    expect(draft.accounting.facts.dividendLedgerEntries.some(row => row.id === "other-receipt")).toBe(true);
    const outcomes = (preview: CapitalReductionSourceMutationPreviewDto) =>
      preview.dependentCapitalReductions.map(change => [change.actionId, change.after.calculation]);
    expect(outcomes(scoped)).toEqual(outcomes(proof));
    expect(proof.dependentCapitalReductions.find(change => change.actionId === first.actionB.id)?.after.calculation)
      .toMatchObject({ wholeCostAmount: 282.86, fractionalCostAmount: 141.43 });
    const committed = await postWithProof(payload, proof);
    expect(committed.statusCode, committed.body).toBe(200);
    const facts = (await persistence.loadStore("user-1")).accounting.facts;
    const saved = facts.capitalReductions!.sourceMutationPreviews!.find(row => row.preview.previewId === proof.previewId)!;
    const { replaySummaries } = saved.result as { replaySummaries: Array<{ accountId: string; ticker: string }> };
    expect(replaySummaries.map(row => [row.accountId, row.ticker])).toEqual([[accountId, "SECOND"], [accountId, "SYNTH"]]);
    expect(facts.dividendLedgerEntries.find(row => row.id === "other-receipt")).toMatchObject({ accountId: other.account.id, receivedCashAmount: 1 });
  });

  it("trade replay: selecting multiple symbols → keeps all listings and owner facts without unrelated market rows", async () => {
    await persistence.upsertInstruments("user-1", [
      { ticker: "MATCH", marketCode: "TW", type: "STOCK" },
      { ticker: "MATCH", marketCode: "US", type: "STOCK" },
      { ticker: "SECOND", marketCode: "US", type: "STOCK" },
      { ticker: "OTHER", marketCode: "TW", type: "STOCK" },
    ]);
    await seedCashEvents(["MATCH", "OTHER"]);
    const full = await persistence.loadStore("user-1");
    await persistence.withTransactionWriteLock("user-1", async writer => {
      const scoped = await writer.loadStore("user-1", { marketDataTickers: ["MATCH", "SECOND", "MATCH"] });
      expect(scoped.instruments.map(i => [i.ticker, i.marketCode])).toEqual([
        ["MATCH", "TW"], ["MATCH", "US"], ["SECOND", "US"],
      ]);
      expect(scoped.marketData.dividendEvents.map(e => e.ticker)).toEqual(["MATCH"]);
      expect(scoped.accounting.facts).toEqual(full.accounting.facts);
      expect(scoped.accounts).toEqual(full.accounts);
      await expect(writer.loadStore("other-owner", { marketDataTickers: ["MATCH"] })).rejects.toThrow("owner mismatch");
    });
  });

  it("fee estimate: resolve active owner and ticker override → same profile and rules as the full store", async () => {
    const store = await persistence.loadStore("user-1");
    const account = store.accounts[0]!;
    const profile = store.feeProfiles.find(p => p.id === account.feeProfileId)!;
    store.feeProfiles.push({
      ...profile, id: "estimate-override", name: "Estimate override", minimumCommissionAmount: 37,
      taxRules: profile.taxRules?.map((rule, i) => ({ ...rule, id: `estimate-rule-${i}` })),
    });
    store.feeProfileBindings.push({ accountId: account.id, ticker: "MATCH", feeProfileId: "estimate-override" });
    await persistence.saveStore(store);
    const full = await persistence.loadStore("user-1");
    const context = await persistence.loadTradeAccountContext("user-1");
    expect(context.accounts).toEqual(full.accounts);
    expect(context.feeProfiles).toEqual(full.feeProfiles.map(({ id, accountId, name }) => ({ id, accountId, name })));
    expect(context.feeProfileBindings).toEqual(full.feeProfileBindings);
    for (const [ticker, id] of [["MATCH", "estimate-override"], ["OTHER", account.feeProfileId]] as const) {
      const context = await persistence.loadTransactionFeeContext("user-1", account.id, ticker);
      expect(context).toEqual({
        defaultCurrency: account.defaultCurrency, feeProfileId: id,
        profile: full.feeProfiles.find(p => p.id === id),
      });
    }
    const other = await persistence.resolveOrCreateUser("google", "other", { email: "other@example.test", name: "Other" });
    expect(await persistence.loadTransactionFeeContext(other.userId, account.id, "MATCH")).toBeNull();
    const foreign = await persistence.loadTradeAccountContext(other.userId);
    expect(foreign.accounts.some(a => a.id === account.id)).toBe(false);
    expect(foreign.feeProfiles.some(p => p.accountId === account.id)).toBe(false);
    expect(foreign.feeProfileBindings.some(b => b.accountId === account.id)).toBe(false);
    await pool.query("UPDATE accounts SET deleted_at = now() WHERE id = $1", [account.id]);
    expect(await persistence.loadTransactionFeeContext("user-1", account.id, "MATCH")).toBeNull();
    expect(await persistence.loadTradeAccountContext("user-1")).toEqual({
      accounts: [], feeProfiles: [], feeProfileBindings: [],
    });
  });

  async function seeded(accountId?: string) {
    const fixture = await seedSequentialCapitalReductionFixture(persistence, { accountId, calculatedFees: true });
    const store = await persistence.loadStore("user-1"), profile = store.feeProfiles.find(row => row.id === fixture.profileId)!;
    expect(store.accounting.facts.tradeEvents.find(trade => trade.id === fixture.buyId)).toMatchObject({ feesSource: "CALCULATED", commissionAmount: 0, taxAmount: 0, feeSnapshot: { boardCommissionRate: 0, minimumCommissionAmount: 0 } });
    profile.boardCommissionRate = 10; profile.commissionDiscountPercent = 0; profile.minimumCommissionAmount = 0; profile.commissionRoundingMode = "ROUND";
    await persistence.saveStore(store);
    const persisted = await persistence.loadStore("user-1");
    expect(persisted.feeProfiles.find(row => row.id === fixture.profileId)).toMatchObject({ boardCommissionRate: 10, commissionDiscountPercent: 0, minimumCommissionAmount: 0, commissionRoundingMode: "ROUND" });
    expect(persisted.accounting.facts.tradeEvents.find(trade => trade.id === fixture.buyId)).toMatchObject({ feesSource: "CALCULATED", commissionAmount: 0, taxAmount: 0, feeSnapshot: { boardCommissionRate: 0 } });
    return fixture;
  }
  async function preview(accountId?: string, mode: RecomputeJob["mode"] = "RECALCULATE_CALCULATED") {
    const store = await persistence.loadStore("user-1"), accountIds = [...new Set(store.accounting.facts.tradeEvents.filter(trade => !accountId || trade.accountId === accountId).map(trade => trade.accountId))];
    const job = previewRecompute(store, { userId: "user-1", accountId, mode, useFallbackBindings: true, accountRevisions: Object.fromEntries(await Promise.all(accountIds.map(async id => [id, await persistence.getAccountAccountingRevision("user-1", id)]))) });
    if (mode === "RECALCULATE_CALCULATED") {
      expect(job.items).toHaveLength(accountIds.length);
      for (const item of job.items) expect(item).toMatchObject({ feesSource: "CALCULATED", previousCommissionAmount: 0, nextCommissionAmount: 6, appliedFeeProfile: { boardCommissionRate: 10 } });
      expect(job.dependentCapitalReductions).toHaveLength(accountIds.length * 2);
    }
    await persistence.saveRecomputeJob(job); return job;
  }
  async function finish(job: RecomputeJob) {
    const working = await persistence.loadStore("user-1"), result = await confirmRecompute(working, "user-1", job.id, job.fingerprint, new Date(), { onRunning: async running => { expect(await persistence.startRecomputeJob("user-1", job.id, running.startedAt!)).toBe(true); } });
    expect(await persistence.commitRecomputeStore("user-1", working.accounting, result)).toBe(true); return result;
  }
  async function reopen() { await persistence.close(); persistence = new PostgresPersistence({ databaseUrl: databaseUrl!, redisUrl: redisUrl! }); await persistence.init(); }
  it("[PG private recompute proof]: save/restart/public and locked reads → exact issued effects confirm, immutable B prefix and actual job origin", async () => {
    const fixture = await seeded(), before = structuredClone(await persistence.loadStore("user-1")), job = await preview(fixture.accountId);
    expect(job.dependentCapitalReductions).toHaveLength(2); expect(job.dependentCapitalReductions!.find(change => change.actionId === fixture.actionB.id)!.after.calculation).toMatchObject({ wholeCostAmount: 344, fractionalCostAmount: 172 });
    await reopen();
    const publicJob = (await persistence.loadStore("user-1")).recomputeJobs.find(row => row.id === job.id)!;
    const lockedJob = await persistence.withTransactionWriteLock("user-1", async writer => (await writer.loadStore("user-1")).recomputeJobs.find(row => row.id === job.id)!);
    for (const loaded of [publicJob, lockedJob]) { expect(loaded.dependentCapitalReductions).toEqual(job.dependentCapitalReductions); expect(loaded.capitalReductionDependencyDigest).toBe(job.capitalReductionDependencyDigest); expect(loaded.fingerprint).toBe(job.fingerprint); }
    await finish(job); await reopen();
    const after = await persistence.loadStore("user-1"), nextB = after.accounting.facts.capitalReductions!.actions.find(row => row.id === fixture.actionB.id)!;
    expect(nextB.calculation).toMatchObject({ wholeCostAmount: 344, fractionalCostAmount: 172 }); expect(nextB.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(row => row.id === fixture.actionB.id)!.revisions);
    expect(after.accounting.facts.capitalReductions!.actions.find(row => row.id === fixture.actionA.id)!.calculation.wholeCostAmount).toBe(546);
    expect(after.accounting.facts.capitalReductions!.replayAudits).toContainEqual(expect.objectContaining({ origin: { kind: "RECOMPUTE", operationId: job.id, jobId: job.id } }));
    expect(after.recomputeJobs.find(row => row.id === job.id)).toMatchObject({ status: "CONFIRMED", dependentCapitalReductions: job.dependentCapitalReductions, capitalReductionDependencyDigest: job.capitalReductionDependencyDigest });
  });
  it.each(["missing", "tampered"])("[PG recompute %s private material proof]: exact old public fingerprint → reject before source/job mutation", async fault => {
    const fixture = await seeded(), job = await preview(fixture.accountId);
    if (fault === "missing") await pool.query("UPDATE capital_reduction_state SET facts=jsonb_set(facts,'{recomputePreviews}','[]'::jsonb) WHERE user_id='user-1'");
    else await pool.query("UPDATE capital_reduction_state SET facts=jsonb_set(facts,'{recomputePreviews,0,capitalReductionDependencyDigest}',to_jsonb($1::text)) WHERE user_id='user-1'", ["0".repeat(64)]);
    const before = structuredClone(financial(await persistence.loadStore("user-1"))), working = await persistence.loadStore("user-1");
    await expect(confirmRecompute(working, "user-1", job.id, job.fingerprint)).rejects.toMatchObject({ code: "recompute_preview_drift" });
    expect(financial(await persistence.loadStore("user-1"))).toEqual(before); expect((await pool.query("SELECT status FROM recompute_jobs WHERE id=$1", [job.id])).rows[0].status).toBe("PREVIEWED");
  });
  it("[PG recompute preview atomic save]: private-record persistence failure after columnized job insert → neither job nor proof survives, retry is safe", async () => {
    const fixture = await seeded(), store = await persistence.loadStore("user-1"), job = previewRecompute(store, { userId: "user-1", accountId: fixture.accountId, mode: "RECALCULATE_CALCULATED", useFallbackBindings: true, accountRevisions: { [fixture.accountId]: await persistence.getAccountAccountingRevision("user-1", fixture.accountId) } });
    const before = (await pool.query("SELECT facts FROM capital_reduction_state WHERE user_id='user-1'")).rows[0].facts;
    await pool.query("CREATE FUNCTION synthetic_fail_private_recompute() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic private proof write failure'; END $$"); await pool.query("CREATE TRIGGER synthetic_fail_private_recompute BEFORE UPDATE ON capital_reduction_state FOR EACH ROW EXECUTE FUNCTION synthetic_fail_private_recompute()");
    await expect(persistence.saveRecomputeJob(job)).rejects.toThrow(/synthetic private proof write failure/);
    expect((await pool.query("SELECT id FROM recompute_jobs WHERE id=$1", [job.id])).rows).toHaveLength(0); expect((await pool.query("SELECT facts FROM capital_reduction_state WHERE user_id='user-1'")).rows[0].facts).toEqual(before);
    await pool.query("DROP TRIGGER synthetic_fail_private_recompute ON capital_reduction_state"); await persistence.saveRecomputeJob(job); expect((await persistence.loadStore("user-1")).recomputeJobs.find(row => row.id === job.id)!.dependentCapitalReductions).toEqual(job.dependentCapitalReductions);
  });
  it("[PG legacy no-op recompute]: absent optional private record with no material effects → compatible confirmation, no derivation/audit churn", async () => {
    const fixture = await seeded(), job = await preview(fixture.accountId, "KEEP_RECORDED"); expect(job.dependentCapitalReductions).toEqual([]);
    await pool.query("UPDATE capital_reduction_state SET facts=jsonb_set(facts,'{recomputePreviews}','[]'::jsonb) WHERE user_id='user-1'");
    const before = structuredClone(await persistence.loadStore("user-1")); await finish(job); const after = await persistence.loadStore("user-1");
    expect(after.accounting.facts.capitalReductions!.actions.map(row => row.derivation)).toEqual(before.accounting.facts.capitalReductions!.actions.map(row => row.derivation)); expect(after.accounting.facts.capitalReductions!.replayAudits).toEqual(before.accounting.facts.capitalReductions!.replayAudits);
  });
  it("[PG multi-account recompute]: second account root publication fails → all source/root/job changes roll back, same prepared commit succeeds", async () => {
    const first = await seeded(), other = await persistence.createAccount({ userId: "user-1", name: "Synthetic Recompute Second", defaultCurrency: "TWD", accountType: "broker", auditInput: { actorUserId: "user-1" } }), second = await seeded(other.account.id), job = await preview();
    expect(job.dependentCapitalReductions).toHaveLength(4); const before = structuredClone(financial(await persistence.loadStore("user-1"))), working = await persistence.loadStore("user-1");
    const confirmed = await confirmRecompute(working, "user-1", job.id, job.fingerprint, new Date(), { onRunning: async running => { expect(await persistence.startRecomputeJob("user-1", job.id, running.startedAt!)).toBe(true); } });
    await pool.query("CREATE FUNCTION synthetic_fail_second_recompute() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.account_id=(SELECT id FROM accounts WHERE user_id='user-1' AND name='Synthetic Recompute Second') AND (NEW.history->'calculation'->>'wholeCostAmount')::numeric=344 THEN RAISE EXCEPTION 'synthetic second account root failure'; END IF; RETURN NEW; END $$"); await pool.query("CREATE TRIGGER synthetic_fail_second_recompute BEFORE INSERT OR UPDATE ON account_capital_reductions FOR EACH ROW EXECUTE FUNCTION synthetic_fail_second_recompute()");
    await expect(persistence.commitRecomputeStore("user-1", working.accounting, confirmed)).rejects.toThrow(/synthetic second account root failure/); expect(financial(await persistence.loadStore("user-1"))).toEqual(before); expect((await pool.query("SELECT status FROM recompute_jobs WHERE id=$1", [job.id])).rows[0].status).toBe("RUNNING");
    await pool.query("DROP TRIGGER synthetic_fail_second_recompute ON account_capital_reductions"); expect(await persistence.commitRecomputeStore("user-1", working.accounting, confirmed)).toBe(true);
    const after = await persistence.loadStore("user-1"); for (const fixture of [first, second]) expect(after.accounting.facts.capitalReductions!.actions.find(row => row.id === fixture.actionB.id)!.calculation).toMatchObject({ wholeCostAmount: 344, fractionalCostAmount: 172 });
  });
  it("[PG private proof merge and purge]: canonical reconstruction omits optional cache → both records retained; hard purge removes only owned scope", async () => {
    const first = await seeded(), firstJob = await preview(first.accountId), other = await persistence.createAccount({ userId: "user-1", name: "Synthetic Proof Retained", defaultCurrency: "TWD", accountType: "broker", auditInput: { actorUserId: "user-1" } }), second = await seeded(other.account.id), secondJob = await preview(second.accountId);
    const canonical = await persistence.loadStore("user-1"); delete canonical.accounting.facts.capitalReductions!.recomputePreviews; await persistence.saveStore(canonical);
    const records = (await persistence.loadStore("user-1")).accounting.facts.capitalReductions!.recomputePreviews!; expect(records.map(row => row.jobId)).toEqual(expect.arrayContaining([firstJob.id, secondJob.id]));
    await persistence.hardPurgeAccount(first.accountId, "user-1", { actorUserId: "user-1" }, { mustBeSoftDeleted: false }); await reopen();
    const remaining = await persistence.loadStore("user-1"); expect(remaining.accounting.facts.capitalReductions!.recomputePreviews!.map(row => row.jobId)).toEqual([secondJob.id]); expect(remaining.accounting.facts.capitalReductions!.actions.some(row => row.accountId === first.accountId)).toBe(false); expect(remaining.accounting.facts.capitalReductions!.actions.find(row => row.id === second.actionB.id)!.revisions).toEqual(second.actionB.revisions);
  });
  it("[PG actual MCP same-client policy]: capital and selected draft tools with pool1 → real policy denial before writes and successful exact proof after restore", async () => {
    await persistence.close(); app = await buildApp({ persistenceBackend: "postgres", postgresPoolMax: 1, registerWorkers: false }); if (!(app.persistence instanceof PostgresPersistence)) throw new Error("expected actual Postgres backend"); persistence = app.persistence;
    const fixture = await seedSequentialCapitalReductionFixture(persistence); await persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
    const connection = await createAiConnectorConnection(app, { userId: "user-1", provider: "chatgpt", displayName: "Synthetic PG MCP", scopes: ["portfolio:mcp_read", "transaction:write", "transaction_draft:create", "transaction_draft:edit"] }, { actorUserId: "user-1" });
    const headers = { authorization: `Bearer vakwen-dev.${Buffer.from(JSON.stringify({ userId: "user-1", connectionId: connection.id, clientId: "chatgpt" })).toString("base64url")}`, accept: "application/json, text/event-stream" };
    const initialized = await app.inject({ method: "POST", url: "/mcp", headers, payload: { jsonrpc: "2.0", id: "synthetic-pg-init", method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "synthetic-pg-policy", version: "1" } } } }); expect(initialized.statusCode).toBe(200); const sessionId = String(initialized.headers["mcp-session-id"]);
    async function call<T>(name: string, args: object) { const response = await app!.inject({ method: "POST", url: "/mcp", headers: { ...headers, "mcp-session-id": sessionId }, payload: { jsonrpc: "2.0", id: `synthetic-${name}`, method: "tools/call", params: { name, arguments: args } } }); expect(response.statusCode, response.body).toBe(200); return JSON.parse(response.body.trim().startsWith("{") ? response.body : response.body.split("\n").find(line => line.startsWith("data: "))!.slice(6)) as { result: { isError?: boolean; structuredContent: T } }; }
    const contexts = await call<{ portfolios: Array<{ isSelf: boolean; label: string; email?: string }> }>("list_portfolio_contexts", {}), self = contexts.result.structuredContent.portfolios.find(row => row.isSelf)!, portfolio = { label: self.label, ...(self.email ? { email: self.email } : {}) };
    const issued = await call<CapitalReductionPreviewDto>("preview_capital_reduction", { portfolio, input: amendInput(fixture.actionA, { operation: "AMEND", announcement: { ...fixture.inputA.announcement, version: 2, repaymentPerOldShare: "20" } }) }); expect(issued.result.isError, JSON.stringify(issued)).not.toBe(true);
    const before = structuredClone(financial(await persistence.loadStore("user-1"))); await persistence.saveAiConnectorPolicySettings({ groupToggles: { write: false } });
    const denied = await call("confirm_capital_reduction", { portfolio, confirmation: { previewId: issued.result.structuredContent.previewId, fingerprint: issued.result.structuredContent.fingerprint, confirmationDigest: issued.result.structuredContent.confirmationDigest, confirmationSummary: issued.result.structuredContent.confirmationSummary, confirmed: true } }); expect(denied.result.isError).toBe(true); expect(financial(await persistence.loadStore("user-1"))).toEqual(before);
    await persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
    const capitalConfirmed = await call<{ id: string }>("confirm_capital_reduction", { portfolio, confirmation: confirmation(issued.result.structuredContent) }); expect(capitalConfirmed.result.isError, JSON.stringify(capitalConfirmed)).not.toBe(true); expect(capitalConfirmed.result.structuredContent.id).toBe(fixture.actionA.id);
    const created = await call<{ batch: { id: string } }>("create_transaction_draft_batch", { candidates: [{ rowNumber: 1, recordType: "trade", accountId: fixture.accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 1, unitPrice: 1, priceCurrency: "TWD", tradeDate: "2026-01-01", commissionAmount: 0, taxAmount: 0 }] }); expect(created.result.isError, JSON.stringify(created)).not.toBe(true);
    const aggregate = (await persistence.getAiTransactionDraftBatch(created.result.structuredContent.batch.id))!, row = aggregate.rows[0]!, preview = await call<McpTransactionDraftPostingPreviewDto>("get_transaction_draft_posting_preview", { batchId: aggregate.batch.id, rowIds: [row.id], expectedBatchVersion: aggregate.batch.version }); expect(preview.result.isError, JSON.stringify(preview)).not.toBe(true);
    const posted = await call("post_transaction_draft_rows", { batchId: aggregate.batch.id, rowIds: [row.id], expectedBatchVersion: aggregate.batch.version, expectedRowVersions: [{ rowId: row.id, expectedVersion: row.version }], idempotencyKey: "synthetic-pg-draft-post", capitalReductionDependencyDigest: preview.result.structuredContent.capitalReductionDependencyDigest }); expect(posted.result.isError, JSON.stringify(posted)).not.toBe(true);
  }, 20000);
  it.each(["saveStore", "saveAccountingStoreWithAudit"])("[PG trusted %s]: source edit with stale dependent roots → explicit rejection and exact rollback", async writer => {
    const fixture = await seedSequentialCapitalReductionFixture(persistence), before = structuredClone(await persistence.loadStore("user-1")), proposed = structuredClone(before);
    proposed.accounting.facts.tradeEvents.find(trade => trade.id === fixture.buyId)!.unitPrice = 110;
    await expect(writer === "saveStore" ? persistence.saveStore(proposed) : persistence.saveAccountingStoreWithAudit("user-1", proposed.accounting, { actorUserId: "user-1", targetUserId: "user-1", action: "dividend_destructive_confirmed", metadata: { syntheticAttempt: "invalid source publication" } }, { accountIds: [fixture.accountId] })).rejects.toMatchObject({ code: "capital_reduction_replay_required" });
    expect(financial(await persistence.loadStore("user-1"))).toEqual(financial(before));
  });
  it("[PG destructive typed review]: persisted preview/restart/confirm → exact dependent rows bind original fingerprint and immutable B prefix", async () => {
    const fixture = await seedSequentialCapitalReductionFixture(persistence), context = ownerContext();
    const input = { accountId: fixture.accountId, ticker: "SYNTH", marketCode: "TW" as const, type: "BUY" as const, quantity: 1, unitPrice: 1, priceCurrency: "TWD", tradeDate: "2026-01-01", commissionAmount: 0, taxAmount: 0, isDayTrade: false };
    const issued = await previewCapitalReductionTrades(persistence, context, "TRANSACTION", [input]);
    const posted = await persistence.withTransactionWriteLock("user-1", writer => commitCapitalReductionTrades(writer, context, "TRANSACTION", [input], { capitalReductionPreviewId: issued.previewId, capitalReductionDependencyDigest: issued.capitalReductionDependencyDigest, capitalReductionConfirmationDigest: issued.confirmationDigest }));
    const tradeId = posted.trades[0]!.id, before = structuredClone(await persistence.loadStore("user-1")), preview = await previewTradeDividendDeletion(persistence, { ownerUserId: "user-1", actorUserId: "user-1", tradeEventId: tradeId, reason: "Synthetic remove only N" });
    expect(preview.dependentCapitalReductions.find(change => change.actionId === fixture.actionB.id)!.after.calculation).toMatchObject({ wholeCostAmount: 340, fractionalCostAmount: 170 });
    await reopen(); const persisted = await persistence.getDividendDestructivePreview(preview.preview.previewId); expect(persisted).toMatchObject({ fingerprint: preview.preview.fingerprint, dependentCapitalReductions: preview.dependentCapitalReductions, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest });
    const confirmed = await confirmTradeDividendDeletion(persistence, { ownerUserId: "user-1", actorUserId: "user-1", tradeEventId: tradeId, previewId: preview.preview.previewId, previewVersion: preview.preview.previewVersion, fingerprint: preview.preview.fingerprint }); expect(confirmed.capitalReductionDependencyDigest).toBe(preview.capitalReductionDependencyDigest);
    await reopen(); const after = await persistence.loadStore("user-1"); expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions);
    const audits = await persistence.listAuditLog({ page: 1, limit: 100, actions: ["dividend_destructive_confirmed"] }); expect(audits.items).toHaveLength(1); expect(audits.items[0]!.metadata).toMatchObject({ dependentCapitalReductions: preview.dependentCapitalReductions, capitalReductionDependencyDigest: preview.capitalReductionDependencyDigest });
  });
  it("[PG actual maintenance run]: durable run repairs externally changed source → provenance contains real runId and repeated canonical replay adds no audit", async () => {
    await persistence.close(); app = await buildApp({ persistenceBackend: "postgres", registerWorkers: false }); if (!(app.persistence instanceof PostgresPersistence)) throw new Error("expected actual Postgres backend"); persistence = app.persistence;
    const fixture = await seedSequentialCapitalReductionFixture(persistence), before = structuredClone(await persistence.loadStore("user-1"));
    await pool.query("UPDATE trade_events SET unit_price=110 WHERE id=$1 AND user_id='user-1'", [fixture.buyId]);
    const now = new Date().toISOString(), runId = "synthetic-real-maintenance-run", previewId = "synthetic-real-maintenance-preview", scope = { accountId: fixture.accountId, accountName: "Synthetic Scope", ticker: "SYNTH", marketCode: "TW" as const };
    await persistence.saveMcpReplayPreview({ id: previewId, sessionUserId: "user-1", portfolioContextUserId: "user-1", scopes: [scope], warnings: [], confirmationSummary: "Synthetic persisted maintenance review", confirmationDigest: "a".repeat(64), expiresAt: "2099-01-01T00:00:00Z", createdAt: now });
    await persistence.createMcpReplayRun({ id: runId, previewId, sessionUserId: "user-1", portfolioContextUserId: "user-1", status: "queued", createdAt: now, startedAt: null, finishedAt: null, scopes: [{ ...scope, status: "pending", errorMessage: null, replayedTradeCount: null, snapshotGenerationRunId: null, updatedAt: now }] });
    await executeReplayRun(app, "user-1", runId);
    const run = await persistence.getMcpReplayRun(runId); expect(run).toMatchObject({ status: "completed", scopes: [expect.objectContaining({ status: "succeeded" })] });
    const after = structuredClone(await persistence.loadStore("user-1")); expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.calculation).toMatchObject({ wholeCostAmount: 380, fractionalCostAmount: 190 }); expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions);
    expect(after.accounting.facts.capitalReductions!.replayAudits).toContainEqual(expect.objectContaining({ origin: { kind: "MAINTENANCE", operationId: runId, replayRunId: runId } }));
    await executeReplayRun(app, "user-1", runId); expect((await persistence.loadStore("user-1")).accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits);
  });
  it("[PG actual legacy repair queue]: startup repairs queued stock source → durable ledger identity provenance, immutable confirmations and no duplicate audit on restart", async () => {
    const ledgerId = "synthetic-real-legacy-stock";
    const fixture = await seedSequentialCapitalReductionFixture(persistence, { beforeCapital: store => { const event = createDividendEvent(store, { id: "synthetic-legacy-stock-event", ticker: "SYNTH", marketCode: "TW", eventType: "STOCK", exDividendDate: "2026-01-09", paymentDate: "2026-01-10", cashDividendPerShare: 0, cashDividendCurrency: "TWD", stockDividendPerShare: 1 / 6, source: "synthetic" }); postDividend(store, "user-1", { id: ledgerId, accountId: store.accounts[0]!.id, dividendEventId: event.id, receivedCashAmount: 0, receivedStockQuantity: 1, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" }); } });
    const before = structuredClone(await persistence.loadStore("user-1")); expect(fixture.actionB.calculation).toMatchObject({ wholeCostAmount: 282.86, fractionalCostAmount: 141.43 });
    const positionId = before.accounting.facts.positionActions.find(action => action.relatedDividendLedgerEntryId === ledgerId)!.id;
    await pool.query("INSERT INTO dividend_legacy_stock_repair_queue(id,owner_user_id,account_id,ticker,market_code,dividend_ledger_entry_id,related_position_action_id) VALUES($1,'user-1',$2,'SYNTH','TW',$3,$4)", ["synthetic-real-legacy-queue", fixture.accountId, ledgerId, positionId]);
    await reopen();
    const after = structuredClone(await persistence.loadStore("user-1")); expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.calculation).toMatchObject({ wholeCostAmount: 340, fractionalCostAmount: 170 }); expect(after.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions).toEqual(before.accounting.facts.capitalReductions!.actions.find(action => action.id === fixture.actionB.id)!.revisions);
    const audit = after.accounting.facts.capitalReductions!.replayAudits!.find(row => row.origin.kind === "LEGACY_REPAIR")!; expect(audit.origin).toMatchObject({ kind: "LEGACY_REPAIR", repairKey: ledgerId }); expect(audit.origin.operationId).toMatch(/^legacy-dividend-[a-f0-9]{64}$/);
    expect((await pool.query("SELECT id FROM dividend_legacy_stock_repair_queue WHERE id='synthetic-real-legacy-queue'")).rows).toHaveLength(0);
    const sourceAudit = await persistence.listAuditLog({ page: 1, limit: 100, actions: ["dividend_legacy_stock_purge_migrated"] }); expect(sourceAudit.items).toHaveLength(1); expect(sourceAudit.items[0]!.metadata).toMatchObject({ capitalReductionReplayAudits: expect.arrayContaining([expect.objectContaining({ origin: audit.origin })]) });
    await reopen(); expect((await persistence.loadStore("user-1")).accounting.facts.capitalReductions!.replayAudits).toEqual(after.accounting.facts.capitalReductions!.replayAudits);
  });

});
