import { Pool } from "pg";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PostgresPersistence } from "../../src/persistence/postgres.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { createDividendEvent, postDividend } from "../../src/services/dividends.js";
import { commitPositionReplay } from "../../src/services/replayPositionHistory.js";
import type { AccountingFacts, CashLedgerEntry, DividendLedgerEntry } from "../../src/types/store.js";
import { amendInput, capitalReductionInput, postCapitalReduction } from "../helpers/capitalReductionFixtures.js";

// Compare shared source columns across backends, not optional DTO defaults or
// derived cashReconciliation. Source instants/DATEs and array order are copied
// verbatim; full same-backend row equality below still checks every DTO field.
function cashSourceRows(entries: readonly CashLedgerEntry[]) {
  return entries.map(entry => ({
    id: entry.id, userId: entry.userId, accountId: entry.accountId,
    entryDate: entry.entryDate, bookedAt: entry.bookedAt,
    entryType: entry.entryType, amount: entry.amount, currency: entry.currency,
    source: entry.source, sourceReference: entry.sourceReference,
    relatedTradeEventId: entry.relatedTradeEventId,
    relatedDividendLedgerEntryId: entry.relatedDividendLedgerEntryId,
    relatedCapitalReductionId: entry.relatedCapitalReductionId,
    reversalOfCashLedgerEntryId: entry.reversalOfCashLedgerEntryId,
    note: entry.note, fxTransferId: entry.fxTransferId ?? null,
    fxRateToUsd: entry.fxRateToUsd ?? null,
  }));
}
function dividendSourceRows(entries: readonly DividendLedgerEntry[]) {
  return entries.map(entry => ({
    id: entry.id, accountId: entry.accountId, dividendEventId: entry.dividendEventId,
    eligibleQuantity: entry.eligibleQuantity, expectedCashAmount: entry.expectedCashAmount,
    expectedStockQuantity: entry.expectedStockQuantity,
    expectedStockCalcState: entry.expectedStockCalcState,
    expectedStockDistributionRatio: entry.expectedStockDistributionRatio,
    expectedStockParValueAmount: entry.expectedStockParValueAmount,
    receivedCashAmount: entry.receivedCashAmount, receivedStockQuantity: entry.receivedStockQuantity,
    postingStatus: entry.postingStatus, reconciliationStatus: entry.reconciliationStatus,
    reconciliationNote: entry.reconciliationNote, version: entry.version,
    sourceCompositionStatus: entry.sourceCompositionStatus,
    reversalOfDividendLedgerEntryId: entry.reversalOfDividendLedgerEntryId,
    supersededAt: entry.supersededAt, bookedAt: entry.bookedAt,
  }));
}
function completeSourceRows(facts: AccountingFacts) {
  const sourceFacts = { ...facts };
  delete sourceFacts.capitalReductions;
  return sourceFacts;
}

const databaseUrl = process.env.POSTGRES_TEST_DB_URL ?? process.env.DB_URL;
const redisUrl = process.env.POSTGRES_TEST_REDIS_URL ?? process.env.REDIS_URL;
if (process.env.RUN_POSTGRES_INTEGRATION === "1" && process.env.VAKWEN_MANAGED_CI_STACK !== "1") throw new Error("Use npm run test:integration:full:host or npm run test:integration:full:container");
const postgres = process.env.RUN_POSTGRES_INTEGRATION === "1" && databaseUrl && redisUrl ? describe : describe.skip;

