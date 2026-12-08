import { randomUUID } from "node:crypto";
import { applyBuyToLots, allocateSellLots, roundToDecimal, type Lot } from "@vakwen/domain";
import { capitalReductionInput, capitalReductionValuation, registeredCapitalReductionValuation } from "./capitalReductionValuation.js";
import { applyPositionActionToLots, buildReplayLotsBeforeBoundary, compareReplayEntries } from "./replayPositionHistory.js";
import { getCapitalReductionApplicability } from "./capitalReductionApplicability.js";
import { generateSnapshotReplacement } from "./capitalReductionSnapshotOrchestration.js";
import type { PositionAction } from "../types/store.js";
import type { AccountCapitalReductionDto, CapitalReductionAnnouncementDto } from "@vakwen/shared-types";
import type { DailyBar, MarketCode } from "@vakwen/domain";
import type {
  Persistence,
  HoldingSnapshot,
  SnapshotDividendInput,
  SnapshotTradeInput,
  SnapshotGenerationInputs,
} from "../persistence/types.js";
import { routeError } from "../lib/routeError.js";

export interface SnapshotGenerationOptions {
  generationRunId?: string;
  /** Wallet jobs reuse the same guarded publication path without a runtime cycle. */
  mode?: "holdings" | "wallets";
}

export interface SnapshotGenerationResult {
  totalRows: number;
  provisionalRows: number;
  dateRange: { from: string; to: string } | null;
  generationRunId: string;
  walletRows?: number;
  // KZO-185: walker emits (ticker, marketCode) pairs so producers can stamp
  // `marketCode` on enqueued backfill jobs without per-ticker resolution.
  // Same-ticker-different-market (e.g. BHP/AU + BHP/US in one user) surfaces
  // as two distinct entries because the Map key is composite.
  tickersNeedingBackfill: { ticker: string; marketCode: string }[];
}

export interface BuildHoldingSnapshotBatchInput {
  userId: string;
  accountId: string;
  ticker: string;
  marketCode: MarketCode;
  inputs: SnapshotGenerationInputs;
  bars: DailyBar[];
  generationRunId: string;
  generatedAt: string;
  fromDate: string | null;
}

/** Compute from captured inputs; the caller atomically publishes the resulting batch. */
export function buildHoldingSnapshotBatch(input: BuildHoldingSnapshotBatchInput): {
  snapshots: HoldingSnapshot[];
  result: SnapshotGenerationResult;
} {
  const snapshots = walkPositionHistory({
    ...input,
    trades: input.inputs.trades.filter((trade) => trade.accountId === input.accountId && trade.ticker === input.ticker && trade.marketCode === input.marketCode),
    dividends: input.inputs.postedDividends.filter((dividend) => dividend.accountId === input.accountId && dividend.ticker === input.ticker && dividend.marketCode === input.marketCode),
    positionActions: input.inputs.positionActions,
    capitalReductions: input.inputs.capitalReductions,
    capitalReductionAnnouncements: input.inputs.capitalReductionAnnouncements,
  });
  const dates = snapshots.map((snapshot) => snapshot.snapshotDate).sort();
  return {
    snapshots,
    result: {
      totalRows: snapshots.length,
      provisionalRows: snapshots.filter((snapshot) => snapshot.isProvisional).length,
      dateRange: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
      generationRunId: input.generationRunId,
      tickersNeedingBackfill: input.bars.length === 0 || snapshots.some((snapshot) => snapshot.isProvisional) ? [{ ticker: input.ticker, marketCode: input.marketCode }] : [],
    },
  };
}

/**
 * Generate holding snapshots for all (account, ticker) pairs.
 * Walks trade events chronologically per pair and joins with daily_bars
 * for close prices on each trading day.
 */
export async function generateHoldingSnapshots(
  userId: string,
  persistence: Persistence,
  options: SnapshotGenerationOptions = {},
): Promise<SnapshotGenerationResult> {
  const replacement = await generateSnapshotReplacement(persistence, {
    ownerUserId: userId,
    fromDate: null,
    generationRunId: options.generationRunId ?? randomUUID(),
    generatedAt: new Date().toISOString(),
    force: true,
    mode: options.mode ?? "holdings",
  }, { buildHoldingSnapshotBatch, buildReplayLotsBeforeBoundary });
  if (!replacement.published) throw routeError(409, "snapshot_generation_obsolete", "Snapshot sources or generation changed; retry with current inputs", { retryable: true });
  return { ...replacement.holdingResult, walletRows: replacement.walletRows };
}

