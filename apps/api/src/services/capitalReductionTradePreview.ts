import { checkPointsAccess } from "./rewardFunding.js";
import { groupDraftPayments } from "./draftPurchase.js";
import { transactionHistoryAmounts } from "./transactionHistoryItem.js";
import { assertPointsSettlements } from "./pointsSettlement.js";
import { calculateBuyFees, resolvePurchaseAmounts, resolvePurchaseGross } from "@vakwen/domain";
import { randomUUID } from "node:crypto";
import { currencyFor } from "@vakwen/shared-types";
import type { CapitalReductionTradePreviewDto, TradeConfirmationProofDto } from "@vakwen/shared-types";
import type { Persistence, TransactionWriteContext } from "../persistence/types.js";
import type { BookedTradeEvent, Store } from "../types/store.js";
import type { CapitalReductionTradePreviewRecord } from "../types/capitalReduction.js";
import { routeError } from "../lib/routeError.js";
import { MemoryPersistence } from "../persistence/memory.js";
import { appendTradeEvent } from "./accountingStore.js";
import { buildTransactionRecord, type CreateTransactionInput } from "./portfolio.js";
import { ensureInstrumentDefinition, upsertInstrumentDefinitions } from "./instrumentRegistry.js";
import { setStoreInstruments } from "./store.js";
import { resolveSellAvailability } from "./sellAvailability.js";
import { replayPositionHistory, ReplayError, type ReplaySummary } from "./replayPositionHistory.js";
import { capitalReductionDigest } from "./capitalReductionReplay.js";
import type { CapitalReductionContext } from "./capitalReduction.js";

type TradeInput = Omit<CreateTransactionInput, "id">;
type Kind = CapitalReductionTradePreviewRecord["kind"];
export type CapitalReductionTradeProof = TradeConfirmationProofDto;
export interface CapitalReductionTradeCommitResult {
  trades: BookedTradeEvent[];
  replaySummaries: ReplaySummary[];
  reusedResult: boolean;
}
// Issued proofs bind confirmations, but never affect a position replay. Only
// preview simulations may use this projection. Keep the writer's copy intact.
export function tradePreviewReplayInput(store: Store): Store {
  const { accounting } = store;
  const { facts } = accounting;
  if (!facts.capitalReductions) return store;
  const capitalReductions = { ...facts.capitalReductions };
  delete capitalReductions.tradePreviews;
  delete capitalReductions.draftPostingPreviews;
  return { ...store, accounting: { ...accounting, facts: { ...facts, capitalReductions } } };
}

