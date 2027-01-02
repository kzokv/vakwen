import { roundToDecimal } from "@vakwen/domain";
import type { CashLedgerEntryForWalletReplay, CurrencyWalletSnapshot } from "../persistence/types.js";
import { applyEntryToWalletState, WALLET_BALANCE_PRECISION, type WalletState } from "./currencyWalletAccounting.js";

export interface SnapshotBuildContext {
  userId: string;
  generatedAt: string;
  generationRunId: string;
}

interface WalletGroupState {
  accountId: string;
  currency: string;
  walletState: WalletState;
  pendingDate: string | null;
}

const EMPTY_WALLET_STATE: WalletState = {
  balance: 0,
  wacFxToUsd: null,
  realizedFxPnlLifetime: 0,
};

export function buildCurrencyWalletSnapshots(
  entries: CashLedgerEntryForWalletReplay[],
  context: SnapshotBuildContext,
): CurrencyWalletSnapshot[] {
  const snapshots: CurrencyWalletSnapshot[] = [];

  // State map keyed by `${accountId}|${currency}`.
  // Each group tracks the running WalletState and the pending snapshot date.
  const groups = new Map<string, WalletGroupState>();

  for (const entry of entries) {
    const key = `${entry.accountId}|${entry.currency}`;
    let group = groups.get(key);

    if (!group) {
      group = {
        accountId: entry.accountId,
        currency: entry.currency,
        walletState: { ...EMPTY_WALLET_STATE },
        pendingDate: null,
      };
      groups.set(key, group);
    }

    // If this entry is on a new date for this group, flush the prior pending snapshot.
    if (group.pendingDate !== null && entry.entryDate !== group.pendingDate) {
      snapshots.push(buildSnapshot({
        userId: context.userId,
        accountId: group.accountId,
        currency: group.currency,
        date: group.pendingDate,
        state: group.walletState,
        generatedAt: context.generatedAt,
        generationRunId: context.generationRunId,
      }));
    }

    // Apply entry to the wallet state. WalletAccountingError propagates
    // unwrapped per typed-transient-error-catch-audit.md.
    group.walletState = applyEntryToWalletState(group.walletState, {
      amount: entry.amount,
      fxRateToUsd: entry.fxRateToUsd,
      entryDate: entry.entryDate,
      currency: entry.currency,
      accountId: entry.accountId,
    });

    group.pendingDate = entry.entryDate;
  }

  // Final flush — emit the last pending snapshot for each group.
  for (const group of groups.values()) {
    if (group.pendingDate !== null) {
      snapshots.push(buildSnapshot({
        userId: context.userId,
        accountId: group.accountId,
        currency: group.currency,
        date: group.pendingDate,
        state: group.walletState,
        generatedAt: context.generatedAt,
        generationRunId: context.generationRunId,
      }));
    }
  }

  return snapshots;
}

function buildSnapshot(params: {
  userId: string;
  accountId: string;
  currency: string;
  date: string;
  state: WalletState;
  generatedAt: string;
  generationRunId: string;
}): CurrencyWalletSnapshot {
  const isUsd = params.currency === "USD";

  // D10: USD wallet rows always carry wacFxToUsd=1.0, realizedFxPnlLifetime=0, providerSource='frankfurter'.
  // D11: Non-USD rows with computed WAC carry providerSource='frankfurter'.
  //      Non-USD rows without FX inflow → null/0/null (KZO-165 stub backward compat).
  const wacFxToUsd = isUsd
    ? 1.0
    : params.state.wacFxToUsd !== null
      ? roundToDecimal(params.state.wacFxToUsd, 8)
      : null;

  const realizedFxPnlLifetime = isUsd
    ? 0
    : roundToDecimal(params.state.realizedFxPnlLifetime, 2);

  const providerSource = isUsd
    ? "frankfurter"
    : params.state.wacFxToUsd !== null
      ? "frankfurter"
      : null;

  return {
    userId: params.userId,
    accountId: params.accountId,
    currency: params.currency,
    date: params.date,
    balanceNative: roundToDecimal(params.state.balance, WALLET_BALANCE_PRECISION),
    wacFxToUsd,
    realizedFxPnlLifetime,
    providerSource,
    generatedAt: params.generatedAt,
    generationRunId: params.generationRunId,
  };
}