/**
 * Rebuild a scope from captured source history. Replacement is published only
 * after the owner-locked source/token check; obsolete work cannot delete rows.
 */
export async function recomputeSnapshotsForTicker(
  userId: string,
  accountId: string,
  ticker: string,
  fromDate: string,
  persistence: Persistence,
  marketCode?: MarketCode,
): Promise<SnapshotGenerationResult> {
  const replacement = await generateSnapshotReplacement(persistence, {
    ownerUserId: userId,
    scope: { accountId, ticker, marketCode },
    fromDate,
    generationRunId: randomUUID(),
    generatedAt: new Date().toISOString(),
    force: true,
    mode: "holdings",
  }, { buildHoldingSnapshotBatch, buildReplayLotsBeforeBoundary });
  if (!replacement.published) throw routeError(409, "snapshot_generation_obsolete", "Snapshot sources or generation changed; retry with current inputs", { retryable: true });
  return { ...replacement.holdingResult, walletRows: replacement.walletRows };
}

// ── Walker ──────────────────────────────────────────────────────────────────

interface WalkerParams {
  userId: string;
  accountId: string;
  ticker: string;
  marketCode: MarketCode;
  trades: SnapshotTradeInput[];
  bars: DailyBar[];
  dividends: SnapshotDividendInput[];
  positionActions?: PositionAction[];
  capitalReductions?: AccountCapitalReductionDto[];
  capitalReductionAnnouncements?: CapitalReductionAnnouncementDto[];
  generationRunId: string;
  generatedAt: string;
  /** When non-null, only emit snapshots whose date ≥ fromDate. */
  fromDate: string | null;
}

