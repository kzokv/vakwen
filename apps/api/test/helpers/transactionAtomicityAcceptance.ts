import { setRewardFunding } from "./rewardFunding.js";
import { draftContext } from "./draftContext.js";
import { createTransactionDraftBatch, getTransactionDraftPostingPreview, updateTransactionDraftRows, postTransactionDraftRows } from "../../src/services/mcpDrafts.js";
import { walkPositionHistory } from "../../src/services/snapshotGeneration.js";
import { buildCurrencyWalletSnapshots } from "../../src/services/currencyWalletSnapshotBuilder.js";
import { randomUUID } from "node:crypto";
import { expect, vi } from "vitest";
import type { buildApp } from "../../src/app.js";
import { createDividendEvent } from "../../src/services/dividends.js";
import { executeReplayRun, previewReplayPortfolioPositions } from "../../src/services/mcpPortfolioMaintenance.js";
import {
  confirmPostedTransactionMutation,
  dispatchPostedTransactionMutationRebuild,
  previewPostedTransactionUpdateBatch,
} from "../../src/services/postedTransactionMutations.js";
import { createTransaction } from "../../src/services/portfolio.js";
import { replayPositionHistory, scheduleReplayWithRetry } from "../../src/services/replayPositionHistory.js";
import type { TransactionType } from "./fixtures.js";
import {
  rewardPurchaseFixture,
  dividendPostingPayload,
  dividendPostingUpdatePayload,
  transactionPayload,
} from "./fixtures.js";

type TestApp = Awaited<ReturnType<typeof buildApp>>;

const ticker = "8477";
const zeroCharges = { commissionAmount: 0, taxAmount: 0 };
const replayDrainTimeoutMs = 15_000;

async function postTrade(
  app: TestApp,
  accountId: string,
  idempotencyKey: string,
  overrides: Parameters<typeof transactionPayload>[0],
) {
  return app.inject({
    method: "POST",
    url: "/portfolio/transactions",
    headers: { "idempotency-key": idempotencyKey },
    payload: transactionPayload({ accountId, ticker, ...zeroCharges, ...overrides }),
  });
}

function gateNextTransactionWrite(app: TestApp): {
  entered: Promise<void>;
  release: () => void;
  restore: () => void;
} {
  const persistence = app.persistence;
  const original = persistence.withTransactionWriteLock.bind(persistence);
  let signalEntered!: () => void;
  let release!: () => void;
  let gateOpen = false;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  persistence.withTransactionWriteLock = (async (ownerUserId, execute) => original(
    ownerUserId,
    async (writer) => {
      if (!gateOpen) {
        gateOpen = true;
        signalEntered();
        await released;
      }
      return execute(writer);
    },
  )) as typeof persistence.withTransactionWriteLock;

  return {
    entered,
    release,
    restore: () => {
      persistence.withTransactionWriteLock = original;
    },
  };
}

function interceptScheduledReplay(app: TestApp, accountId: string): {
  waitForSettled: (count: number) => Promise<void>;
  arm: (expectedReplayCount: number) => void;
  waitForArmedStart: () => Promise<void>;
  drain: () => Promise<void>;
} {
  const eventBus = app.eventBus;
  const original = eventBus.publishEvent.bind(eventBus);
  let settled = 0;
  let blocked = 0;
  let armed = false;
  let expected = 0;
  let settledAtArm = 0;
  let release!: () => void;
  const settledWaiters: Array<{ count: number; resolve: () => void }> = [];
  const startedWaiters: Array<() => void> = [];
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const isTerminal = (type: string, data: {
    accountId?: string;
    ticker?: string;
    retriesExhausted?: boolean;
  }) => type === "recompute_complete"
    || (type === "recompute_failed" && data.retriesExhausted === true);
  const unsubscribe = eventBus.subscribe("user-1", (event) => {
    const data = event.data as {
      accountId?: string;
      ticker?: string;
      retriesExhausted?: boolean;
    };
    if (!isTerminal(event.type, data) || data.accountId !== accountId || data.ticker !== ticker) return;
    settled += 1;
    for (const waiter of settledWaiters.filter((candidate) => settled >= candidate.count)) waiter.resolve();
  });

  eventBus.publishEvent = (async (userId, type, rawData) => {
    const data = rawData as {
      accountId?: string;
      ticker?: string;
      retriesExhausted?: boolean;
    };
    const isAcceptanceScope = userId === "user-1"
      && data.accountId === accountId
      && data.ticker === ticker
      && isTerminal(type, data);
    if (isAcceptanceScope && armed && blocked < expected) {
      blocked += 1;
      if (blocked >= expected) {
        for (const signalStarted of startedWaiters) signalStarted();
      }
      await released;
    }
    return original(userId, type, rawData);
  }) as typeof eventBus.publishEvent;

  return {
    waitForSettled: async (count) => {
      if (settled >= count) return;
      await new Promise<void>((resolve) => settledWaiters.push({ count, resolve }));
    },
    arm: (expectedReplayCount) => {
      expected = expectedReplayCount;
      settledAtArm = settled;
      armed = true;
    },
    waitForArmedStart: async () => {
      if (blocked >= expected) return;
      await new Promise<void>((resolve) => startedWaiters.push(resolve));
    },
    drain: async () => {
      release();
      try {
        if (armed) {
          const terminalReplay = new Promise<void>((resolve) => {
            const count = settledAtArm + expected;
            if (settled >= count) resolve();
            else settledWaiters.push({ count, resolve });
          });
          let timeout: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              terminalReplay,
              new Promise<never>((_, reject) => {
                timeout = setTimeout(
                  () => reject(new Error(`timed out waiting for ${expected} armed replay(s) to settle`)),
                  replayDrainTimeoutMs,
                );
              }),
            ]);
          } finally {
            if (timeout) clearTimeout(timeout);
          }
        }
      } finally {
        eventBus.publishEvent = original;
        unsubscribe();
      }
    },
  };
}

function gateNextBackgroundReplayCommit(app: TestApp): {
  entered: Promise<void>;
  release: () => void;
  restore: () => void;
} {
  const persistence = app.persistence;
  const original = persistence.withTransactionWriteLock.bind(persistence);
  let signalEntered!: () => void;
  let release!: () => void;
  let gateOpen = false;
  const entered = new Promise<void>((resolve) => {
    signalEntered = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });

  persistence.withTransactionWriteLock = (async (ownerUserId, execute) => original(
    ownerUserId,
    async (writer) => execute({
      ...writer,
      saveReplayedPositionScope: async (...args) => {
        const input = args[2];
        const isBackgroundReplay = !input.newTradeEventId && !input.newPositionActionId;
        if (isBackgroundReplay && !gateOpen) {
          gateOpen = true;
          signalEntered();
          await released;
        }
        return writer.saveReplayedPositionScope(...args);
      },
    }),
  )) as typeof persistence.withTransactionWriteLock;

  return {
    entered,
    release,
    restore: () => {
      persistence.withTransactionWriteLock = original;
    },
  };
}

