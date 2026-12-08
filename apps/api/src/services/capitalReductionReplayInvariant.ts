import type { AccountingStore } from "../types/store.js";
import { capitalReductionDigest } from "./capitalReductionReplay.js";
import { previewCapitalReductionReplay } from "./replayPositionHistory.js";
import { routeError } from "../lib/routeError.js";
import { assertExecutableAccountingTimestamp } from "./accountingTimestamp.js";

export function assertExecutableAccountingSourceTimestamps(accounting: AccountingStore): void {
  function inspect<T extends { id: string }>(rows: readonly T[], fields: readonly (keyof T)[]) {
    for (const row of rows) for (const field of fields) {
      const value = row[field];
      if (typeof value === "string") assertExecutableAccountingTimestamp(value, `${row.id}.${String(field)}`);
    }
  }
  inspect(accounting.facts.tradeEvents, ["tradeTimestamp", "bookedAt"]);
  inspect(accounting.facts.positionActions, ["actionTimestamp", "bookedAt", "supersededAt"]);
  inspect(accounting.facts.cashLedgerEntries, ["bookedAt"]);
  inspect(accounting.facts.dividendLedgerEntries, ["bookedAt", "supersededAt"]);
  inspect(accounting.facts.dividendDeductionEntries, ["bookedAt"]);
  inspect(accounting.facts.dividendSourceLines, ["bookedAt"]);
  inspect(accounting.facts.dividendCalculationVersions, ["confirmedAt", "supersededAt", "createdAt"]);
  inspect(accounting.projections.lotAllocations, ["createdAt"]);
}

/** Trusted writers must supply complete canonical financial roots, not stale derived snapshots. */
export function assertCapitalReductionReplayInvariant(accounting:AccountingStore):void {
  assertExecutableAccountingSourceTimestamps(accounting);
  const actions=accounting.facts.capitalReductions?.actions.filter(action=>action.status==="POSTED") ?? [];
  if(!actions.length) return;
  const proposed={accounts:[],accounting:structuredClone(accounting)};
  const scopes=new Map(actions.map(action=>[`${action.accountId}:${action.ticker}`,action]));
  for(const action of actions) {
    if(!accounting.facts.positionActions.some(source=>source.actionType==="CASH_CAPITAL_REDUCTION"&&source.sourceReference===action.id&&!source.supersededAt&&!source.reversalOfPositionActionId)) throw routeError(409,"capital_reduction_replay_required","A posted capital reduction source is missing; complete canonical replay is required");
  }
  for(const action of scopes.values()) previewCapitalReductionReplay(proposed,action.accountId,action.ticker,{kind:"MAINTENANCE",operationId:"invariant-validation",replayRunId:"invariant-validation"});
  for(const action of actions) {
    const expected=proposed.accounting.facts.capitalReductions!.actions.find(row=>row.id===action.id)!;
    if(capitalReductionDigest({calculation:action.calculation,reconciliation:action.reconciliation})!==capitalReductionDigest({calculation:expected.calculation,reconciliation:expected.reconciliation}) || action.derivation && action.derivation.sourceDigest!==expected.derivation?.sourceDigest) throw routeError(409,"capital_reduction_replay_required","Source changes require complete canonical capital reduction replay",{actionId:action.id,eventId:action.eventId});
  }
}
