import type { Lot } from "@vakwen/domain";
import type { CapitalReductionAnnouncementDto, CapitalReductionHistoryDto, CapitalReductionHistoryEventDto } from "@vakwen/shared-types";
import type { Persistence } from "../persistence/types.js";
import { normalizeExecutableAccountingTimestamp } from "./accountingTimestamp.js";
import type { CapitalReductionContext } from "./capitalReduction.js";
import { capitalReductionConversionIsEffective } from "./capitalReductionApplicability.js";
import { resolveMarketCalendarDayStatus } from "./market-data/marketCalendarService.js";
import { applyPositionActionToLots, buildReplayLotsBeforeBoundary, type ReplayBoundary, type ReplayLotTradeInput } from "./replayPositionHistory.js";
import type { PositionAction } from "../types/store.js";

async function loadOldShareClose(
  persistence: Persistence,
  terms: CapitalReductionAnnouncementDto,
  announcements: readonly CapitalReductionAnnouncementDto[],
): Promise<CapitalReductionHistoryEventDto["oldShareClose"]> {
  if (terms.suspensionStartDate > terms.conversionDate) return null;
  const cursor = new Date(`${terms.suspensionStartDate}T00:00:00Z`);
  const calendars = new Map<number, Awaited<ReturnType<Persistence["getActiveMarketCalendarVersion"]>>>();
  // Walk explicitly confirmed market closures and stop at the first possible session.
  for (let days = 0; days < 31; days += 1) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const tradingDate = cursor.toISOString().slice(0, 10);
    const year = cursor.getUTCFullYear();
    if (!calendars.has(year)) calendars.set(year, await persistence.getActiveMarketCalendarVersion("TW", year));
    const session = resolveMarketCalendarDayStatus(calendars.get(year) ?? null, tradingDate);
    if (session === "closed") continue;
    if (announcements.some((other) => other.eventId !== terms.eventId
      && other.conversionDate > tradingDate && other.conversionDate < terms.suspensionStartDate)) return null;

    const [bar] = await persistence.getDailyBarsForTickerMarket(terms.ticker, "TW", tradingDate, tradingDate);
    // Exchange close-only bars keep the actual closing print. Yahoo's close-only
    // fallback copies an intraday overlay, which cannot verify a settlement close.
    const verified = bar && ((bar.quality === "full_bar" && bar.volume > 0) || bar.source === "twse-stock-day-close");
    if (verified && Number.isFinite(bar.close) && bar.close > 0) return { price: bar.close, tradingDate };
    return null;
  }
  return null;
}

function preConversionLots(
  trades: ReplayLotTradeInput[],
  actions: PositionAction[],
  boundary: ReplayBoundary,
  eventId: string,
): Lot[] {
  const withoutEvent = actions.filter((action) => action.capitalReduction?.announcement.eventId !== eventId);
  if (withoutEvent.length === actions.length || !withoutEvent.some((action) => action.actionType === "CASH_CAPITAL_REDUCTION")) {
    return buildReplayLotsBeforeBoundary(trades, withoutEvent, boundary, { strictEffectiveTime: true });
  }

  // A corrected date can cross another confirmed conversion. That later
  // conversion's recorded delivered lots establish the account's share basis
  // for subsequent activity, even though this event's earlier posting is omitted.
  const confirmedLotsByAction = new Map<string, Lot[]>();
  let passedOriginalPosting = false;
  buildReplayLotsBeforeBoundary(trades, actions, boundary, {
    strictEffectiveTime: true,
    applyAction: (lots, action) => {
      const applied = applyPositionActionToLots(lots, action);
      if (action.actionType === "CASH_CAPITAL_REDUCTION") {
        if (action.capitalReduction?.announcement.eventId === eventId) passedOriginalPosting = true;
        else if (passedOriginalPosting) confirmedLotsByAction.set(action.id, applied);
      }
      return applied;
    },
  });
  return buildReplayLotsBeforeBoundary(trades, withoutEvent, boundary, {
    strictEffectiveTime: true,
    applyAction: (lots, action) => confirmedLotsByAction.get(action.id) ?? applyPositionActionToLots(lots, action),
  });
}

export async function listCapitalReductionHistory(
  persistence: Persistence,
  context: CapitalReductionContext,
  ticker: string,
  asOf = new Date().toISOString(),
  onPriceLookupError?: (error: unknown, eventId: string) => void,
): Promise<CapitalReductionHistoryDto> {
  await context.authorize();
  const store = await persistence.loadStore(context.ownerUserId);
  const facts = store.accounting.facts;
  const latestByEvent = new Map<string, CapitalReductionAnnouncementDto>();
  for (const terms of facts.capitalReductions?.announcements ?? []) {
    if (terms.ticker !== ticker) continue;
    const previous = latestByEvent.get(terms.eventId);
    if (!previous || previous.version < terms.version) latestByEvent.set(terms.eventId, terms);
  }
  const announcements = [...latestByEvent.values()];
  const events: CapitalReductionHistoryEventDto[] = [];
  for (const terms of announcements) {
    if (!capitalReductionConversionIsEffective(terms, asOf)) continue;
    const boundary = {
      tradeDate: terms.conversionDate,
      tradeTimestamp: terms.conversionTimestamp ? normalizeExecutableAccountingTimestamp(terms.conversionTimestamp) : undefined,
    };
    let preConversionShares = 0;
    for (const account of store.accounts) {
      if (account.accountType !== "broker" || account.defaultCurrency !== "TWD") continue;
      const trades = facts.tradeEvents.filter((trade) => trade.accountId === account.id && trade.ticker === ticker && trade.marketCode === "TW");
      const actions = facts.positionActions.filter((action) => action.accountId === account.id && action.ticker === ticker && action.marketCode === "TW");
      for (const lot of preConversionLots(trades, actions, boundary, terms.eventId)) {
        preConversionShares += lot.openQuantity;
      }
    }
    if (preConversionShares <= 0) continue;
    events.push({
      eventId: terms.eventId,
      conversionDate: terms.conversionDate,
      preConversionShares,
      oldShareClose: await loadOldShareClose(persistence, terms, announcements).catch((error: unknown) => {
        onPriceLookupError?.(error, terms.eventId);
        return null;
      }),
    });
  }
  events.sort((left, right) => right.conversionDate.localeCompare(left.conversionDate) || left.eventId.localeCompare(right.eventId));
  return { events };
}
