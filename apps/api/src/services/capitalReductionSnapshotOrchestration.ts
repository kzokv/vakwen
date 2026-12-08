import { randomUUID } from "node:crypto";
import type { Persistence, SnapshotReplacementCommit } from "../persistence/types.js";
import type { Store } from "../types/store.js";
import { marketCodeFor } from "@vakwen/shared-types";
import type { MarketCode } from "@vakwen/domain";
import { getCapitalReductionApplicability } from "./capitalReductionApplicability.js";
import { capitalReductionDigest, capitalReductionScopeDigest, snapshotProjectionDigest, snapshotSourceDigest } from "./capitalReductionReplay.js";
import { buildCurrencyWalletSnapshots } from "./currencyWalletSnapshotBuilder.js";
import type { SnapshotGenerationResult } from "./snapshotGeneration.js";

export interface SnapshotReplacementRequest {
  ownerUserId: string;
  scope?: {accountId:string;ticker:string;marketCode?:MarketCode};
  fromDate: string | null;
  generationRunId: string;
  generatedAt: string;
  force: boolean;
  mode?: "holdings" | "wallets" | "capital";
  authorize?: (reader?: import("../persistence/types.js").TransactionAuthorizationReader) => Promise<string>;
  beforeBuild?: (captured: Store) => Promise<void>;
}
export interface SnapshotReplacementBuilders {
  buildHoldingSnapshotBatch: typeof import("./snapshotGeneration.js").buildHoldingSnapshotBatch;
  buildReplayLotsBeforeBoundary: typeof import("./replayPositionHistory.js").buildReplayLotsBeforeBoundary;
}
export interface SnapshotReplacementResult {published:boolean;holdingResult:SnapshotGenerationResult;walletRows:number}