function state(store: Store) {
  return store.accounting.facts.capitalReductions ??= { announcements: [], actions: [], previews: [] };
}
async function accountingDigest(writer: TransactionWriteContext, store: Store, accountIds: string[]) {
  const { capitalReductions, ...facts } = store.accounting.facts;
  return capitalReductionDigest({
    revisions: await Promise.all(accountIds.map(async id => [id, await writer.getAccountAccountingRevision(store.userId, id)])),
    accounts: store.accounts, profiles: store.feeProfiles, bindings: store.feeProfileBindings,
    facts, actions: (capitalReductions?.actions ?? []).map(a => ({ id: a.id, revision: a.revision, status: a.status, calculation: a.calculation, reconciliation: a.reconciliation, derivation: a.derivation ? { revision: a.derivation.revision, sourceDigest: a.derivation.sourceDigest, projectionDigest: a.derivation.projectionDigest } : undefined })),
  });
}
async function reserveTrades(writer: TransactionWriteContext, store: Store, inputs: readonly TradeInput[], kind: Kind) {
  const draft = structuredClone(store);
  const trades: BookedTradeEvent[] = [];
  for (const input of inputs) {
    const account = draft.accounts.find(a => a.id === input.accountId && a.userId === store.userId);
    if (!account) throw routeError(404, "account_not_found", "Account not found");
    if (account.defaultCurrency !== currencyFor(input.marketCode)) throw routeError(400, "currency_mismatch", "Trade currency does not match account currency");
    if (kind === "AI_BATCH") {
      const registered = draft.instruments.find(i => i.ticker === input.ticker && i.marketCode === input.marketCode);
      if (!registered) throw routeError(400, "unsupported_ticker", "Unsupported ticker");
      if (registered.type === null) throw routeError(400, "unclassified_instrument", "Cannot create trades for unclassified instruments");
    }
    const instrument = await writer.getInstrument(input.ticker, input.marketCode);
    if (instrument) setStoreInstruments(draft, upsertInstrumentDefinitions(draft.instruments, [{ ticker: instrument.ticker, type: instrument.instrumentType ?? null, marketCode: instrument.marketCode, isProvisional: instrument.isProvisional, lastSyncedAt: null }]));
    const ensured = ensureInstrumentDefinition(draft, input.ticker, input.marketCode);
    if (ensured.instrument.type === null) throw routeError(400, "unclassified_instrument", "Cannot create trades for unclassified instruments");
    const trade = buildTransactionRecord(draft, store.userId, { ...input, id: randomUUID() });
    if (trade.type === "SELL") {
      const available = resolveSellAvailability(draft, store.userId, { accountId: trade.accountId, ticker: trade.ticker, marketCode: input.marketCode, tradeDate: trade.tradeDate, tradeTimestamp: trade.tradeTimestamp, bookingSequence: trade.bookingSequence });
      if (available.status !== "ready") throw routeError(409, "sell_availability_unavailable", "Sell availability is unavailable for the requested history scope", { reason: available.reason });
      if (available.availableQuantity < trade.quantity) throw routeError(409, "insufficient_quantity", "Insufficient quantity to sell", { requestedQuantity: trade.quantity, availableQuantity: available.availableQuantity });
    }
    trades.push(trade);
    appendTradeEvent(draft, trade);
  }
  return { trades, instruments: draft.instruments };
}
async function simulate(store: Store, trades: readonly BookedTradeEvent[], operationId: string, instruments: Store["instruments"]) {
  assertPointsSettlements(store.userId, store.accounting);
  const draft = structuredClone(store);
  setStoreInstruments(draft, instruments);
  for (const trade of trades) appendTradeEvent(draft, structuredClone(trade));
  const simulation = MemoryPersistence.forAccountingReplay();
  await simulation.saveStore(draft);
  const summaries: ReplaySummary[] = [];
  const scopes = new Map(trades.map(t => [JSON.stringify([t.accountId, t.ticker, t.marketCode]), t]));
  try {
    for (const trade of scopes.values()) summaries.push(await replayPositionHistory(simulation, store.userId, trade.accountId, trade.ticker, {
      marketCode: trade.marketCode,
      capitalReductionBefore: store.accounting.facts.capitalReductions?.actions,
      capitalReductionOrigin: { kind: "TRADE_POST", operationId, tradeEventIds: trades.map(t => t.id) },
    }));
  } catch (error) {
    if (error instanceof ReplayError) {
      const sell = trades.length === 1 && trades[0]?.type === "SELL";
      throw routeError(409, sell ? "sell_availability_unavailable" : "position_history_unreplayable", sell ? "Sell availability is unavailable for the requested history scope" : "Position history is unavailable for replay", { reason: "unreplayable_history" });
    }
    throw error;
  }
  const next = await simulation.loadStore(store.userId);
  const changes = summaries.flatMap(s => s.capitalReductionChanges ?? []);
  return { next, summaries, changes, dependencyDigest: capitalReductionDigest(changes) };
}
export async function previewCapitalReductionTrades(persistence: Persistence, context: CapitalReductionContext, kind: Kind, inputs: readonly TradeInput[]): Promise<CapitalReductionTradePreviewDto> {
  return persistence.withTransactionWriteLock(context.ownerUserId, async writer => {
    const accessDigest = await context.authorize(writer);
    if (inputs.some(input => input.pointsFunding)) await checkPointsAccess(writer, context.ownerUserId);
    const store = structuredClone(await writer.loadStore(context.ownerUserId, { marketDataTickers: inputs.map(input => input.ticker) }));
    const affectedAccountIds = [...new Set(inputs.map(t => t.accountId))].sort();
    const replayInput = tradePreviewReplayInput(store);
    const reserved = await reserveTrades(writer, replayInput, inputs, kind);
    const previewId = randomUUID();
    const accounting = await accountingDigest(writer, store, affectedAccountIds);
    const result = await simulate(replayInput, reserved.trades, previewId, reserved.instruments);
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const inputDigest = capitalReductionDigest(inputs);
    const trade = reserved.trades[0];
    const purchase = kind === "TRANSACTION" && trade?.type === "BUY" ? {
      brokerGrossAmount: trade.brokerGrossAmount,
      commissionAmount: trade.commissionAmount,
      taxAmount: trade.taxAmount,
      ...resolvePurchaseAmounts({
        ...trade,
        suggestedCommissionAmount: calculateBuyFees(trade.feeSnapshot, resolvePurchaseGross(trade).effectiveGrossAmount, trade.priceCurrency).commissionAmount,
      }),
    } : {};
    const rows = kind === "AI_BATCH" ? reserved.trades.map((item, index) => {
      const amounts = transactionHistoryAmounts(item);
      const calculated = item.type === "BUY"
        ? calculateBuyFees(item.feeSnapshot, amounts.grossTradeValueAmount, item.priceCurrency)
        : undefined;
      return {
        ...inputs[index], ...amounts, rowNumber: index + 1, type: item.type, priceCurrency: item.priceCurrency,
        accountId: item.accountId, accountName: store.accounts.find(account => account.id === item.accountId)!.name,
        grossValueAmount: amounts.grossTradeValueAmount, netCashImpactAmount: amounts.cashImpactAmount,
        bookedCostAmount: amounts.bookedCostAmount ?? undefined,
        commissionAmount: item.commissionAmount, taxAmount: item.taxAmount,
        ...(calculated && {
          calculatedCommissionAmount: calculated.commissionAmount,
          commissionMismatch: calculated.commissionAmount !== item.commissionAmount,
          calculatedTaxAmount: calculated.taxAmount,
          taxMismatch: calculated.taxAmount !== item.taxAmount,
        }),
        grossMismatch: item.brokerGrossAmount != null && item.brokerGrossAmount !== amounts.calculatedGrossAmount,
      };
    }) : undefined;
    const preview = { ...purchase, ...(rows && { rows, groups: groupDraftPayments(rows) }), previewId, dependentCapitalReductions: result.changes, capitalReductionDependencyDigest: result.dependencyDigest, expiresAt,
      confirmationDigest: capitalReductionDigest({ previewId, kind, actorId: context.actorId, owner: context.ownerUserId, accessDigest, inputDigest, accounting, dependencyDigest: result.dependencyDigest, expiresAt }) };
    (state(store).tradePreviews ??= []).push({ kind, actorId: context.actorId, accessDigest, accountingDigest: accounting, inputDigest, affectedAccountIds, trades: reserved.trades, preview });
    await writer.saveCapitalReductionStore(context.ownerUserId, store);
    return preview;
  });
}
/** Caller holds the owner lock. Source, derived effects and consumed result publish once. */
export async function commitCapitalReductionTrades(writer: TransactionWriteContext, context: CapitalReductionContext, kind: Kind, inputs: readonly TradeInput[], proof: CapitalReductionTradeProof, retryOnly = false): Promise<CapitalReductionTradeCommitResult> {
  const accessDigest = await context.authorize(writer);
  if (inputs.some(input => input.pointsFunding)) await checkPointsAccess(writer, context.ownerUserId);
  const store = structuredClone(await writer.loadStore(context.ownerUserId, { marketDataTickers: inputs.map(input => input.ticker) }));
  const supplied = Object.values(proof).some(value => value !== undefined);
  if (!supplied && kind === "AI_BATCH" && inputs.some(input => input.pointsFunding || input.brokerGrossAmount != null)) {
    throw routeError(409, "payment_review_required", "Review the purchase payment before confirming");
  }
  const record = supplied ? state(store).tradePreviews?.find(r => r.preview.previewId === proof.capitalReductionPreviewId && r.actorId === context.actorId && r.kind === kind) : undefined;
  if (supplied && (!record || record.accessDigest !== accessDigest || record.inputDigest !== capitalReductionDigest(inputs)
    || record.preview.capitalReductionDependencyDigest !== proof.capitalReductionDependencyDigest || record.preview.confirmationDigest !== proof.capitalReductionConfirmationDigest)) throw routeError(409, "capital_reduction_confirmation_mismatch", "Confirm the exact authorized trade preview");
  if (record?.result) return { trades: structuredClone(record.result), replaySummaries: [], reusedResult: true };
  if (retryOnly) throw routeError(409, "duplicate_idempotency_key", "Duplicate idempotency key has no committed result for this preview");
  if (record && Date.parse(record.preview.expiresAt) <= Date.now()) throw routeError(409, "capital_reduction_preview_expired", "Trade preview expired; request another preview");
  if (record && record.accountingDigest !== await accountingDigest(writer, store, record.affectedAccountIds)) throw routeError(409, "capital_reduction_preview_stale", "Accounting changed; request another trade preview");
  const reserved = await reserveTrades(writer, store, inputs, kind);
  const trades = record ? structuredClone(record.trades) : reserved.trades;
  const sourceBinding = (trade: BookedTradeEvent) => ({ ...trade, id: undefined, sourceReference: undefined, bookedAt: undefined });
  if (record && capitalReductionDigest(record.trades.map(sourceBinding)) !== capitalReductionDigest(reserved.trades.map(sourceBinding))) throw routeError(409, "capital_reduction_preview_stale", "Trade terms changed; request another preview");
  const replay = await simulate(store, trades, record?.preview.previewId ?? randomUUID(), reserved.instruments);
  if (record ? replay.dependencyDigest !== record.preview.capitalReductionDependencyDigest : replay.changes.length > 0) throw routeError(409, record ? "capital_reduction_preview_stale" : "capital_reduction_preview_required", "Review the dependent capital reductions before posting this trade");
  const created = trades.map(t => replay.next.accounting.facts.tradeEvents.find(next => next.id === t.id)!);
  if (record) {
    const consumed = state(replay.next).tradePreviews!.find(r => r.preview.previewId === record.preview.previewId)!;
    consumed.result = structuredClone(created);
  }
  const newDefinitions = reserved.instruments.filter(i => !store.instruments.some(old => old.ticker === i.ticker && old.marketCode === i.marketCode));
  if (newDefinitions.length) await writer.upsertInstruments(context.ownerUserId, newDefinitions);
  await writer.saveCapitalReductionStore(context.ownerUserId, replay.next, true);
  return { trades: created, replaySummaries: replay.summaries, reusedResult: false };
}