export async function verifyIncreasingActionSellRace(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  let gate: ReturnType<typeof gateNextTransactionWrite> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "rr1-increase-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-01-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);
    replay.arm(2);
    gate = gateNextTransactionWrite(app);

    const actionPromise = app.inject({
      method: "POST",
      url: "/corporate-actions",
      payload: {
        accountId,
        ticker,
        actionType: "SPLIT",
        numerator: 2,
        denominator: 1,
        actionDate: "2026-01-02",
      },
    });
    await gate.entered;
    const sellPromise = postTrade(app, accountId, "rr1-increase-sell", {
      quantity: 15,
      unitPrice: 120,
      tradeDate: "2026-01-03",
      type: "SELL" as TransactionType,
    });
    gate.release();

    const [action, sell] = await Promise.all([actionPromise, sellPromise]);
    expect(action.statusCode).toBe(200);
    expect(sell.statusCode).toBe(200);
    await replay.waitForArmedStart();

    const actionId = action.json().id as string;
    const sellId = sell.json().id as string;
    assertFinalState = async () => {
      const store = await app.persistence.loadStore("user-1");
      expect(store.accounting.facts.positionActions).toContainEqual(
        expect.objectContaining({ id: actionId, actionType: "SPLIT", ratioNumerator: 2 }),
      );
      expect(store.accounting.facts.tradeEvents).toContainEqual(
        expect.objectContaining({ id: sellId, type: "SELL", quantity: 15 }),
      );
      const sellTrade = store.accounting.facts.tradeEvents.find((trade) => trade.id === sellId)!;
      const sellAllocations = store.accounting.projections.lotAllocations
        .filter((allocation) => allocation.tradeEventId === sellId);
      expect(sellAllocations.reduce((sum, allocation) => sum + allocation.allocatedQuantity, 0)).toBe(15);
      expect(sellTrade.realizedPnlAmount).toBeCloseTo(
        15 * 120 - sellAllocations.reduce((sum, allocation) => sum + allocation.allocatedCostAmount, 0),
        6,
      );
      expect(store.accounting.projections.lots
        .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
        .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(5);
    };
    for (let reload = 0; reload < 2; reload += 1) {
      await assertFinalState();
    }
  } finally {
    gate?.release();
    gate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyDecreasingActionSellRace(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  let gate: ReturnType<typeof gateNextTransactionWrite> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "rr1-decrease-buy", {
      quantity: 20,
      unitPrice: 100,
      tradeDate: "2026-02-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);
    replay.arm(1);
    gate = gateNextTransactionWrite(app);

    const actionPromise = app.inject({
      method: "POST",
      url: "/corporate-actions",
      payload: {
        accountId,
        ticker,
        actionType: "REVERSE_SPLIT",
        numerator: 1,
        denominator: 2,
        actionDate: "2026-02-02",
      },
    });
    await gate.entered;
    const sellPromise = postTrade(app, accountId, "rr1-decrease-sell", {
      quantity: 15,
      unitPrice: 120,
      tradeDate: "2026-02-03",
      type: "SELL" as TransactionType,
    });
    gate.release();

    const [action, sell] = await Promise.all([actionPromise, sellPromise]);
    expect(action.statusCode).toBe(200);
    expect(sell.statusCode).toBe(409);
    await replay.waitForArmedStart();
    expect(sell.json()).toMatchObject({
      error: "insufficient_quantity",
      metadata: { requestedQuantity: 15, availableQuantity: 10 },
    });

    const actionId = action.json().id as string;
    assertFinalState = async () => {
      const store = await app.persistence.loadStore("user-1");
      expect(store.accounting.facts.positionActions).toContainEqual(
        expect.objectContaining({ id: actionId, actionType: "REVERSE_SPLIT", ratioDenominator: 2 }),
      );
      expect(store.accounting.facts.tradeEvents.filter(
        (trade) => trade.ticker === ticker && trade.type === "SELL",
      )).toHaveLength(0);
      expect(store.accounting.projections.lotAllocations.filter(
        (allocation) => allocation.accountId === accountId && allocation.ticker === ticker,
      )).toHaveLength(0);
      expect(store.accounting.projections.lots
        .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
        .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(10);
    };
    for (let reload = 0; reload < 2; reload += 1) {
      await assertFinalState();
    }
  } finally {
    gate?.release();
    gate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyBackdatedSellReplayCommit(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const firstBuy = await postTrade(app, accountId, "rr2-buy-first", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-03-01",
    });
    const secondBuy = await postTrade(app, accountId, "rr2-buy-second", {
      quantity: 10,
      unitPrice: 200,
      tradeDate: "2026-03-02",
    });
    const laterSell = await postTrade(app, accountId, "rr2-sell-later", {
      quantity: 8,
      unitPrice: 300,
      tradeDate: "2026-03-10",
      type: "SELL" as TransactionType,
    });
    expect([firstBuy.statusCode, secondBuy.statusCode, laterSell.statusCode]).toEqual([200, 200, 200]);
    await replay.waitForSettled(3);
    replay.arm(1);

    const backdatedSell = await postTrade(app, accountId, "rr2-sell-backdated", {
      quantity: 5,
      unitPrice: 250,
      tradeDate: "2026-03-05",
      type: "SELL" as TransactionType,
    });
    expect(backdatedSell.statusCode).toBe(200);
    await replay.waitForArmedStart();

    const firstBuyId = firstBuy.json().id as string;
    const secondBuyId = secondBuy.json().id as string;
    const laterSellId = laterSell.json().id as string;
    const backdatedSellId = backdatedSell.json().id as string;

    assertFinalState = async () => {
      const store = await app.persistence.loadStore("user-1");
      const allocations = store.accounting.projections.lotAllocations
        .filter((allocation) => [backdatedSellId, laterSellId].includes(allocation.tradeEventId))
        .sort((left, right) => left.tradeEventId.localeCompare(right.tradeEventId) || left.lotId.localeCompare(right.lotId));
      expect(allocations).toHaveLength(3);
      expect(allocations).toEqual(expect.arrayContaining([
        expect.objectContaining({
          tradeEventId: backdatedSellId,
          lotId: `lot-${firstBuyId}`,
          allocatedQuantity: 5,
          allocatedCostAmount: 750,
        }),
        expect.objectContaining({
          tradeEventId: laterSellId,
          lotId: `lot-${firstBuyId}`,
          allocatedQuantity: 5,
          allocatedCostAmount: 750,
        }),
        expect.objectContaining({
          tradeEventId: laterSellId,
          lotId: `lot-${secondBuyId}`,
          allocatedQuantity: 3,
          allocatedCostAmount: 450,
        }),
      ]));

      expect(store.accounting.facts.tradeEvents).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: backdatedSellId, realizedPnlAmount: 500 }),
        expect.objectContaining({ id: laterSellId, realizedPnlAmount: 1200 }),
      ]));
      expect(store.accounting.projections.lots
        .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
        .sort((left, right) => left.id.localeCompare(right.id))).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: `lot-${firstBuyId}`, openQuantity: 0, totalCostAmount: 0 }),
        expect.objectContaining({ id: `lot-${secondBuyId}`, openQuantity: 7, totalCostAmount: 1050 }),
      ]));
    };
    for (let reload = 0; reload < 2; reload += 1) {
      await assertFinalState();
    }
  } finally {
    await replay.drain();
  }
  await assertFinalState?.();
}

async function seedStockDividendEvent(app: TestApp, eventId: string) {
  const store = await app.persistence.loadStore("user-1");
  const event = createDividendEvent(store, {
    id: eventId,
    ticker,
    eventType: "STOCK",
    exDividendDate: "2026-04-02",
    paymentDate: "2026-04-03",
    cashDividendPerShare: 0,
    cashDividendCurrency: "TWD",
    stockDividendPerShare: 0.1,
    source: "test",
  });
  await app.persistence.saveStore(store);
  return event;
}

function stockPostingPayload(accountId: string, dividendEventId: string, quantity: number) {
  return dividendPostingPayload({
    accountId,
    dividendEventId,
    receivedCashAmount: 0,
    receivedStockQuantity: quantity,
    deductions: [],
    sourceLines: [],
    sourceCompositionStatus: "unknown_pending_disclosure",
  });
}

