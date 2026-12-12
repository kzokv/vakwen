import type { CapitalReductionDependentChangeDto } from "@vakwen/shared-types";
import type { MarketCode } from "@vakwen/domain";
import type { Store } from "../types/store.js";
import { MemoryPersistence } from "../persistence/memory.js";
import { capitalReductionDigest } from "./capitalReductionReplay.js";
import { replayPositionHistory, type ReplaySummary } from "./replayPositionHistory.js";

export interface CapitalReductionSourceReservation {operationId:string;sourceId:string;bookedAt:string;childIds?:string[]}
export interface CapitalReductionReplayScope {accountId:string;ticker:string;marketCode:MarketCode}
export interface CapitalReductionSourceStageRequest<T> {
  kind:"DIVIDEND_POST"|"DIVIDEND_UPDATE"|"POSITION_ACTION";
  reservation:CapitalReductionSourceReservation;
  sourceIdentity?:(result:T)=>string;
  scopes:readonly CapitalReductionReplayScope[] | ((result:T,draft:Store)=>readonly CapitalReductionReplayScope[]);
  applySource:(draft:Store,reservation:CapitalReductionSourceReservation)=>T;
}
/** Clone, apply reserved source facts and replay. No live persistence writes. */
export async function stageCapitalReductionSourceMutation<T>(store:Store,request:CapitalReductionSourceStageRequest<T>):Promise<{store:Store;result:T;dependentCapitalReductions:CapitalReductionDependentChangeDto[];capitalReductionDependencyDigest:string;replaySummaries:ReplaySummary[]}> {
  const draft=structuredClone(store);
  const result=request.applySource(draft,request.reservation);
  const sourceId=request.sourceIdentity?.(result) ?? request.reservation.sourceId;
  const scopes=typeof request.scopes==="function" ? request.scopes(result,draft) : request.scopes;
  const simulation=MemoryPersistence.forAccountingReplay();
  await simulation.saveStore(draft);
  const replaySummaries:ReplaySummary[]=[];
  const unique=new Map(scopes.map(scope=>[`${scope.accountId}:${scope.ticker}:${scope.marketCode}`,scope]));
  for(const scope of [...unique.values()].sort((a,b)=>`${a.accountId}:${a.ticker}:${a.marketCode}`.localeCompare(`${b.accountId}:${b.ticker}:${b.marketCode}`))) {
    replaySummaries.push(await replayPositionHistory(simulation,store.userId,scope.accountId,scope.ticker,{marketCode:scope.marketCode,capitalReductionBefore:store.accounting.facts.capitalReductions?.actions,capitalReductionOrigin:request.kind==="POSITION_ACTION" ? {kind:"POSITION_ACTION",operationId:request.reservation.operationId,positionActionId:sourceId} : {kind:"DIVIDEND_MUTATION",operationId:request.reservation.operationId,ledgerEntryIds:[sourceId]}}));
  }
  const dependentCapitalReductions=replaySummaries.flatMap(summary=>summary.capitalReductionChanges ?? []);
  return {store:await simulation.loadStore(store.userId),result,dependentCapitalReductions,capitalReductionDependencyDigest:capitalReductionDigest(dependentCapitalReductions),replaySummaries};
}