export function walkPositionHistory(params: WalkerParams): HoldingSnapshot[] {
  const { userId, accountId, ticker, marketCode, trades, bars, dividends, generationRunId, generatedAt, fromDate } = params;

  // KZO-165: validate single priceCurrency across all trades for this (account, ticker).
  // Mixed values are an upstream data bug — an instrument has one quote currency, and the
  // walker must surface this clearly rather than silently picking the first/last value.
  // No-op when trades is empty (the loop in generateHoldingSnapshots only enters this
  // function for groups with at least one trade).
  if (trades.length === 0) {
    // Defensive — walker isn't called with empty trades today, but keep the guard so
    // future callers don't trip over `trades[0]` below.
    return [];
  }
  const nativeCurrency = trades[0].priceCurrency;
  for (const t of trades) {
    if (t.priceCurrency !== nativeCurrency) {
      throw routeError(
        500,
        "snapshot_mixed_currency",
        `Mixed priceCurrency for (account=${accountId}, ticker=${ticker}): saw "${nativeCurrency}" and "${t.priceCurrency}"`,
      );
    }
  }

  const barByDate = new Map(bars.map(b => [b.barDate, b]));
  const tradingDays = bars.map(b => b.barDate);
  const hasBars = tradingDays.length > 0;

  // Walk every date on which *something* could happen: a trading day or a
  // trade date. Snapshots are only emitted on trading days (unless the ticker
  // has no bars at all, in which case we emit a provisional row on each trade
  // date so the user still gets a visible data point).
  const actions = (params.positionActions ?? []).filter((action) => action.accountId === accountId && action.ticker === ticker && action.marketCode === marketCode && !action.supersededAt && !action.reversalOfPositionActionId);
  const capitalActions = (params.capitalReductions ?? []).filter((action) => action.accountId === accountId && action.ticker === ticker && action.status === "POSTED");
  const allDates = new Set([...tradingDays, ...trades.map(t => t.tradeDate), ...actions.map(action => action.actionDate), ...capitalActions.flatMap((action) => {
    const input = action.revisions[action.revisions.length - 1].input;
    const dates = [input.announcement.suspensionStartDate, input.announcement.conversionDate, ...input.repaymentReceipts.map((receipt) => receipt.receivedDate), ...(input.fractionSettlement ? [input.fractionSettlement.receivedDate] : []), ...(input.fractionAdjustments ?? []).map((row) => row.occurredDate)];
    // Suspension must remain visible even when the exchange publishes no bars.
    for (let cursor = new Date(`${input.announcement.suspensionStartDate}T00:00:00Z`); cursor.toISOString().slice(0, 10) < input.announcement.conversionDate && cursor.toISOString().slice(0, 10) <= generatedAt.slice(0, 10); cursor.setUTCDate(cursor.getUTCDate() + 1)) dates.push(cursor.toISOString().slice(0, 10));
    return dates.filter((date) => date <= generatedAt.slice(0, 10));
  })]);
  const registeredAnnouncements = (params.capitalReductionAnnouncements ?? []).filter((row) => marketCode === "TW" && row.ticker === ticker && !capitalActions.some((action) => action.eventId === row.eventId));
  const registrationIsApplicable = (announcement: CapitalReductionAnnouncementDto, asOf: string) => getCapitalReductionApplicability({
    accountId, ticker, announcement, asOf, actions: capitalActions,
    lotsBeforeBoundary: (boundary) => buildReplayLotsBeforeBoundary(trades, actions.filter((action) => action.capitalReduction?.announcement.eventId !== announcement.eventId), boundary),
  }).applicable;
  for (const announcement of registeredAnnouncements) {
    for (let cursor = new Date(`${announcement.suspensionStartDate}T00:00:00Z`); cursor.toISOString().slice(0, 10) <= announcement.conversionDate && cursor.toISOString().slice(0, 10) <= generatedAt.slice(0, 10); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
      const date = cursor.toISOString().slice(0, 10);
      if (registrationIsApplicable(announcement, date)) allDates.add(date);
    }
  }
  const stream = [...trades.map((trade) => ({ kind: "trade" as const, trade })), ...actions.map((action) => ({ kind: "action" as const, action }))].sort(compareReplayEntries);
  let lots: Lot[] = [];
  let streamIndex = 0;
  const sortedDates = [...allDates].sort();

  let quantity = 0;
  let costBasis = 0;
  let cumulativeRealizedPnl = 0;
  let dividendIdx = 0;
  let cumulativeDividends = 0;

  const snapshots: HoldingSnapshot[] = [];
  const suspensionValues = new Map<string, { price: number; date: string; value: number }>();
  let lastDatedValue: { price: number; date: string; value: number } | undefined;
  let lastBar: DailyBar | undefined;

  for (const date of sortedDates) {
    while (streamIndex < stream.length) {
      const entry = stream[streamIndex];
      if ((entry.kind === "trade" ? entry.trade.tradeDate : entry.action.actionDate) > date) break;
      if (entry.kind === "action") lots = applyPositionActionToLots(lots, entry.action);
      else {
        const trade = entry.trade;
        if (trade.type === "BUY") lots = applyBuyToLots(lots, { id: `lot-${trade.id}`, accountId, ticker, openQuantity: trade.quantity,
          totalCostAmount: roundToDecimal(trade.quantity * trade.unitPrice, 2) + trade.commissionAmount + trade.taxAmount,
          costCurrency: trade.priceCurrency, openedAt: trade.tradeDate, openedSequence: trade.bookingSequence ?? 1 }).updatedLots;
        else {
          const allocation = allocateSellLots(lots.filter((lot) => lot.openQuantity > 0), trade.quantity);
          lots = lots.map((lot) => allocation.updatedLots.find((next) => next.id === lot.id) ?? lot);
          cumulativeRealizedPnl = roundToDecimal(cumulativeRealizedPnl + roundToDecimal(trade.quantity * trade.unitPrice, 2) - trade.commissionAmount - trade.taxAmount - allocation.allocatedCostAmount, 2);
        }
      }
      streamIndex++;
    }
    quantity = lots.reduce((sum, lot) => sum + lot.openQuantity, 0);
    costBasis = roundToDecimal(lots.reduce((sum, lot) => sum + lot.totalCostAmount, 0), 2);

    // Accumulate dividends paid on or before this date.
    while (dividendIdx < dividends.length && dividends[dividendIdx].paymentDate <= date) {
      cumulativeDividends = roundToDecimal(cumulativeDividends + dividends[dividendIdx].amount, 2);
      dividendIdx++;
    }

    const bar = barByDate.get(date);
    const related = capitalActions.filter((action) => capitalReductionInput(action).announcement.suspensionStartDate <= date);
    const capitalAction = related.filter((action) => capitalReductionInput(action).announcement.conversionDate <= date).sort((a, b) => capitalReductionInput(b).announcement.conversionDate.localeCompare(capitalReductionInput(a).announcement.conversionDate))[0]
      ?? related.sort((a, b) => capitalReductionInput(a).announcement.conversionDate.localeCompare(capitalReductionInput(b).announcement.conversionDate))[0];
    if (capitalAction && !suspensionValues.has(capitalAction.id) && lastDatedValue) suspensionValues.set(capitalAction.id, { ...lastDatedValue });
    const registered = registeredAnnouncements.filter((row) => row.suspensionStartDate <= date && registrationIsApplicable(row, date)).sort((a, b) => b.suspensionStartDate.localeCompare(a.suspensionStartDate) || b.version - a.version)[0];
    const registrationApplies = registered && (!capitalAction || registered.suspensionStartDate > capitalReductionInput(capitalAction).announcement.suspensionStartDate);
    const registeredKey = registered ? `${registered.eventId}:${registered.version}` : undefined;
    if (registeredKey && !suspensionValues.has(registeredKey) && lastDatedValue) suspensionValues.set(registeredKey, { ...lastDatedValue });
    const componentDate = !!(registered && date <= registered.conversionDate) || capitalActions.some((action) => {
      const input = capitalReductionInput(action);
      return date >= input.announcement.suspensionStartDate && date <= input.announcement.conversionDate
        || input.repaymentReceipts.some((row) => row.receivedDate === date)
        || input.fractionSettlement?.receivedDate === date
        || input.fractionAdjustments?.some((row) => row.occurredDate === date);
    });
    if (bar) lastBar = bar;
    // Capital components also need a snapshot on actual dates without an exchange bar.
    if (!bar && hasBars && !actions.some((action) => action.actionDate === date) && !componentDate) continue;
    const actionValuation = capitalAction ? capitalReductionValuation(capitalAction, date, {
      remainingQuantity: quantity,
      quote: lastBar ? { price: lastBar.close, date: lastBar.barDate } : undefined,
      preConversion: suspensionValues.get(capitalAction.id),
    }) : undefined;
    const capitalValuation = registrationApplies ? registeredCapitalReductionValuation(registered, date, registeredKey ? suspensionValues.get(registeredKey) : undefined) : actionValuation;
    const closePrice = capitalValuation ? capitalValuation.sharePrice : bar?.close ?? null;
    if (bar && (!capitalValuation || capitalValuation.status === "MARKET")) lastDatedValue = { price: bar.close, date: bar.barDate, value: roundToDecimal(bar.close * quantity, 4) };
    if (fromDate !== null && date < fromDate) continue;
    // KZO-165: compute native columns at the precision specified in D9.
    // value_native: 4-decimal precision (matches close_price * quantity granularity).
    // cost_basis_native: walker already accumulates in native — assign directly.
    // unrealized_pnl_native: 2-decimal precision; null when valueNative is null.
    const valueNative = capitalValuation ? capitalValuation.deliveredShareValue : closePrice !== null && quantity > 0
      ? roundToDecimal(closePrice * quantity, 4)
      : quantity === 0 ? 0 : null;
    const costBasisNative = costBasis;
    const unrealizedPnlNative = valueNative !== null
      ? roundToDecimal(valueNative - costBasisNative, 2)
      : null;
    const providerSource = capitalValuation && capitalValuation.status !== "MARKET" ? `capital_reduction:${capitalValuation.status.toLowerCase()}:${capitalValuation.valuationDate ?? "unknown"}` : (bar ?? lastBar)?.source ?? null;
    const isProvisional = valueNative === null;

    // KZO-165 D6: dual-write legacy columns from native source values. For TWD-only
    // data this is a no-op behavioral change (legacy values were already native);
    // sets the precedent so KZO-176 can drop the legacy columns cleanly.
    snapshots.push({
      id: randomUUID(),
      userId,
      accountId,
      ticker,
      marketCode,
      snapshotDate: date,
      quantity,
      closePrice,
      // Dual-write: legacy `marketValue` mirrors `valueNative` exactly until
      // KZO-176 removes the legacy column.
      marketValue: valueNative,
      costBasis: costBasisNative,
      unrealizedPnl: unrealizedPnlNative,
      cumulativeRealizedPnl,
      cumulativeDividends,
      isProvisional,
      currency: nativeCurrency,
      valueNative,
      costBasisNative,
      unrealizedPnlNative,
      providerSource,
      generatedAt,
      generationRunId,
    });
  }

  return snapshots;
}