function assertStockDividendSellState(
  app: TestApp,
  accountId: string,
  ledgerEntryId: string,
  sellId: string,
  expectedStockQuantity: number,
  expectedVersion: number,
  expectedSellQuantity: number,
  expectedOpenQuantity: number,
) {
  return app.persistence.loadStore("user-1").then((store) => {
    expect(store.accounting.facts.dividendLedgerEntries).toContainEqual(expect.objectContaining({
      id: ledgerEntryId,
      receivedStockQuantity: expectedStockQuantity,
      version: expectedVersion,
    }));
    expect(store.accounting.facts.positionActions).toContainEqual(expect.objectContaining({
      relatedDividendLedgerEntryId: ledgerEntryId,
      actionType: "STOCK_DIVIDEND",
      quantity: expectedStockQuantity,
    }));
    expect(store.accounting.facts.tradeEvents).toContainEqual(expect.objectContaining({
      id: sellId,
      type: "SELL",
      quantity: expectedSellQuantity,
    }));
    const sellTrade = store.accounting.facts.tradeEvents.find((trade) => trade.id === sellId)!;
    const sellAllocations = store.accounting.projections.lotAllocations
      .filter((allocation) => allocation.tradeEventId === sellId);
    expect(sellAllocations.reduce((sum, allocation) => sum + allocation.allocatedQuantity, 0))
      .toBe(expectedSellQuantity);
    expect(sellTrade.realizedPnlAmount).toBeCloseTo(
      expectedSellQuantity * 120
        - sellAllocations.reduce((sum, allocation) => sum + allocation.allocatedCostAmount, 0),
      6,
    );
    expect(store.accounting.projections.lots
      .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
      .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(expectedOpenQuantity);
  });
}

export async function verifyStockDividendCreationSellRace(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const event = await seedStockDividendEvent(app, `atomicity-stock-create-${randomUUID()}`);
  const replay = interceptScheduledReplay(app, accountId);
  let gate: ReturnType<typeof gateNextTransactionWrite> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "stock-create-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-04-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);
    replay.arm(2);
    gate = gateNextTransactionWrite(app);

    const postingPromise = app.inject({
      method: "POST",
      url: "/portfolio/dividends/postings",
      headers: { "idempotency-key": "stock-create-posting" },
      payload: stockPostingPayload(accountId, event.id, 5),
    });
    await gate.entered;
    const sellPromise = postTrade(app, accountId, "stock-create-sell", {
      quantity: 12,
      unitPrice: 120,
      tradeDate: "2026-04-04",
      type: "SELL" as TransactionType,
    });
    gate.release();

    const [posting, sell] = await Promise.all([postingPromise, sellPromise]);
    expect(posting.statusCode).toBe(200);
    expect(sell.statusCode).toBe(200);
    await replay.waitForArmedStart();
    const ledgerEntryId = posting.json().dividendLedgerEntry.id as string;
    const sellId = sell.json().id as string;
    assertFinalState = () => assertStockDividendSellState(app, accountId, ledgerEntryId, sellId, 5, 1, 12, 3);
    for (let reload = 0; reload < 2; reload += 1) {
      await assertFinalState();
    }
  } finally {
    gate?.release();
    gate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyStockDividendUpdateSellRace(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const event = await seedStockDividendEvent(app, `atomicity-stock-update-${randomUUID()}`);
  const replay = interceptScheduledReplay(app, accountId);
  let gate: ReturnType<typeof gateNextTransactionWrite> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "stock-update-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-04-01",
    });
    const initialPosting = await app.inject({
      method: "POST",
      url: "/portfolio/dividends/postings",
      headers: { "idempotency-key": "stock-update-initial-posting" },
      payload: stockPostingPayload(accountId, event.id, 2),
    });
    expect([buy.statusCode, initialPosting.statusCode]).toEqual([200, 200]);
    await replay.waitForSettled(2);
    replay.arm(2);
    gate = gateNextTransactionWrite(app);

    const initial = initialPosting.json().dividendLedgerEntry as { id: string; version: number };
    const updatePromise = app.inject({
      method: "POST",
      url: "/portfolio/dividends/postings",
      headers: { "idempotency-key": "stock-update-posting" },
      payload: dividendPostingUpdatePayload({
        ...stockPostingPayload(accountId, event.id, 10),
        dividendLedgerEntryId: initial.id,
        expectedVersion: initial.version,
      }),
    });
    await gate.entered;
    const sellPromise = postTrade(app, accountId, "stock-update-sell", {
      quantity: 15,
      unitPrice: 120,
      tradeDate: "2026-04-04",
      type: "SELL" as TransactionType,
    });
    gate.release();

    const [update, sell] = await Promise.all([updatePromise, sellPromise]);
    expect(update.statusCode).toBe(200);
    expect(sell.statusCode).toBe(200);
    await replay.waitForArmedStart();
    const ledgerEntryId = update.json().dividendLedgerEntry.id as string;
    expect(ledgerEntryId).toBe(initial.id);
    const sellId = sell.json().id as string;
    assertFinalState = () => assertStockDividendSellState(app, accountId, ledgerEntryId, sellId, 10, 2, 15, 5);
    for (let reload = 0; reload < 2; reload += 1) {
      await assertFinalState();
    }
  } finally {
    gate?.release();
    gate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyInvalidReplayWriterRollback(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  try {
    const buy = await postTrade(app, accountId, "invalid-writer-seed-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-05-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);
    const buyId = buy.json().id as string;
    const originalRealizedPnl = (await app.persistence.loadStore("user-1"))
      .accounting.facts.tradeEvents.find((trade) => trade.id === buyId)?.realizedPnlAmount;

    let releaseFailure!: () => void;
    let signalFailureEntered!: () => void;
    const failureEntered = new Promise<void>((resolve) => {
      signalFailureEntered = resolve;
    });
    const failureReleased = new Promise<void>((resolve) => {
      releaseFailure = resolve;
    });
    const failingWriter = app.persistence.withTransactionWriteLock("user-1", async (writer) => {
      signalFailureEntered();
      await failureReleased;
      const candidate = structuredClone(await writer.loadStore("user-1"));
      const seededTrade = candidate.accounting.facts.tradeEvents.find((trade) => trade.id === buyId);
      expect(seededTrade).toBeDefined();
      seededTrade!.realizedPnlAmount = 9_999;
      await writer.saveReplayedPositionScope("user-1", candidate.accounting, {
        accountId,
        ticker,
        marketCode: "TW",
        newTradeEventId: "missing-linked-trade",
      });
    });
    await failureEntered;

    const queuedWriter = app.persistence.withTransactionWriteLock("user-1", async (writer) => {
      const latest = await writer.loadStore("user-1");
      expect(latest.accounting.facts.tradeEvents.find((trade) => trade.id === buyId)?.realizedPnlAmount)
        .toBe(originalRealizedPnl);
      await writer.saveReplayedPositionScope("user-1", latest.accounting, {
        accountId,
        ticker,
        marketCode: "TW",
      });
      return "writer-reused";
    });
    releaseFailure();

    await expect(failingWriter).rejects.toThrow("missing-linked-trade");
    await expect(queuedWriter).resolves.toBe("writer-reused");
    const reloaded = await app.persistence.loadStore("user-1");
    expect(reloaded.accounting.facts.tradeEvents.find((trade) => trade.id === buyId)?.realizedPnlAmount)
      .toBe(originalRealizedPnl);
    expect(reloaded.accounting.facts.tradeEvents.some((trade) => trade.id === "missing-linked-trade")).toBe(false);
    expect(reloaded.accounting.projections.lots
      .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
      .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(10);
  } finally {
    await replay.drain();
  }
}

export async function verifyLockedReplayQueuesNewerWriter(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  let commitGate: ReturnType<typeof gateNextBackgroundReplayCommit> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "locked-replay-seed-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-06-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);

    commitGate = gateNextBackgroundReplayCommit(app);
    replay.arm(2);
    scheduleReplayWithRetry(app.persistence, app.eventBus, "user-1", accountId, ticker, {
      marketCode: "TW",
      snapshotFromDate: "2026-06-01",
    });
    await commitGate.entered;

    let sellSettled = false;
    const sellPromise = postTrade(app, accountId, "locked-replay-newer-sell", {
      quantity: 5,
      unitPrice: 120,
      tradeDate: "2026-06-02",
      type: "SELL" as TransactionType,
    }).finally(() => {
      sellSettled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(sellSettled).toBe(false);

    commitGate.release();
    const sell = await sellPromise;
    expect(sell.statusCode).toBe(200);
    await replay.waitForArmedStart();
    const sellId = sell.json().id as string;
    assertFinalState = async () => {
      const store = await app.persistence.loadStore("user-1");
      expect(store.accounting.facts.tradeEvents).toContainEqual(expect.objectContaining({
        id: sellId,
        type: "SELL",
        quantity: 5,
        realizedPnlAmount: 100,
      }));
      expect(store.accounting.projections.lotAllocations
        .filter((allocation) => allocation.tradeEventId === sellId)
        .reduce((sum, allocation) => sum + allocation.allocatedQuantity, 0)).toBe(5);
      expect(store.accounting.projections.lots
        .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
        .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(5);
    };
    await assertFinalState();
    await assertFinalState();
  } finally {
    commitGate?.release();
    commitGate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyMcpMaintenanceReplayQueuesNewerWriter(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  let commitGate: ReturnType<typeof gateNextBackgroundReplayCommit> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "mcp-maintenance-seed-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-07-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);

    const preview = await previewReplayPortfolioPositions({
      app,
      requestContext: {
        resolvedContext: {
          sessionUserId: "user-1",
          portfolioContextUserId: "user-1",
          shareId: null,
          shareCapabilities: [],
        },
        logger: app.log,
      },
    } as never, {
      accountIds: [accountId],
      tickerMarkets: [{ ticker, marketCode: "TW" }],
    });
    const runId = randomUUID();
    await app.persistence.createMcpReplayRun({
      id: runId,
      previewId: preview.id,
      sessionUserId: "user-1",
      portfolioContextUserId: "user-1",
      status: "queued",
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      scopes: preview.scopes.map((scope) => ({
        ...scope,
        status: "pending",
        errorMessage: null,
        replayedTradeCount: null,
        snapshotGenerationRunId: null,
        updatedAt: new Date().toISOString(),
      })),
    });

    commitGate = gateNextBackgroundReplayCommit(app);
    replay.arm(1);
    const maintenancePromise = executeReplayRun(app, "user-1", runId);
    await commitGate.entered;

    let newerWriteSettled = false;
    const newerBuyPromise = postTrade(app, accountId, "mcp-maintenance-newer-buy", {
      quantity: 5,
      unitPrice: 120,
      tradeDate: "2026-07-02",
    }).finally(() => {
      newerWriteSettled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(newerWriteSettled).toBe(false);

    commitGate.release();
    const [newerBuy] = await Promise.all([newerBuyPromise, maintenancePromise.then(() => undefined)]);
    expect(newerBuy.statusCode).toBe(200);
    await replay.waitForArmedStart();
    const newerBuyId = newerBuy.json().id as string;
    assertFinalState = async () => {
      const [store, run] = await Promise.all([
        app.persistence.loadStore("user-1"),
        app.persistence.getMcpReplayRun(runId),
      ]);
      expect(run).toMatchObject({
        status: "completed",
        scopes: [expect.objectContaining({ status: "succeeded" })],
      });
      expect(store.accounting.facts.tradeEvents).toContainEqual(expect.objectContaining({
        id: newerBuyId,
        type: "BUY",
        quantity: 5,
      }));
      expect(store.accounting.facts.tradeEvents
        .filter((trade) => trade.accountId === accountId && trade.ticker === ticker)).toHaveLength(2);
      expect(store.accounting.projections.lotAllocations
        .filter((allocation) => allocation.accountId === accountId && allocation.ticker === ticker)).toHaveLength(0);
      expect(store.accounting.projections.lots
        .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
        .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(15);
    };
    await assertFinalState();
    await assertFinalState();
  } finally {
    commitGate?.release();
    commitGate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyPostedMutationRebuildQueuesNewerWriter(app: TestApp): Promise<void> {
  const accountId = (await app.persistence.loadStore("user-1")).accounts[0]!.id;
  const replay = interceptScheduledReplay(app, accountId);
  let commitGate: ReturnType<typeof gateNextBackgroundReplayCommit> | undefined;
  let assertFinalState: (() => Promise<void>) | undefined;
  try {
    const buy = await postTrade(app, accountId, "posted-mutation-seed-buy", {
      quantity: 10,
      unitPrice: 100,
      tradeDate: "2026-08-01",
    });
    expect(buy.statusCode).toBe(200);
    await replay.waitForSettled(1);
    const tradeId = buy.json().id as string;

    const preview = await previewPostedTransactionUpdateBatch(app.persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      reason: "Correct booked quantity before a newer write",
      appBaseUrl: "http://localhost",
      items: [{ transactionId: tradeId, patch: { quantity: 12 } }],
    });
    const confirmed = await confirmPostedTransactionMutation(app.persistence, {
      ownerUserId: "user-1",
      actorUserId: "user-1",
      appBaseUrl: "http://localhost",
      confirmation: {
        previewId: preview.previewId,
        previewVersion: preview.previewVersion,
        operation: "update",
        fingerprint: preview.fingerprint,
        confirmationSummary: preview.confirmationSummary,
        confirmationDigest: preview.confirmationDigest,
      },
    });

    commitGate = gateNextBackgroundReplayCommit(app);
    replay.arm(1);
    const rebuildPromise = dispatchPostedTransactionMutationRebuild(app.persistence, {
      ownerUserId: "user-1",
      runId: confirmed.runId,
      eventBus: app.eventBus,
    });
    await commitGate.entered;

    let newerWriteSettled = false;
    const newerBuyPromise = postTrade(app, accountId, "posted-mutation-newer-buy", {
      quantity: 5,
      unitPrice: 120,
      tradeDate: "2026-08-02",
    }).finally(() => {
      newerWriteSettled = true;
    });
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(newerWriteSettled).toBe(false);

    commitGate.release();
    const [newerBuy] = await Promise.all([newerBuyPromise, rebuildPromise.then(() => undefined)]);
    expect(newerBuy.statusCode).toBe(200);
    await replay.waitForArmedStart();
    const newerBuyId = newerBuy.json().id as string;
    assertFinalState = async () => {
      const [store, run] = await Promise.all([
        app.persistence.loadStore("user-1"),
        app.persistence.getPostedTransactionMutationRun(confirmed.runId),
      ]);
      expect(run).toMatchObject({
        status: "completed",
        rebuildStatus: "completed",
        scopes: [expect.objectContaining({ status: "completed" })],
      });
      expect(store.accounting.facts.tradeEvents).toContainEqual(expect.objectContaining({
        id: tradeId,
        type: "BUY",
        quantity: 12,
      }));
      expect(store.accounting.facts.tradeEvents).toContainEqual(expect.objectContaining({
        id: newerBuyId,
        type: "BUY",
        quantity: 5,
      }));
      expect(store.accounting.projections.lotAllocations
        .filter((allocation) => allocation.accountId === accountId && allocation.ticker === ticker)).toHaveLength(0);
      expect(store.accounting.projections.lots
        .filter((lot) => lot.accountId === accountId && lot.ticker === ticker)
        .reduce((sum, lot) => sum + lot.openQuantity, 0)).toBe(17);
    };
    await assertFinalState();
    await assertFinalState();
  } finally {
    commitGate?.release();
    commitGate?.restore();
    await replay.drain();
  }
  await assertFinalState?.();
}

export async function verifyBrokerGrossReplay(app: TestApp) {
  await app.persistence.upsertInstruments("user-1", [{ ticker, type: "STOCK", marketCode: "TW", name: "Synthetic purchase" }]);
  const persistence = app.persistence;
  const store = await persistence.loadStore("user-1");
  const accountId = store.accounts[0]!.id;
  const trade = transactionPayload({ accountId, ticker, quantity: 37, unitPrice: 27.05, commissionAmount: 1, taxAmount: 0 });
  const legacy = createTransaction(store, store.userId, { ...trade, id: randomUUID() });
  const buy = createTransaction(store, store.userId, {
    ...trade, id: randomUUID(), tradeDate: "2026-01-02", brokerGrossAmount: 1000,
    note: "Recurring buy", purchaseMethod: "RECURRING", settlementDate: "2026-01-04",
  });
  expect(store.accounting.projections.lots.filter(lot => lot.ticker === ticker)
    .reduce((sum, lot) => sum + lot.totalCostAmount, 0)).toBe(2002.85);
  await persistence.saveAccountingStore(store.userId, store.accounting);
  await replayPositionHistory(persistence, store.userId, accountId, ticker, { marketCode: "TW" });
  const reloaded = await persistence.loadStore(store.userId);
  expect(reloaded.accounting.facts.tradeEvents.find(row => row.id === buy.id)).toMatchObject({
    unitPrice: 27.05, brokerGrossAmount: 1000, commissionAmount: 1,
    note: "Recurring buy", purchaseMethod: "RECURRING", settlementDate: "2026-01-04",
  });
  const debits = (id: string) => reloaded.accounting.facts.cashLedgerEntries
    .filter(row => row.relatedTradeEventId === id).map(row => row.amount);
  expect(debits(legacy.id)).toEqual([-1001.85]);
  expect(debits(buy.id)).toEqual([-1001]);
  createTransaction(reloaded, store.userId, {
    ...trade, id: randomUUID(), type: "SELL", tradeDate: "2026-01-05", quantity: 74, unitPrice: 30,
  });
  await persistence.saveAccountingStore(store.userId, reloaded.accounting);
  const replay = await replayPositionHistory(persistence, store.userId, accountId, ticker, { marketCode: "TW" });
  expect(replay.updatedHoldings).toMatchObject({ openQuantity: 0, totalRealizedPnl: 216.15 });

  const flat = await persistence.loadStore(store.userId);
  createTransaction(flat, store.userId, {
    ...trade, id: randomUUID(), tradeDate: "2026-01-06", quantity: 2, unitPrice: 10,
    brokerGrossAmount: 20, commissionAmount: 0.0042,
  });
  await persistence.saveAccountingStore(store.userId, flat.accounting);
  const reopened = await persistence.loadStore(store.userId);
  createTransaction(reopened, store.userId, {
    ...trade, id: randomUUID(), type: "SELL", tradeDate: "2026-01-07", quantity: 1, unitPrice: 11,
  });
  expect(reopened.accounting.projections.holdings.find(holding => holding.ticker === ticker))
    .toMatchObject({ quantity: 1, costBasisAmount: 10.0021 });
}

export async function verifyPointsPurchase(app: TestApp) {
  const persistence = app.persistence;
  await persistence.upsertInstruments("user-1", [{ ticker, type: "STOCK", marketCode: "TW", name: "Synthetic points" }]);
  const load = () => persistence.loadStore("user-1");
  const accountId = (await load()).accounts[0]!.id;
  const pointsFunding = { evidence: "USER_INSTRUCTION", currency: "TWD", cashAmount: 0, program: "Any issuer" };
  const payload = { ...transactionPayload({ accountId, ticker, quantity: 37, unitPrice: 27.05, commissionAmount: 1, taxAmount: 0 }),
    brokerGrossAmount: 1000, pointsFunding, tradeDate: "2026-01-02", settlementDate: "2026-01-05" };
  const post = (body: object, suffix = "") => app.inject({ method: "POST", url: "/portfolio/transactions" + suffix,
    headers: { "idempotency-key": randomUUID() }, payload: body });
  expect((await post(payload)).statusCode).toBe(403);
  await setRewardFunding(app.persistence);
  try {
    for (const invalid of [{ ...payload, type: "SELL" }, { ...payload, pointsFunding: { cashAmount: 0 } },
      { ...payload, cashAmount: 0, pointsFunding: undefined }, { ...payload, pointsFunding: { ...pointsFunding, currency: "USD" } },
      { ...payload, pointsFunding: { ...pointsFunding, amount: 999 } }]) {
      expect((await post(invalid)).statusCode).toBe(400);
    }
    const expected = { settlementAmount: 0, settlementAvailable: true, bookedCostAmount: 1001, pointsRedemptionAmount: 1001 };
    const preview = await post(payload, "/preview");
    expect(preview.json()).toMatchObject({ ...expected, calculatedGrossAmount: 1000.85, grossMismatch: true });
    const response = await post({ ...payload, capitalReductionPreviewId: preview.json().previewId,
      capitalReductionDependencyDigest: preview.json().capitalReductionDependencyDigest,
      capitalReductionConfirmationDigest: preview.json().confirmationDigest });
    expect(response.statusCode, response.body).toBe(200);
    const id = response.json().id;
    const verify = async () => {
      const store = await load();
      expect(store.accounting.facts.tradeEvents.filter(row => row.id === id)).toMatchObject([{ pointsFunding, tradeDate: payload.tradeDate }]);
      expect(store.accounting.facts.cashLedgerEntries.filter(row => row.relatedTradeEventId === id))
        .toMatchObject([{ amount: 0, entryType: "TRADE_SETTLEMENT_OUT", accountId }]);
      expect(store.accounting.projections.holdings.find(row => row.ticker === ticker)).toMatchObject({ quantity: 37, costBasisAmount: 1001 });
      return store;
    };
    const booked = await verify();
    const linked = booked.accounting.facts.cashLedgerEntries.find(row => row.relatedTradeEventId === id)!;
    for (const replacement of [[], [linked, { ...linked, id: randomUUID() }], [{ ...linked, amount: -1001 }],
      [{ ...linked, userId: "unrelated" }], [{ ...linked, currency: "USD" }]]) {
      const invalid = structuredClone(booked.accounting);
      invalid.facts.cashLedgerEntries = [...invalid.facts.cashLedgerEntries.filter(row => row.relatedTradeEventId !== id), ...replacement];
      await expect(persistence.saveAccountingStore(booked.userId, invalid)).rejects.toThrow(/settlement/i);
    }
    await persistence.saveStore(booked);
    await replayPositionHistory(persistence, booked.userId, accountId, ticker, { marketCode: "TW" });
    await verify();
    const history = await app.inject({ method: "GET", url: "/transactions/history" });
    expect(history.json().items.filter((row: {id: string}) => row.id === id)).toMatchObject([{ ...expected, tradeDate: payload.tradeDate }]);
  } finally {
    await setRewardFunding(app.persistence, []);
  }
}

export async function verifySplitPurchase(app: TestApp) {
  const persistence = app.persistence;
  await persistence.upsertInstruments("user-1", [{ ticker, type: "STOCK", marketCode: "TW", name: "Split purchase" }]);
  const load = () => persistence.loadStore("user-1");
  const accountId = (await load()).accounts[0]!.id;
  const pointsFunding = { evidence: "BROKER_STATEMENT", currency: "TWD", amount: 10 };
  const payload = { ...transactionPayload({ accountId, ticker, quantity: 1, unitPrice: 10, commissionAmount: 0.0125, taxAmount: 0 }),
    tradeDate: "2026-01-02", pointsFunding };
  const post = (body: object, suffix = "") => app.inject({ method: "POST", url: "/portfolio/transactions" + suffix,
    headers: { "idempotency-key": randomUUID() }, payload: body });
  await setRewardFunding(app.persistence);
  try {
    const expected = { funding: "SPLIT", settlementAmount: 0.0125, cashImpactAmount: -0.0125,
      pointsRedemptionAmount: 10, bookedCostAmount: 10.0125, cashSource: "DERIVED", redemptionSource: "BROKER" };
    const preview = await post(payload, "/preview");
    expect(preview.json()).toMatchObject(expected);
    for (const change of [{ amount: undefined }, { cashAmount: 0 }, { amount: 11 }, { cashAmount: 0.0124 },
      { cashAmount: -1 }, { cashAmount: 0.01251 }, { cashDerived: true }, { cashSource: "MANUAL" }, { redemptionSource: "DERIVED" }, { amount: 0 }]) {
      expect((await post({ ...payload, pointsFunding: { ...pointsFunding, ...change } })).statusCode).toBe(400);
    }
    const mixed = { ...pointsFunding, cashAmount: 0.0125, cashSource: "MANUAL" };
    expect((await post({ ...payload, pointsFunding: mixed }, "/preview")).json()).toMatchObject({
      cashSource: "MANUAL", redemptionSource: "BROKER",
    });
    const edited = { ...payload, pointsFunding: { ...pointsFunding, cashAmount: 1, amount: undefined } };
    expect((await post(edited, "/preview")).json()).toMatchObject({
      settlementAmount: 1, cashImpactAmount: -1, pointsRedemptionAmount: 9.0125, redemptionSource: "DERIVED",
    });
    expect((await post({ ...edited, capitalReductionPreviewId: preview.json().previewId,
      capitalReductionDependencyDigest: preview.json().capitalReductionDependencyDigest,
      capitalReductionConfirmationDigest: preview.json().confirmationDigest })).statusCode).toBe(409);
    const response = await post(payload);
    expect(response.json()).toMatchObject(expected);
    const booked = await load();
    await persistence.saveStore(booked);
    await replayPositionHistory(persistence, booked.userId, accountId, ticker, { marketCode: "TW" });
    const replayed = await load();
    const entry = replayed.accounting.facts.cashLedgerEntries.filter(row => row.relatedTradeEventId === response.json().id);
    expect(entry).toMatchObject([{ amount: -0.0125, entryType: "TRADE_SETTLEMENT_OUT" }]);
    const context = { userId: booked.userId, generatedAt: new Date().toISOString(), generationRunId: randomUUID() };
    const { trades } = await persistence.getSnapshotGenerationInputs(booked.userId, { accountId, ticker });
    expect(walkPositionHistory({ ...context, trades, accountId, ticker, marketCode: "TW", bars: [], dividends: [], fromDate: null }))
      .toMatchObject([{ costBasisNative: 10.0125 }]);
    const debits = (await persistence.getCashLedgerEntriesForWalletReplay(booked.userId)).filter(row => row.id === entry[0]!.id);
    expect(debits).toHaveLength(1);
    const repeated = Array.from({ length: 4 }, (_, i) => ({ ...debits[0]!, id: String(i) }));
    expect(buildCurrencyWalletSnapshots(repeated, context)).toMatchObject([{ balanceNative: -0.05 }]);
    entry[0]!.amount = -0.0124;
    await expect(persistence.saveAccountingStore(booked.userId, replayed.accounting)).rejects.toThrow(/settlement/i);
    const sale = await post({ ...payload, pointsFunding: undefined, type: "SELL", tradeDate: "2026-01-03", unitPrice: 12, commissionAmount: 0 });
    expect(sale.statusCode, sale.body).toBe(200);
    for (const funding of ["SPLIT", "WITH_CASH", "WITH_POINTS", "CASH_ONLY", "POINTS_ONLY"]) {
      const history = await app.inject({ method: "GET", url: "/transactions/history?funding=" + funding });
      expect(history.json().items).toMatchObject(funding.endsWith("_ONLY") ? [] : [expected]);
    }
    const zero = await post({ ...payload, tradeDate: "2026-01-04", commissionAmount: 0 });
    expect(zero.json()).toMatchObject({ funding: "POINTS_ONLY", settlementAmount: 0, cashImpactAmount: 0, cashSource: "DERIVED" });
  } finally {
    await setRewardFunding(app.persistence, []);
  }
}

export async function verifyRedemptions(app: TestApp) {
  const persistence = app.persistence;
  const userId = "user-1";
  await persistence.upsertInstruments(userId, [{ ticker, type: "STOCK", marketCode: "TW", name: "Synthetic rewards" }]);
  const accountId = (await persistence.loadStore(userId)).accounts[0]!.id;
  const post = (redemptions: object[], cashAmount: number | undefined, suffix = "") => app.inject({
    method: "POST", url: "/portfolio/transactions" + suffix, headers: { "idempotency-key": randomUUID() },
    payload: { ...transactionPayload({ accountId, ticker, quantity: 1, unitPrice: 1000, ...zeroCharges }),
      tradeDate: "2026-01-02", pointsFunding: { evidence: "USER_INSTRUCTION", currency: "TWD", cashAmount, redemptions } },
  });
  const first = { id: "first", kind: "INDIVIDUAL", program: "A", count: 3000, amount: 600, source: "BROKER" };
  const next = { id: "next", kind: "INDIVIDUAL", program: "B" };
  const aggregate = { id: "combined", kind: "AGGREGATE", amount: 900, programs: [{ program: "A" }, { program: "B", count: 150 }] };
  await setRewardFunding(app.persistence);
  try {
    const cases = [
      { lines: [first, next], cash: 100, expected: { pointsRedemptionAmount: 900, cashImpactAmount: -100,
        redemptions: [{ ...first, rate: 0.2 }, { ...next, amount: 300, source: "DERIVED", rate: null }] } },
      { lines: [aggregate], cash: undefined, expected: { pointsRedemptionAmount: 900, cashImpactAmount: -100,
        redemptions: [{ ...aggregate, source: "MANUAL", rate: null }] } },
      { lines: [first, { id: "unnamed", kind: "INDIVIDUAL", amount: 400 }], cash: 0, expected: {
        funding: "POINTS_ONLY", cashImpactAmount: 0, pointsRedemptionAmount: 1000,
        redemptions: [first, { id: "unnamed", amount: 400, source: "MANUAL" }] } },
    ];
    expect((await post([{ ...aggregate, programs: [{ count: 0.0001 }] }], 100, "/preview")).json())
      .toMatchObject({ redemptions: [{ programs: [{ count: 0.0001 }], amount: 900, rate: null }] });
    for (const { lines, cash, expected } of cases) {
      expect((await post(lines, cash, "/preview")).json()).toMatchObject(expected);
      expect((await post(lines, cash)).json()).toMatchObject(expected);
    }
    for (const invalid of [[], [first, { ...next, id: first.id }], [aggregate, next],
      [{ ...aggregate, rate: 1 }], [first, { ...next, amount: 299 }], [next, { ...next, id: "third" }]]) {
      expect((await post(invalid, 100)).statusCode).toBe(400);
    }
    await persistence.saveStore(await persistence.loadStore(userId));
    await replayPositionHistory(persistence, userId, accountId, ticker, { marketCode: "TW" });
    const invalid = (await persistence.loadStore(userId)).accounting;
    const combined = invalid.facts.tradeEvents.find(trade => trade.pointsFunding?.redemptions?.[0].kind === "AGGREGATE")!;
    combined.pointsFunding!.redemptions![0].amount = 899;
    await expect(persistence.saveAccountingStore(userId, invalid)).rejects.toThrow();
    const history = await app.inject({ method: "GET", url: "/transactions/history?funding=WITH_POINTS" });
    const items = history.json().items;
    expect(items).toHaveLength(3);
    const selected = await app.inject({ method: "GET", url: "/transactions/history?limit=1&tradeEventId=" + encodeURIComponent(items[2].id) });
    expect(selected.json()).toMatchObject({ total: 1, items: [items[2]] });
    for (const { expected } of cases) {
      expect(items).toContainEqual(expect.objectContaining({ ...expected, redemptionRate: null,
        redemptions: expected.redemptions.map(line => expect.objectContaining(line)) }));
    }
  } finally {
    await setRewardFunding(app.persistence, []);
  }
}

export async function verifyFundingRecompute(app: TestApp) {
  const { persistence } = app;
  const userId = "user-1";
  await persistence.upsertInstruments(userId, [{ ticker, type: "STOCK", marketCode: "TW", name: "Synthetic fee guard" }]);
  const store = await persistence.loadStore(userId);
  const account = store.accounts[0]!;
  const accountId = account.id;
  const profile = store.feeProfiles.find(row => row.id === account.feeProfileId)!;
  profile.minimumCommissionAmount = 1;
  const input = transactionPayload({ accountId, ticker, quantity: 1, unitPrice: 1000, tradeDate: "2026-01-05" });
  const pointsFunding = { evidence: "USER_INSTRUCTION" as const, currency: "TWD", cashAmount: 0,
    redemptions: [{ id: "a", kind: "INDIVIDUAL" as const, amount: 600 }, { id: "b", kind: "INDIVIDUAL" as const }] };
  const funded = createTransaction(store, userId, { ...input, id: randomUUID(), pointsFunding });
  const cash = createTransaction(store, userId, { ...input, id: randomUUID(), tradeDate: "2026-01-06" });
  expect(funded.commissionAmount).toBe(1);
  profile.minimumCommissionAmount = 3;
  await persistence.saveStore(store);
  const post = (action: string, payload: object) => app.inject({ method: "POST", url: "/portfolio/recompute/" + action, payload });
  const preview = await post("preview", { mode: "RECALCULATE_CALCULATED", accountId });
  const counts = { total: 2, excluded: 1, preserved: 1, changed: 1 };
  expect(preview.json()).toMatchObject({ counts, fundingExclusions: [{ tradeEventId: funded.id,
    confirmedAmount: 1001, differenceAmount: 2, reason: "FUNDING_SHORTFALL", proposedCommissionAmount: 3 }] });
  const { jobId, fingerprint } = preview.json();
  expect((await post("confirm", { jobId, fingerprint, fundingExclusions: [] })).statusCode).toBe(400);
  const result = await post("confirm", { jobId, fingerprint });
  expect(result.statusCode, result.body).toBe(200);
  expect(result.json()).toMatchObject({ counts, status: "CONFIRMED" });
  await expect.poll(async () => {
    const wallets = await persistence.getCurrencyWalletSnapshotsForAccount(userId, accountId, "2026-01-06", "2026-01-06");
    return wallets.find(row => row.currency === "TWD")?.balanceNative;
  }, { timeout: 10_000 }).toBe(-1003);
  await replayPositionHistory(persistence, userId, accountId, ticker, { marketCode: "TW" });
  const reloaded = await persistence.loadStore(userId);
  expect(reloaded.recomputeJobs.find(row => row.id === jobId)).toMatchObject({ counts, fundingExclusions: preview.json().fundingExclusions });
  const { tradeEvents, cashLedgerEntries } = reloaded.accounting.facts;
  expect(tradeEvents.find(row => row.id === funded.id)).toMatchObject({ commissionAmount: 1, pointsFunding });
  expect(tradeEvents.find(row => row.id === cash.id)).toMatchObject({ commissionAmount: 3 });
  expect(cashLedgerEntries.filter(row => row.relatedTradeEventId === funded.id)).toMatchObject([{ amount: 0 }]);
  const history = await app.inject({ method: "GET", url: "/transactions/history?funding=POINTS_ONLY" });
  expect(history.json().items).toMatchObject([{ bookedCostAmount: 1001, pointsRedemptionAmount: 1001,
    redemptions: [{ amount: 600 }, { amount: 401 }] }]);
}

export async function verifyFundingAmendment(app: TestApp) {
  const { persistence } = app;
  const userId = "user-1";
  await persistence.upsertInstruments(userId, [{ ticker, type: "STOCK", marketCode: "TW", name: "Funding amendment" }]);
  const store = await persistence.loadStore(userId);
  const accountId = store.accounts[0]!.id;
  const transactionId = randomUUID();
  const input = transactionPayload({ accountId, ticker, quantity: 1, unitPrice: 1000, tradeDate: "2026-01-05" });
  createTransaction(store, userId, { ...input, id: transactionId, brokerGrossAmount: 1000,
    commissionAmount: 1, taxAmount: 0, feesSource: "MANUAL" });
  const sale = createTransaction(store, userId, { ...input, id: randomUUID(), type: "SELL",
    tradeDate: "2026-01-06", unitPrice: 1200, ...zeroCharges, feesSource: "MANUAL" });
  await persistence.saveStore(store);
  const post = (action: string, payload: object) => app.inject({ method: "POST", url: "/portfolio/transactions/mutations/" + action, payload });
  const preview = (pointsFunding: object | null) => post("update-preview", {
    reason: "Reconcile synthetic confirmation", items: [{ transactionId, patch: { pointsFunding } }],
  });
  const assertTradeAndSettlement = async (amount: number) => {
    const facts = (await persistence.loadStore(userId)).accounting.facts;
    expect(facts.tradeEvents.find(trade => trade.id === transactionId)).toMatchObject({ quantity: 1, brokerGrossAmount: 1000 });
    expect(facts.tradeEvents.find(trade => trade.id === sale.id)?.realizedPnlAmount).toBe(199);
    expect(facts.cashLedgerEntries.filter(row => row.relatedTradeEventId === transactionId)).toMatchObject([{ amount }]);
  };
  const funding = { currency: "TWD", evidence: "USER_INSTRUCTION", amount: 1001 };
  await setRewardFunding(app.persistence);
  try {
    const aggregate = { ...funding, amount: undefined, redemptions: [
      { id: "combined", kind: "AGGREGATE", amount: 900, programs: [{ program: "A" }, { program: "B" }] },
    ] };
    const detailed = { ...aggregate, redemptions: [
      { id: "a", kind: "INDIVIDUAL", amount: 600, program: "A" },
      { id: "b", kind: "INDIVIDUAL", amount: 300, program: "B" },
    ] };
    expect((await preview({ ...funding, cashDerived: true })).statusCode).toBe(400);
    expect((await preview({ ...funding, cashAmount: 1 })).statusCode).toBe(400);
    expect((await app.inject({ method: "PATCH", url: "/portfolio/transactions/" + transactionId,
      payload: { pointsFunding: funding, commissionAmount: 2 } })).statusCode).toBe(400);
    for (const [pointsFunding, before, after] of [
      [funding, -1001, 0], [null, 0, -1001], [aggregate, -1001, -101], [detailed, -101, -101],
    ] as const) {
      const cashDelta = after - before;
      const response = await preview(pointsFunding);
      expect(response.statusCode, response.body).toBe(200);
      const { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest, page, summary } = response.json();
      expect(summary).toMatchObject({ quantityDelta: 0, cashDelta, costBasisDelta: 0 });
      expect(page.items[0].after).toMatchObject({ bookedCostAmount: 1001, pointsRedemptionAmount: 1001 + after, cashImpactAmount: after });
      expect(page.items[0].before.cashImpactAmount).toBe(before);
      await assertTradeAndSettlement(before);
      const proof = { previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest };
      const confirm = (payload: object) => post("previews/" + previewId + "/confirm", payload);
      expect((await confirm({ ...proof, confirmationDigest: "wrong" })).statusCode).toBe(409);
      if (pointsFunding === funding) {
        const prior = await persistence.loadStore(userId);
        const audits = await persistence.listAuditLog({ page: 1, limit: 100 });
        const original = persistence.commitPostedTransactionMutation.bind(persistence);
        const fault = vi.spyOn(persistence, "commitPostedTransactionMutation").mockImplementationOnce(input => {
          const invalid = structuredClone(input);
          invalid.accounting.facts.cashLedgerEntries.find(entry => entry.relatedTradeEventId === transactionId)!.amount = -1;
          return original(invalid);
        });
        try {
          expect((await confirm(proof)).statusCode).toBeGreaterThanOrEqual(400);
          expect(fault).toHaveBeenCalledOnce();
          await assertTradeAndSettlement(before);
          const rolledBack = await persistence.loadStore(userId);
          expect(rolledBack.accounting.facts.tradeEvents).toEqual(prior.accounting.facts.tradeEvents);
          expect(rolledBack.accounting.projections).toEqual(prior.accounting.projections);
          expect(await persistence.listAuditLog({ page: 1, limit: 100 })).toEqual(audits);
          const unchanged = await persistence.getPostedTransactionMutationPreview(previewId);
          expect(unchanged?.confirmedRunId).toBeFalsy();
          expect(await persistence.getPostedTransactionMutationRun(unchanged!.reservedRunId!)).toBeNull();
        } finally {
          fault.mockRestore();
        }
      }
      const competing = (await preview(pointsFunding)).json();
      const stored = await persistence.getPostedTransactionMutationPreview(previewId);
      expect(stored?.reservedRunId).toBeTruthy();
      expect(stored?.dependentCapitalReductions).toEqual([]);
      const [approved, retry] = await Promise.all([confirm(proof), confirm(proof)]);
      expect(retry.statusCode, retry.body).toBe(200);
      expect(retry.json().runId).toBe(stored?.reservedRunId);
      expect(approved.statusCode, approved.body).toBe(200);
      expect(approved.json().runId).toBeTruthy();
      expect((await confirm(proof)).json().runId).toBe(approved.json().runId);
      expect((await post("previews/" + competing.previewId + "/confirm", { ...proof, fingerprint: competing.fingerprint,
        confirmationDigest: competing.confirmationDigest, confirmationSummary: competing.confirmationSummary })).statusCode).toBe(409);
      await assertTradeAndSettlement(after);
      const report = await app.inject({ method: "GET", url: "/portfolio/points-contributions?limit=1" });
      if (!pointsFunding) expect(report.json().totals).toEqual([]);
      else expect(report.json().totals).toMatchObject([{ amount: 1001 + after,
        unknownAmount: pointsFunding === funding ? 1001 : 0, unallocatedAmount: pointsFunding === aggregate ? 900 : 0,
        programs: pointsFunding === detailed ? [{ program: "A", amount: 600 }, { program: "B", amount: 300 }] : [] }]);
      const wallets = await persistence.getCurrencyWalletSnapshotsForAccount(userId, accountId, "2026-01-06", "2026-01-06");
      expect(wallets.find(wallet => wallet.currency === "TWD")?.balanceNative).toBe(1200 + after);
    }
    const history = await app.inject({ method: "GET", url: "/transactions/history?funding=WITH_POINTS" });
    expect(history.json().items).toMatchObject([{ pointsRedemptionAmount: 900, redemptions: detailed.redemptions }]);
    const blocked = await post("delete-preview", { reason: "Keep dependent sale", items: [{ transactionId }] });
    expect(blocked.json()).toMatchObject({ status: "failed" });
    const deletion = (await post("delete-preview", { reason: "Remove synthetic purchase and sale",
      items: [{ transactionId }, { transactionId: sale.id }] })).json();
    const { previewId, previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest } = deletion;
    expect(deletion.page.items[0].before.pointsRedemptionAmount).toBe(900);
    const removed = await post("previews/" + previewId + "/confirm", {
      previewVersion, operation, fingerprint, confirmationSummary, confirmationDigest,
    });
    expect(removed.statusCode, removed.body).toBe(200);
    expect((await app.inject({ method: "GET", url: "/portfolio/points-contributions" })).json().total).toBe(0);
    expect((await persistence.loadStore(userId)).accounting.facts.tradeEvents).toHaveLength(0);
  } finally {
    await setRewardFunding(app.persistence, []);
  }
}

export async function verifyFundedDraft(app: TestApp) {
  const { persistence } = app;
  const userId = "user-1";
  await persistence.upsertInstruments(userId, [{ ticker, type: "STOCK", marketCode: "TW", name: "Draft payment" }]);
  const accountId = (await persistence.loadStore(userId)).accounts[0]!.id;
  await persistence.saveAiConnectorPolicySettings({ groupToggles: { write: true } });
  const deps = { app, requestContext: draftContext(app) };
  await setRewardFunding(app.persistence);
  try {
    const direct = await app.inject({ method: "POST", url: "/portfolio/transactions/preview",
      payload: { ...transactionPayload({ accountId, ticker }), ...rewardPurchaseFixture() } });
    expect(direct.json()).toMatchObject({ bookedCostAmount: 1001, cashImpactAmount: -101, pointsRedemptionAmount: 900 });
    const { batch } = await createTransactionDraftBatch(deps, { candidates: [{
      rowNumber: 1, recordType: "trade", accountId, ticker, type: "BUY", tradeDate: "2026-01-06",
      quantity: 37, unitPrice: 27.05, commissionAmount: 1, taxAmount: 0, brokerGrossAmount: 1000,
      pointsFunding: { cashAmount: 0, currency: "TWD" },
    }] });
    const batchId = batch.id;
    async function load() {
      const detail = await persistence.getAiTransactionDraftBatch(batchId);
      const row = detail!.rows[0]!;
      return { rowId: row.id, expectedVersion: row.version };
    }
    const preview = () => getTransactionDraftPostingPreview(deps, { batchId });
    await expect(preview()).rejects.toThrow();
    await updateTransactionDraftRows(deps, { batchId, rows: [{ ...await load(), patch: { pointsFunding: null } }] });
    expect(await preview()).toMatchObject({ rows: [{ netCashImpactAmount: -1001 }] });
    const pointsFunding = { currency: "TWD", cashAmount: 0, evidence: "USER_INSTRUCTION" } as const;
    const updated = await updateTransactionDraftRows(deps, { batchId, rows: [{ ...await load(), patch: { pointsFunding } }] });
    const row = await load();
    const reviewed = await preview();
    expect(reviewed.rows).toMatchObject([{ netCashImpactAmount: 0, pointsRedemptionAmount: 1001 }]);
    const post = () => postTransactionDraftRows(deps, { batchId, expectedBatchVersion: updated.batch.version,
      expectedRowVersions: [row], rowIds: [row.rowId], idempotencyKey: "draft-retry",
      capitalReductionDependencyDigest: reviewed.capitalReductionDependencyDigest });
    const commit = persistence.confirmAiTransactionDraftPosting.bind(persistence);
    const failure = vi.spyOn(persistence, "confirmAiTransactionDraftPosting").mockImplementationOnce(input => {
      input.accounting.facts.cashLedgerEntries[0]!.amount = -1001;
      return commit(input);
    });
    try { await expect(post()).rejects.toThrow(/settlement/i); expect(failure).toHaveBeenCalledOnce(); }
    finally { failure.mockRestore(); }
    expect((await persistence.loadStore(userId)).accounting.facts).toMatchObject({ tradeEvents: [], cashLedgerEntries: [] });
    expect(await load()).toEqual(row);
    const posted = await post();
    expect(await post()).toEqual(posted);
    expect((await persistence.loadStore(userId)).accounting.facts).toMatchObject({
      tradeEvents: [{ pointsFunding, brokerGrossAmount: 1000 }], cashLedgerEntries: [{ amount: 0 }],
    });
  } finally { await setRewardFunding(app.persistence, []); }
}
