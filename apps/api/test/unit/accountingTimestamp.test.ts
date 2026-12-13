import { describe, expect, it } from "vitest";
import { isoDateTimeSchema } from "../../src/validation/isoDateTime.js";
import { normalizeAccountingTimestamp, normalizeExecutableAccountingTimestamp, compareAccountingTimestamps } from "../../src/services/accountingTimestamp.js";
import { MemoryPersistence } from "../../src/persistence/memory.js";
import { commitPositionReplay } from "../../src/services/replayPositionHistory.js";
import type { BookedTradeEvent } from "../../src/types/store.js";

describe("accounting timestamp precision", () => {
  it.each([
    ["2026-01-02 00:30:45.123456", "2026-01-02T00:30:45.123456Z"],
    ["2026-01-02T00:30:45.123000Z", "2026-01-02T00:30:45.123Z"],
    ["2026-01-02T00:00:00.123457+08:00", "2026-01-01T16:00:00.123457Z"],
    ["2026-01-02T00:00:00.123456-05:30", "2026-01-02T05:30:00.123456Z"],
    ["1969-12-31T23:59:59.999999Z", "1969-12-31T23:59:59.999999Z"],
    ["2026-01-02 00:30:45.1", "2026-01-02T00:30:45.100Z"],
  ])("[source %s]: UTC normalization → exact instant %s", (input, expected) => {
    expect(normalizeAccountingTimestamp(input)).toBe(expected);
    expect(normalizeAccountingTimestamp(expected)).toBe(expected);
  });

  it.each([
    ["2026-01-02T00:30:45.123Z", "2026-01-02T00:30:45.123001Z"],
    ["2026-01-02T00:30:45.123456Z", "2026-01-02T00:30:45.123457Z"],
    ["2026-01-02T08:30:45.123+08:00", "2026-01-02T00:30:45.123001Z"],
    ["2026-01-01T19:00:45.123456-05:30", "2026-01-02T00:30:45.123457Z"],
    ["1969-12-31T23:59:59.999999Z", "1970-01-01T00:00:00.000Z"],
  ])("[chronology %s]: compare later %s → microsecond order survives mixed precision and offsets", (earlier, later) => {
    expect(compareAccountingTimestamps(earlier, later)).toBe(-1);
    expect(compareAccountingTimestamps(later, earlier)).toBe(1);
  });

  it("[equal instants]: SQL UTC, milliseconds and offset microseconds → leave caller tie-breaks equal", () => {
    const instant = "2026-01-02T00:30:45.123Z";
    expect(compareAccountingTimestamps(instant, "2026-01-02 00:30:45.123000")).toBe(0);
    expect(compareAccountingTimestamps(instant, "2026-01-02T08:30:45.123000+08:00")).toBe(0);
    expect(normalizeAccountingTimestamp(new Date(instant))).toBe(instant);
  });

  it("[missing timestamp]: explicit absence → retains empty-first legacy ordering", () => {
    expect(compareAccountingTimestamps(undefined, null)).toBe(0);
    expect(compareAccountingTimestamps(undefined, "2026-01-02T00:30:45.123001Z")).toBe(-1);
    expect(compareAccountingTimestamps("2026-01-02T00:30:45.123Z", null)).toBe(1);
  });

  it("[compatible ingress precision]: seven to nine digits → accepts and orders exact application instants", () => {
    const sevenDigits = "2026-01-02T00:30:45.1234567Z";
    const equivalentNineDigits = "2026-01-02T00:30:45.123456700Z";
    const oneNanosecondLater = "2026-01-02T00:30:45.123456701Z";
    expect(normalizeAccountingTimestamp(sevenDigits)).toBe(equivalentNineDigits);
    expect(normalizeAccountingTimestamp(oneNanosecondLater)).toBe(oneNanosecondLater);
    expect(compareAccountingTimestamps(sevenDigits, equivalentNineDigits)).toBe(0);
    expect(compareAccountingTimestamps(sevenDigits, oneNanosecondLater)).toBe(-1);
  });

  it("preserves accepted public datetime spellings with omitted seconds or finer fractions", () => {
    const input = isoDateTimeSchema;
    expect(input.parse("2026-02-06T08:30+0800")).toBe("2026-02-06T08:30+0800");
    expect(input.safeParse("2026-02-30T08:30Z").success).toBe(false);
    const minute = input.parse("2026-02-06T08:30+08:00");
    const earlier = input.parse("2026-02-06T00:30:00.1234567891Z");
    const later = input.parse("2026-02-06T00:30:00.1234567892Z");
    expect(normalizeAccountingTimestamp(minute)).toBe("2026-02-06T00:30:00.000Z");
    expect(compareAccountingTimestamps(minute, "2026-02-06T00:30:00Z")).toBe(0);
    expect(normalizeAccountingTimestamp(earlier)).toBe(earlier);
    expect(compareAccountingTimestamps(earlier, later)).toBe(-1);
  });

  it.each([
    ["2026-02-06T08:30:00.1234565000+08:00", "2026-02-06T00:30:00.123456Z"],
    ["2026-02-06T00:30:00.1234575Z", "2026-02-06T00:30:00.123458Z"],
    ["2026-02-06T00:30:00.1234565001Z", "2026-02-06T00:30:00.123457Z"],
    ["1969-12-31T23:59:59.9999995Z", "1970-01-01T00:00:00.000Z"],
  ])("rounds an executable timestamp %s to the native instant %s", (raw, expected) => {
    expect(normalizeExecutableAccountingTimestamp(raw)).toBe(expected);
    expect(normalizeExecutableAccountingTimestamp(expected)).toBe(expected);
    expect(normalizeAccountingTimestamp(raw)).not.toBe(expected);
  });

  it("[real replay chronology]: BUY then SELL one microsecond later with reversed sequence → consumes exact BUY cost", async () => {
    const persistence = new MemoryPersistence();
    try {
      await persistence.upsertInstruments("user-1", [{ ticker: "SYNTH", type: "STOCK", marketCode: "TW" }]);
      const store = await persistence.loadStore("user-1");
      const accountId = store.accounts[0]!.id;
      const buy: BookedTradeEvent = {
        id: "synthetic-micro-buy", userId: "user-1", accountId, ticker: "SYNTH", marketCode: "TW", instrumentType: "STOCK", type: "BUY", quantity: 1, unitPrice: 10, priceCurrency: "TWD", tradeDate: "2026-01-02", tradeTimestamp: "2026-01-02T00:30:45.123Z", bookingSequence: 99, commissionAmount: 0, taxAmount: 0, isDayTrade: false, feeSnapshot: store.feeProfiles[0]!, bookedAt: "2026-01-02T00:30:45.123Z",
      };
      const sell: BookedTradeEvent = { ...buy, id: "synthetic-micro-sell", type: "SELL", unitPrice: 20, tradeTimestamp: "2026-01-02T00:30:45.123001Z", bookingSequence: 1, bookedAt: "2026-01-02T00:30:45.123001Z" };
      store.accounting.facts.tradeEvents.push(sell, buy);
      await persistence.saveStore(store);
      await commitPositionReplay(persistence, "user-1", accountId, "SYNTH", { marketCode: "TW" });
      const replayed = await persistence.loadStore("user-1");
      expect(replayed.accounting.projections.lotAllocations).toEqual([
        expect.objectContaining({ tradeEventId: sell.id, lotId: `lot-${buy.id}`, allocatedQuantity: 1, allocatedCostAmount: 10 }),
      ]);
      expect(replayed.accounting.facts.tradeEvents.find(trade => trade.id === sell.id)).toMatchObject({ realizedPnlAmount: 10, realizedPnlCurrency: "TWD", tradeTimestamp: sell.tradeTimestamp, bookingSequence: 1 });
      expect(replayed.accounting.facts.tradeEvents.find(trade => trade.id === buy.id)).toMatchObject({ tradeTimestamp: buy.tradeTimestamp, bookingSequence: 99 });
      expect(replayed.accounting.projections.lots.reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(0);
      expect(replayed.accounting.facts.cashLedgerEntries.reduce((sum, cash) => sum + cash.amount, 0)).toBe(10);
    } finally { await persistence.close(); }
  });
});