postgres("capital reduction immutable timestamp preservation real Postgres", () => {
  let persistence: PostgresPersistence, pool: Pool, accountId: string;
  beforeEach(async () => {
    pool = new Pool({ connectionString: databaseUrl });
    await pool.query("DROP SCHEMA IF EXISTS market_data CASCADE"); await pool.query("DROP SCHEMA IF EXISTS public CASCADE"); await pool.query("CREATE SCHEMA public"); await pool.query("GRANT ALL ON SCHEMA public TO public");
    persistence = new PostgresPersistence({ databaseUrl: databaseUrl!, redisUrl: redisUrl! }); await persistence.init(); await persistence.ensureDevBypassUser();
    await persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW", name: "Synthetic Instant Preservation Stock" }]);
    accountId = (await persistence.loadStore("user-1")).accounts[0]!.id;
  });
  afterEach(async () => { vi.useRealTimers(); await persistence?.close(); await pool?.end(); });
  async function seedSources() {
    const store = await persistence.loadStore("user-1");
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime("2026-01-03T03:04:05.678Z");
    createTransaction(store, "user-1", { id: "synthetic-instant-first", accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 3, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", tradeTimestamp: "2026-01-02T00:00:00.123Z", bookingSequence: 1, commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    vi.setSystemTime("2026-01-03T03:04:05.679Z");
    createTransaction(store, "user-1", { id: "synthetic-instant-second", accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 3, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", tradeTimestamp: "2026-01-02T01:30:45.456Z", bookingSequence: 2, commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    vi.setSystemTime("2026-01-10T02:03:04.567Z");
    const event = createDividendEvent(store, { id: "synthetic-instant-dividend", ticker: "SYNTH", marketCode: "TW", eventType: "CASH", exDividendDate: "2026-01-09", paymentDate: "2026-01-20", cashDividendPerShare: 1, cashDividendCurrency: "TWD", stockDividendPerShare: 0, source: "synthetic" });
    vi.setSystemTime("2026-01-20T04:05:06.789Z");
    postDividend(store, "user-1", { id: "synthetic-instant-dividend-post", accountId, dividendEventId: event.id, receivedCashAmount: 6, receivedStockQuantity: 0, deductions: [], sourceLines: [], sourceCompositionStatus: "unknown_pending_disclosure" });
    vi.useRealTimers();
    const memory = new MemoryPersistence({ seedCatalog: false, seedDevBypassUser: false }); await memory.saveStore(structuredClone(store));
    await persistence.saveStore(store);
    return { memory, expected: structuredClone(store.accounting.facts) };
  }
  async function rawSources() {
    const trades = await pool.query("SELECT id,trade_date::text,trade_timestamp::text,booked_at::text,booking_sequence FROM trade_events ORDER BY id");
    const cash = await pool.query("SELECT id,entry_date::text,booked_at::text,related_trade_event_id,related_dividend_ledger_entry_id FROM cash_ledger_entries ORDER BY id");
    const actions = await pool.query("SELECT id,action_date::text,action_timestamp::text,booked_at::text FROM position_actions ORDER BY id");
    const dividends = await pool.query("SELECT id,booked_at::text FROM dividend_ledger_entries ORDER BY id");
    return { trades: trades.rows, cash: cash.rows, actions: actions.rows, dividends: dividends.rows };
  }
  async function reopen() { await persistence.close(); persistence = new PostgresPersistence({ databaseUrl: databaseUrl!, redisUrl: redisUrl! }); await persistence.init(); }
  it("[PG immutable UTC]: three full-save/restart cycles → exact non-midnight millisecond source facts, SQL timestamps, DATE and ordering match Memory", async () => {
    const { memory, expected } = await seedSources();
    try {
      const raw = await rawSources();
      const postgresBaseline = structuredClone((await persistence.loadStore("user-1")).accounting.facts);
      expect(raw.trades).toEqual([
        { id: "synthetic-instant-first", trade_date: "2026-01-02", trade_timestamp: "2026-01-02 00:00:00.123", booked_at: "2026-01-03 03:04:05.678", booking_sequence: 1 },
        { id: "synthetic-instant-second", trade_date: "2026-01-02", trade_timestamp: "2026-01-02 01:30:45.456", booked_at: "2026-01-03 03:04:05.679", booking_sequence: 2 },
      ]);
      for (let cycle = 0; cycle < 3; cycle++) {
        const store = await persistence.loadStore("user-1"), memoryStore = await memory.loadStore("user-1");
        expect(store.accounting.facts.tradeEvents).toEqual(expected.tradeEvents); expect(store.accounting.facts.tradeEvents).toEqual(memoryStore.accounting.facts.tradeEvents);
        expect(cashSourceRows(store.accounting.facts.cashLedgerEntries)).toEqual(cashSourceRows(expected.cashLedgerEntries));
        expect(cashSourceRows(store.accounting.facts.cashLedgerEntries)).toEqual(cashSourceRows(memoryStore.accounting.facts.cashLedgerEntries));
        expect(dividendSourceRows(store.accounting.facts.dividendLedgerEntries)).toEqual(dividendSourceRows(expected.dividendLedgerEntries));
        expect(dividendSourceRows(store.accounting.facts.dividendLedgerEntries)).toEqual(dividendSourceRows(memoryStore.accounting.facts.dividendLedgerEntries));
        expect(completeSourceRows(store.accounting.facts)).toEqual(completeSourceRows(postgresBaseline));
        expect(completeSourceRows(memoryStore.accounting.facts)).toEqual(completeSourceRows(expected));
        await persistence.saveStore(store); await reopen();
        expect(await rawSources()).toEqual(raw);
      }
      const final = await persistence.loadStore("user-1"); expect(final.accounting.facts.tradeEvents).toEqual(expected.tradeEvents); expect(cashSourceRows(final.accounting.facts.cashLedgerEntries)).toEqual(cashSourceRows(expected.cashLedgerEntries));
      expect(completeSourceRows(final.accounting.facts)).toEqual(completeSourceRows(postgresBaseline));
    } finally { await memory.close(); }
  });
  it("[PG native microseconds]: distinct six-digit source instants → exact domain/raw SQL preservation and ordering through three saves and replay", async () => {
    const { memory } = await seedSources();
    try {
      for (const [id, fraction] of [["synthetic-instant-first", "123456"], ["synthetic-instant-second", "123457"]]) {
        await pool.query("UPDATE trade_events SET trade_timestamp=$1::timestamp,booked_at=$2::timestamp WHERE id=$3", [`2026-01-02 00:30:45.${fraction}`, `2026-01-03 03:04:05.${fraction}`, id]);
        await pool.query("UPDATE cash_ledger_entries SET booked_at=$1::timestamp WHERE related_trade_event_id=$2", [`2026-01-03 03:04:05.${fraction}`, id]);
      }
      await pool.query("UPDATE dividend_ledger_entries SET booked_at='2026-01-20 04:05:06.123456'::timestamp WHERE id='synthetic-instant-dividend-post'");
      const raw = await rawSources();
      expect(raw.trades.map(row => [row.trade_timestamp, row.booked_at])).toEqual([
        ["2026-01-02 00:30:45.123456", "2026-01-03 03:04:05.123456"],
        ["2026-01-02 00:30:45.123457", "2026-01-03 03:04:05.123457"],
      ]);
      const loaded = await persistence.loadStore("user-1");
      expect(loaded.accounting.facts.tradeEvents.map(trade => [trade.id, trade.tradeTimestamp, trade.bookedAt])).toEqual([
        ["synthetic-instant-first", "2026-01-02T00:30:45.123456Z", "2026-01-03T03:04:05.123456Z"],
        ["synthetic-instant-second", "2026-01-02T00:30:45.123457Z", "2026-01-03T03:04:05.123457Z"],
      ]);
      expect(loaded.accounting.facts.dividendLedgerEntries.find(row => row.id === "synthetic-instant-dividend-post")!.bookedAt).toBe("2026-01-20T04:05:06.123456Z");
      await memory.saveStore(structuredClone(loaded));
      for (let cycle = 0; cycle < 3; cycle++) {
        const store = await persistence.loadStore("user-1");
        expect(completeSourceRows(store.accounting.facts)).toEqual(completeSourceRows(loaded.accounting.facts));
        expect(completeSourceRows(store.accounting.facts)).toEqual(completeSourceRows((await memory.loadStore("user-1")).accounting.facts));
        await persistence.saveStore(store); await reopen();
        expect(await rawSources()).toEqual(raw);
        expect((await pool.query("SELECT id FROM trade_events ORDER BY trade_timestamp,booking_sequence,id")).rows.map(row => row.id)).toEqual(["synthetic-instant-first", "synthetic-instant-second"]);
      }
      await commitPositionReplay(persistence, "user-1", accountId, "SYNTH", { marketCode: "TW" });
      const replayed = await persistence.loadStore("user-1");
      expect(replayed.accounting.facts.tradeEvents).toEqual(loaded.accounting.facts.tradeEvents);
      expect(replayed.accounting.facts.dividendLedgerEntries).toEqual(loaded.accounting.facts.dividendLedgerEntries);
      // Trade settlements are rebuilt projections. Replay changes their IDs
      // once while retaining the native booking instant and trade linkage.
      const replayedCash = raw.cash
        .map(row => row.related_trade_event_id ? { ...row, id: `cash-replay-${row.related_trade_event_id}` } : row)
        .sort((left, right) => left.id.localeCompare(right.id));
      expect(await rawSources()).toEqual({ ...raw, cash: replayedCash });
    } finally { await memory.close(); }
  });
  it("[PG immutable capital replay]: A amendment then three saves and no-op replay → UTC trade/dividend sources and current action/cash instants never drift", async () => {
    const { memory, expected } = await seedSources();
    try {
      const postgresDividendBaseline = structuredClone((await persistence.loadStore("user-1")).accounting.facts.dividendLedgerEntries);
      const inputA = capitalReductionInput(accountId, { confirmedWholeQuantity: 3 }); inputA.announcement = { ...inputA.announcement, eventId: "synthetic-instant-A", officialReference: "synthetic-instant-source-A", ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10" };
      const inputB = capitalReductionInput(accountId, { confirmedWholeQuantity: 1 }); inputB.announcement = { ...inputA.announcement, eventId: "synthetic-instant-B", officialReference: "synthetic-instant-source-B", reductionDate: "2026-03-01", suspensionStartDate: "2026-03-02", suspensionEndDate: "2026-03-05", exchangeRecordDate: "2026-03-04", conversionDate: "2026-03-06", scheduledPaymentDate: "2026-03-10" };
      const actionA = await postCapitalReduction(persistence, inputA); await postCapitalReduction(persistence, inputB);
      const before = structuredClone(await persistence.loadStore("user-1")); await memory.saveStore(structuredClone(before));
      const amendment = amendInput(actionA, { operation: "AMEND", announcement: { ...inputA.announcement, version: 2, repaymentPerOldShare: "20" } });
      await postCapitalReduction(persistence, amendment); await postCapitalReduction(memory, amendment);
      const current = structuredClone(await persistence.loadStore("user-1")), memoryCurrent = await memory.loadStore("user-1"), raw = await rawSources();
      expect(current.accounting.facts.tradeEvents).toEqual(expected.tradeEvents); expect(dividendSourceRows(current.accounting.facts.dividendLedgerEntries)).toEqual(dividendSourceRows(expected.dividendLedgerEntries));
      expect(current.accounting.facts.dividendLedgerEntries).toEqual(postgresDividendBaseline);
      expect(dividendSourceRows(current.accounting.facts.dividendLedgerEntries)).toEqual(dividendSourceRows(memoryCurrent.accounting.facts.dividendLedgerEntries));
      expect(current.accounting.facts.tradeEvents).toEqual(memoryCurrent.accounting.facts.tradeEvents);
      expect(current.accounting.facts.capitalReductions!.actions.map(action => action.calculation)).toEqual(memoryCurrent.accounting.facts.capitalReductions!.actions.map(action => action.calculation));
      expect(current.accounting.facts.capitalReductions!.actions.find(action => action.eventId === inputB.announcement.eventId)!.calculation).toMatchObject({ wholeCostAmount: 300, fractionalCostAmount: 150 });
      for (let cycle = 0; cycle < 3; cycle++) {
        await persistence.saveStore(await persistence.loadStore("user-1")); await reopen();
        const reloaded = await persistence.loadStore("user-1"); expect(reloaded.accounting.facts.tradeEvents).toEqual(expected.tradeEvents); expect(dividendSourceRows(reloaded.accounting.facts.dividendLedgerEntries)).toEqual(dividendSourceRows(expected.dividendLedgerEntries)); expect(reloaded.accounting.facts.dividendLedgerEntries).toEqual(postgresDividendBaseline);
        expect(reloaded.accounting.facts.positionActions).toEqual(current.accounting.facts.positionActions); expect(reloaded.accounting.facts.cashLedgerEntries).toEqual(current.accounting.facts.cashLedgerEntries); expect(await rawSources()).toEqual(raw);
      }
      await commitPositionReplay(persistence, "user-1", accountId, "SYNTH", { marketCode: "TW" });
      const repeated = await persistence.loadStore("user-1"); expect(repeated.accounting.facts.tradeEvents).toEqual(expected.tradeEvents); expect(dividendSourceRows(repeated.accounting.facts.dividendLedgerEntries)).toEqual(dividendSourceRows(expected.dividendLedgerEntries)); expect(repeated.accounting.facts.dividendLedgerEntries).toEqual(postgresDividendBaseline);
      expect(repeated.accounting.facts.positionActions).toEqual(current.accounting.facts.positionActions); expect(await rawSources()).toEqual(raw);
      expect(repeated.accounting.facts.capitalReductions!.replayAudits).toEqual(current.accounting.facts.capitalReductions!.replayAudits);
    } finally { await memory.close(); }
  });
  it("[PG rounded sources]: staged native instants and raw conversion evidence survive reload and replay", async () => {
    const store = await persistence.loadStore("user-1");
    for (const [id, sequence, tradeTimestamp] of [
      ["synthetic-half-even-lower", 2, "2026-01-02T00:00:00.1234565Z"],
      ["synthetic-half-even-upper", 1, "2026-01-02T08:00:00.1234575+08:00"],
    ] as const) {
      createTransaction(store, "user-1", { id, accountId, ticker: "SYNTH", marketCode: "TW", type: "BUY", quantity: 3, unitPrice: 100, priceCurrency: "TWD", tradeDate: "2026-01-02", tradeTimestamp, bookingSequence: sequence, commissionAmount: 0, taxAmount: 0, isDayTrade: false });
    }
    expect(store.accounting.facts.tradeEvents.map(trade => trade.tradeTimestamp)).toEqual([
      "2026-01-02T00:00:00.123456Z", "2026-01-02T00:00:00.123458Z",
    ]);
    await persistence.saveStore(store);
    const input = capitalReductionInput(accountId, { confirmedWholeQuantity: 3 });
    const conversion = "2026-02-06T08:30:00.12345651+08:00";
    input.announcement = { ...input.announcement, ratioNumerator: "1", ratioDenominator: "2", repaymentPerOldShare: "10", conversionTimestamp: conversion };
    await postCapitalReduction(persistence, input);
    const before = await persistence.loadStore("user-1");
    const raw = await rawSources();
    expect(raw.actions).toEqual([expect.objectContaining({ action_date: "2026-02-06", action_timestamp: "2026-02-06 00:30:00.123457" })]);
    expect(before.accounting.facts.capitalReductions!.actions[0]!.revisions[0]!.input.announcement.conversionTimestamp).toBe(conversion);
    await reopen();
    await commitPositionReplay(persistence, "user-1", accountId, "SYNTH", { marketCode: "TW" });
    const replayed = await persistence.loadStore("user-1");
    expect(await rawSources()).toEqual(raw);
    expect(completeSourceRows(replayed.accounting.facts)).toEqual(completeSourceRows(before.accounting.facts));
    expect(replayed.accounting.facts.capitalReductions!.actions[0]).toMatchObject({ calculation: { wholeQuantity: 3, wholeCostAmount: 540 }, revisions: before.accounting.facts.capitalReductions!.actions[0]!.revisions });
    expect(replayed.accounting.facts.capitalReductions!.replayAudits).toEqual(before.accounting.facts.capitalReductions!.replayAudits);
  });
  it("[PG TIMESTAMPTZ offset control]: draft +08 input → exact known UTC instant and DATE survive repeated row/full-store saves", async () => {
    await persistence.saveAiTransactionDraftBatch({ id: "synthetic-instant-draft", ownerUserId: "user-1", createdByUserId: "user-1", sourceChannel: "web", status: "open", version: 1, rowCount: 1, unsupportedCount: 0, createdAt: "2026-01-03T11:04:05.678+08:00", updatedAt: "2026-01-03T11:04:05.679+08:00" });
    await persistence.saveAiTransactionDraftRow({ id: "synthetic-instant-draft-row", batchId: "synthetic-instant-draft", ownerUserId: "user-1", rowNumber: 1, state: "ready", version: 1, accountId, ticker: "SYNTH", marketCode: "TW", tradeType: "BUY", quantity: 1, unitPrice: 10, priceCurrency: "TWD", tradeDate: "2026-01-02", settlementDate: "2026-01-05", purchaseMethod: "RECURRING", note: "January allocation", tradeTimestamp: "2026-01-02T08:30:45.678+08:00", bookingSequence: 1, isDayTrade: false, commissionAmount: 0, taxAmount: 0, feesSource: "MANUAL", createdAt: "2026-01-03T11:04:05.678+08:00", updatedAt: "2026-01-03T11:04:05.679+08:00" });
    for (let cycle = 0; cycle < 3; cycle++) {
      const aggregate = (await persistence.getAiTransactionDraftBatch("synthetic-instant-draft"))!, row = aggregate.rows[0]!;
      expect(aggregate.batch).toMatchObject({ createdAt: "2026-01-03T03:04:05.678Z", updatedAt: "2026-01-03T03:04:05.679Z" });
      expect(row).toMatchObject({ settlementDate: "2026-01-05", purchaseMethod: "RECURRING", note: "January allocation" });
      expect(row).toMatchObject({ tradeDate: "2026-01-02", tradeTimestamp: "2026-01-02T00:30:45.678Z", createdAt: "2026-01-03T03:04:05.678Z", updatedAt: "2026-01-03T03:04:05.679Z" });
      expect((await pool.query("SELECT trade_date::text, to_char(trade_timestamp AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.MS') AS instant FROM ai_transaction_draft_rows WHERE id='synthetic-instant-draft-row'")).rows).toEqual([{ trade_date: "2026-01-02", instant: "2026-01-02T00:30:45.678" }]);
      await persistence.saveAiTransactionDraftRow({ ...row, expectedVersion: row.version, version: row.version + 1 });
      await persistence.saveStore(await persistence.loadStore("user-1")); await reopen();
    }
  });
});