/** Trusted owner/job entrypoint; request handlers additionally supply their real authorization closure. */
export async function generateSnapshotReplacement(persistence:Persistence,request:SnapshotReplacementRequest,builders:SnapshotReplacementBuilders):Promise<SnapshotReplacementResult> {
  const owner=request.ownerUserId;
  const empty=():SnapshotGenerationResult=>({totalRows:0,provisionalRows:0,dateRange:null,generationRunId:request.generationRunId,tickersNeedingBackfill:[]});
  const capture=await persistence.withTransactionWriteLock(owner,async writer=>{
    await request.authorize?.(writer);
    const store=structuredClone(await writer.loadStore(owner));
    if (store.userId!==owner || request.scope && !store.accounts.some(a=>a.id===request.scope!.accountId)) throw new Error("Snapshot generation owner/account mismatch");
    const facts=store.accounting.facts.capitalReductions ??= {announcements:[],actions:[],previews:[]};
    type Scope={accountId:string;ticker:string;marketCode:MarketCode;fromDate:string|null};
    const allAccounts=new Set(store.accounts.map(account=>account.id));
    const accounts=new Set(store.accounts.filter(a=>!request.scope || a.id===request.scope.accountId).map(a=>a.id));
    const mode=request.mode ?? "holdings";
    const key=(scope:{accountId:string;ticker:string;marketCode?:string})=>`${scope.accountId}:${scope.ticker}:${scope.marketCode}`;
    const requested=(scope:{accountId:string;ticker:string;marketCode:string})=>accounts.has(scope.accountId) && (!request.scope || scope.ticker===request.scope.ticker && (!request.scope.marketCode || scope.marketCode===request.scope.marketCode));
    const previous=facts.snapshotGeneration?.status!=="current" ? facts.snapshotGeneration?.pending : undefined;
    const replaceAllHoldings=Boolean(previous?.replaceAllHoldings || !request.scope && mode!=="wallets");
    const scopes=new Map<string,Scope>();
    const add=(scope:{accountId:string;ticker:string;marketCode:MarketCode},fromDate:string|null)=>{
      if(!allAccounts.has(scope.accountId)) return;
      const old=scopes.get(key(scope));
      scopes.set(key(scope),{...scope,fromDate:old ? old.fromDate===null || fromDate===null ? null : [old.fromDate,fromDate].sort()[0]! : fromDate});
    };
    for(const scope of previous?.holdingScopes ?? []) add(scope,scope.fromDate);
    for(const row of [...store.accounting.facts.tradeEvents,...store.accounting.facts.positionActions]) if(replaceAllHoldings || mode!=="wallets" && requested(row)) add({...row,marketCode:row.marketCode as MarketCode},replaceAllHoldings?null:request.fromDate);
    if(request.scope && mode!=="wallets") {
      const marketCode=request.scope.marketCode ?? [...scopes.values()].find(scope=>scope.accountId===request.scope!.accountId&&scope.ticker===request.scope!.ticker)?.marketCode ?? marketCodeFor(store.accounts.find(a=>a.id===request.scope!.accountId)!.defaultCurrency);
      add({...request.scope,marketCode},request.fromDate);
    }
    const walletAccounts=new Set((previous?.walletAccountIds ?? []).filter(accountId=>allAccounts.has(accountId)));
    if(mode==="wallets") for(const accountId of accounts) walletAccounts.add(accountId);
    const unfinished=(status:string)=>status==="stale" || status==="queued" || status==="running";
    for(const action of facts.actions) {
      const scope={accountId:action.accountId,ticker:action.ticker,marketCode:"TW" as const};
      if(replaceAllHoldings || requested(scope) || unfinished(action.generation.status) || scopes.has(key(scope))) {
        add(scope,replaceAllHoldings?null:action.generation.fromDate);
        walletAccounts.add(action.accountId);
      }
    }
    const announcements=new Map<string,(typeof facts.announcements)[number]>();
    for(const terms of facts.announcements) if(!announcements.has(terms.eventId) || announcements.get(terms.eventId)!.version<terms.version) announcements.set(terms.eventId,terms);
    const announcementTargets:SnapshotReplacementCommit["announcementTargets"]=[];
    for(const accountId of allAccounts) for(const terms of announcements.values()) {
      const scope={accountId,ticker:terms.ticker,marketCode:"TW" as const};
      const existing=facts.announcementGenerations?.find(entry=>entry.accountId===accountId&&entry.eventId===terms.eventId&&entry.version===terms.version);
      if(!(replaceAllHoldings || requested(scope) || scopes.has(key(scope)) || existing && unfinished(existing.generation.status)) || facts.actions.some(action=>action.accountId===accountId&&action.eventId===terms.eventId&&action.status==="POSTED")) continue;
      const applicable=getCapitalReductionApplicability({accountId,ticker:terms.ticker,announcement:terms,actions:facts.actions,asOf:request.generatedAt,lotsBeforeBoundary:boundary=>builders.buildReplayLotsBeforeBoundary(store.accounting.facts.tradeEvents.filter(t=>t.accountId===accountId&&t.ticker===terms.ticker&&t.marketCode==="TW"),store.accounting.facts.positionActions.filter(action=>action.accountId===accountId&&action.ticker===terms.ticker&&action.marketCode==="TW"),boundary)});
      if(!applicable.applicable) continue;
      const entries=facts.announcementGenerations ??= [];
      const entry=existing ?? {accountId,eventId:terms.eventId,version:terms.version,generation:{status:"stale" as const,fromDate:[terms.suspensionStartDate,terms.conversionDate].sort()[0]!,updatedAt:request.generatedAt,retryable:true}};
      if(!existing) entries.push(entry);
      add(scope,replaceAllHoldings?null:entry.generation.fromDate);
      walletAccounts.add(accountId);
      announcementTargets.push({accountId,eventId:terms.eventId,version:terms.version,sourceDigest:capitalReductionDigest({scope:capitalReductionScopeDigest(store.accounting,accountId,terms.ticker),terms})});
    }
    const holdingScopes=[...scopes.values()].sort((a,b)=>key(a).localeCompare(key(b)));
    const walletAccountIds=[...walletAccounts].filter(accountId=>allAccounts.has(accountId)).sort();
    const actionTargets=facts.actions.filter(action=>scopes.has(key({...action,marketCode:"TW"}))).map(action=>({id:action.id,sourceDigest:capitalReductionScopeDigest(store.accounting,action.accountId,action.ticker)}));
    const targets=[...actionTargets.map(target=>({target:facts.actions.find(action=>action.id===target.id)!,sourceDigest:target.sourceDigest})),...announcementTargets.map(target=>({target:facts.announcementGenerations!.find(entry=>entry.accountId===target.accountId&&entry.eventId===target.eventId&&entry.version===target.version)!,sourceDigest:target.sourceDigest}))];
    if(!request.force && !previous && targets.length && targets.every(({target,sourceDigest})=>target.generation.status==="current"&&target.generation.completedSourceDigest===sourceDigest)) return null;
    const token=randomUUID();
    for(const {target,sourceDigest} of targets) target.generation={...target.generation,status:"running",token,sourceDigest,updatedAt:request.generatedAt,retryable:true,error:undefined};
    const sourceDigest=snapshotSourceDigest(store),projectionDigest=snapshotProjectionDigest(store);
    facts.snapshotGeneration={token,sourceDigest,status:"running",updatedAt:request.generatedAt,pending:{holdingScopes,walletAccountIds,replaceAllHoldings}};
    await writer.saveCapitalReductionStore(owner,store);
    return {store,token,sourceDigest,projectionDigest,holdingScopes,walletAccountIds,actionTargets,announcementTargets,replaceAllHoldings};
  });
  if(!capture) return {published:true,holdingResult:empty(),walletRows:0};
  try {
    await request.beforeBuild?.(structuredClone(capture.store));
    const inputs=await persistence.getSnapshotGenerationInputs(owner);
    const holdingSnapshots:SnapshotReplacementCommit["holdingSnapshots"]=[];
    const result=empty();
    for(const scope of capture.holdingScopes){
      const earliest=inputs.trades.filter(t=>t.accountId===scope.accountId&&t.ticker===scope.ticker&&t.marketCode===scope.marketCode).map(t=>t.tradeDate).sort()[0] ?? scope.fromDate ?? request.generatedAt.slice(0,10);
      const bars=await persistence.getDailyBarsForTickerMarket(scope.ticker,scope.marketCode,earliest,request.generatedAt.slice(0,10));
      const batch=builders.buildHoldingSnapshotBatch({userId:owner,...scope,inputs,bars,generationRunId:request.generationRunId,generatedAt:request.generatedAt,fromDate:scope.fromDate});
      holdingSnapshots.push(...batch.snapshots);result.tickersNeedingBackfill.push(...batch.result.tickersNeedingBackfill);
    }
    result.totalRows=holdingSnapshots.length;result.provisionalRows=holdingSnapshots.filter(s=>s.isProvisional).length;
    const dates=holdingSnapshots.map(s=>s.snapshotDate).sort();result.dateRange=dates.length?{from:dates[0]!,to:dates.at(-1)!}:null;
    const entries=capture.walletAccountIds.length ? (await persistence.getCashLedgerEntriesForWalletReplay(owner)).filter(e=>capture.walletAccountIds.includes(e.accountId)) : [];
    const walletSnapshots=buildCurrencyWalletSnapshots(entries,{userId:owner,generatedAt:request.generatedAt,generationRunId:request.generationRunId});
    const published=await persistence.withTransactionWriteLock(owner,async writer=>{
      await request.authorize?.(writer);
      return writer.commitCapitalReductionGeneration(owner,{replacement:true,...capture,fromDate:request.fromDate,holdingSnapshots,walletSnapshots,completedAt:new Date().toISOString()});
    });
    return {published,holdingResult:published?result:empty(),walletRows:published?walletSnapshots.length:0};
  } catch(error) {
    await persistence.withTransactionWriteLock(owner,async writer=>{
      const store=structuredClone(await writer.loadStore(owner));
      const facts=store.accounting.facts.capitalReductions;
      if(facts?.snapshotGeneration?.token!==capture.token || snapshotSourceDigest(store)!==capture.sourceDigest) return;
      facts.snapshotGeneration={...facts.snapshotGeneration,status:"failed",updatedAt:new Date().toISOString()};
      for(const action of facts.actions) if(action.generation.token===capture.token) action.generation={...action.generation,status:"failed",retryable:true,error:error instanceof Error?error.message:String(error)};
      for(const entry of facts.announcementGenerations ?? []) if(entry.generation.token===capture.token) entry.generation={...entry.generation,status:"failed",retryable:true,error:error instanceof Error?error.message:String(error)};
      await writer.saveCapitalReductionStore(owner,store);
    });
    throw error;
  }
}
