import type { CapitalReductionFacts } from "../types/capitalReduction.js";
import type { CashLedgerEntry, Store } from "../types/store.js";
import { rebuildHoldingProjection } from "./accountingStore.js";
import { resolveDividendEventMarketCode } from "./dividends.js";

function replaceScoped<T>(before: T[], after: T[], inScope: (row: T) => boolean): T[] {
  return [...before.filter(row => !inScope(row)), ...after.filter(inScope)];
}

function mergeById<T extends { id: string }>(before: T[], changes: T[]): T[] {
  const replacements = new Map(changes.map(row => [row.id, row]));
  const merged = before.map(row => {
    const replacement = replacements.get(row.id);
    replacements.delete(row.id);
    return replacement ?? row;
  });
  return [...merged, ...replacements.values()];
}

/** Keep the simulation small without changing the account-wide generation source digest. */
export function createCapitalReductionReplayScope(
  store: Store,
  capital: CapitalReductionFacts,
  accountId: string,
  ticker: string,
  actionId: string,
) {
  const { facts, projections } = store.accounting;
  const inAccount = (row: { accountId: string }) => row.accountId === accountId;
  const inPosition = (row: { accountId: string; ticker: string }) => inAccount(row) && row.ticker === ticker;
  const inMarketPosition = (row: { accountId: string; ticker: string; marketCode: string }) => inPosition(row) && row.marketCode === "TW";
  const tradeIds = new Set(facts.tradeEvents.filter(inMarketPosition).map(row => row.id));
  const positionActions = facts.positionActions.filter(inMarketPosition);
  const lotIds = new Set([...tradeIds].map(id => `lot-${id}`));
  for (const action of positionActions) {
    if (action.actionType !== "STOCK_DIVIDEND") continue;
    lotIds.add(`lot-pa-${action.id}`);
    if (action.relatedDividendLedgerEntryId) lotIds.add(`lot-${action.relatedDividendLedgerEntryId}`);
  }
  const inLots = (row: { accountId: string; ticker: string; id: string }) => inPosition(row) && lotIds.has(row.id);
  const inAllocations = (row: { accountId: string; ticker: string; tradeEventId: string; lotId: string }) =>
    inPosition(row) && (tradeIds.has(row.tradeEventId) || lotIds.has(row.lotId));
  const dividendEvents = store.marketData.dividendEvents.filter(event =>
    event.ticker === ticker && resolveDividendEventMarketCode(event) === "TW",
  );
  const eventIds = new Set(dividendEvents.map(row => row.id));
  const inDividends = (row: { accountId: string; dividendEventId: string }) => inAccount(row) && eventIds.has(row.dividendEventId);
  const dividendEntryIds = new Set(facts.dividendLedgerEntries.filter(inDividends).map(row => row.id));
  const inCash = (row: CashLedgerEntry) => inAccount(row) && (row.relatedCapitalReductionId === actionId || (
    (row.entryType === "TRADE_SETTLEMENT_IN" || row.entryType === "TRADE_SETTLEMENT_OUT")
    && row.relatedTradeEventId !== undefined && tradeIds.has(row.relatedTradeEventId)
  ));
  const inInstrument = (row: { ticker: string; marketCode: string }) => row.ticker === ticker && row.marketCode === "TW";
  // Replay detaches these selected records when saving its in-memory Store.
  const draft: Store = {
    ...store,
    accounts: store.accounts.filter(account => account.id === accountId),
    feeProfileBindings: store.feeProfileBindings.filter(inPosition),
    feeProfiles: store.feeProfiles.filter(inAccount),
    marketData: { instruments: store.marketData.instruments.filter(inInstrument), dividendEvents },
    instruments: store.instruments.filter(inInstrument),
    recomputeJobs: [],
    idempotencyKeys: new Set(),
    accounting: {
      policy: store.accounting.policy,
      facts: {
        // The existing generation digest includes these three collections for the whole account.
        // Replay mutations and the merge still target the requested market position.
        tradeEvents: facts.tradeEvents.filter(inAccount),
        cashLedgerEntries: facts.cashLedgerEntries.filter(inAccount),
        dividendLedgerEntries: facts.dividendLedgerEntries.filter(inAccount),
        dividendCalculationVersions: facts.dividendCalculationVersions.filter(inDividends),
        dividendDeductionEntries: facts.dividendDeductionEntries.filter(row => dividendEntryIds.has(row.dividendLedgerEntryId)),
        dividendSourceLines: facts.dividendSourceLines.filter(row => dividendEntryIds.has(row.dividendLedgerEntryId)),
        positionActions,
        corporateActions: [],
        capitalReductions: {
          announcements: capital.announcements.filter(row => row.ticker === ticker),
          actions: capital.actions.filter(inPosition),
          previews: [],
          replayAudits: capital.replayAudits?.filter(inPosition),
        },
      },
      projections: {
        lots: projections.lots.filter(inLots),
        lotAllocations: projections.lotAllocations.filter(inAllocations),
        holdings: [],
        dailyPortfolioSnapshots: [],
      },
    },
  };

  return {
    draft,
    merge(replayed: Store): Store {
      const next = replayed.accounting;
      const nextCapital = next.facts.capitalReductions!;
      const announcementKeys = new Set(capital.announcements.map(row => `${row.eventId}:${row.version}`));
      const merged: Store = {
        ...store,
        accounting: {
          policy: store.accounting.policy,
          facts: {
            ...facts,
            tradeEvents: mergeById(facts.tradeEvents, next.facts.tradeEvents.filter(inMarketPosition)),
            cashLedgerEntries: replaceScoped(facts.cashLedgerEntries, next.facts.cashLedgerEntries, inCash),
            dividendLedgerEntries: mergeById(facts.dividendLedgerEntries, next.facts.dividendLedgerEntries.filter(inDividends)),
            positionActions: replaceScoped(facts.positionActions, next.facts.positionActions, inMarketPosition),
            capitalReductions: {
              ...capital,
              announcements: [...capital.announcements, ...nextCapital.announcements.filter(row => !announcementKeys.has(`${row.eventId}:${row.version}`))],
              actions: mergeById(capital.actions, nextCapital.actions),
              replayAudits: mergeById(capital.replayAudits ?? [], nextCapital.replayAudits ?? []),
            },
          },
          projections: {
            ...projections,
            lots: replaceScoped(projections.lots, next.projections.lots, inLots),
            lotAllocations: replaceScoped(projections.lotAllocations, next.projections.lotAllocations, inAllocations),
          },
        },
      };
      rebuildHoldingProjection(merged);
      return merged;
    },
  };
}
