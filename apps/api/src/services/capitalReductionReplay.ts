import { createHash } from "node:crypto";
import { calculateCashCapitalReduction, calculateCapitalReductionSettlement, roundToDecimal } from "@vakwen/domain";
import type { Lot } from "@vakwen/domain";
import type { AccountCapitalReductionDto, CapitalReductionCalculationDto, CapitalReductionDependentChangeDto, CapitalReductionReplayOriginDto } from "@vakwen/shared-types";
import type { AccountingStore, BookedTradeEvent, PositionAction, Store } from "../types/store.js";
import { routeError } from "../lib/routeError.js";
import { normalizeAccountingTimestamp, normalizeExecutableAccountingTimestamp } from "./accountingTimestamp.js";

function sourceInstants<T extends object>(value: T, fields: readonly (keyof T)[]): T {
  const source = { ...value };
  for (const field of fields) {
    const instant = source[field];
    if (typeof instant === "string" && instant) Object.assign(source, { [field]: normalizeAccountingTimestamp(instant) });
  }
  return source;
}

function reductionInputSource(input: NonNullable<PositionAction["capitalReduction"]>) {
  return { ...input, announcement: { ...input.announcement, conversionTimestamp: input.announcement.conversionTimestamp ? normalizeExecutableAccountingTimestamp(input.announcement.conversionTimestamp) : undefined } };
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
export function capitalReductionDigest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}
export function replayTradeSource(trade: BookedTradeEvent) {
  const source = sourceInstants(trade, ["tradeTimestamp", "bookedAt"]);
  delete source.realizedPnlAmount;
  delete source.realizedPnlCurrency;
  return source;
}
export function replayActionSource(action: PositionAction) {
  const source = sourceInstants(action, ["actionTimestamp", "bookedAt", "supersededAt"]);
  // PostgreSQL reads absent capital_reduction_detail as null. Hash newly staged
  // stock dividends the same way so reloading cannot change a downstream proof.
  if (source.actionType === "STOCK_DIVIDEND" && source.capitalReduction == null) {
    return { ...source, capitalReduction: null };
  }
  if (!source.capitalReduction) return source;
  const { repaymentReceipts, fractionSettlement, fractionAdjustments, reason, ...conversion } = reductionInputSource(source.capitalReduction);
  void [repaymentReceipts, fractionSettlement, fractionAdjustments, reason];
  return { ...source, capitalReduction: conversion };
}
export function capitalReductionScopeDigest(accounting: AccountingStore, accountId: string, ticker: string): string {
  return capitalReductionDigest({
    trades: accounting.facts.tradeEvents.filter(t => t.accountId === accountId).map(replayTradeSource).sort((a,b) => a.id.localeCompare(b.id)),
    cash: accounting.facts.cashLedgerEntries.filter(entry => entry.accountId === accountId).map(entry=>sourceInstants(entry,["bookedAt"])).sort((a,b) => a.id.localeCompare(b.id)),
    dividends: accounting.facts.dividendLedgerEntries.filter(entry => entry.accountId === accountId).map(entry=>sourceInstants(entry,["bookedAt","supersededAt"])).sort((a,b) => a.id.localeCompare(b.id)),
    actions: accounting.facts.positionActions.filter(a => a.accountId === accountId && a.ticker === ticker && a.marketCode === "TW").map(action=>({ ...sourceInstants(action,["actionTimestamp","bookedAt","supersededAt"]), capitalReduction:action.capitalReduction ? reductionInputSource(action.capitalReduction) : undefined })),
    sources: accounting.facts.capitalReductions?.actions.filter(a => a.accountId === accountId && a.ticker === ticker).map(a => ({ id:a.id, revision:a.revision, status:a.status, input:a.revisions.at(-1)?.input ? reductionInputSource(a.revisions.at(-1)!.input) : undefined })).sort((a,b) => a.id.localeCompare(b.id)),
  });
}
function calculationSnapshot(c: CapitalReductionCalculationDto): CapitalReductionCalculationDto {
  return structuredClone({ theoreticalQuantity:c.theoreticalQuantity, wholeQuantity:c.wholeQuantity, fractionalQuantity:c.fractionalQuantity, grossRepaymentAmount:c.grossRepaymentAmount, remainingCostAmount:c.remainingCostAmount, wholeCostAmount:c.wholeCostAmount, fractionalCostAmount:c.fractionalCostAmount, estimatedFractionAmount:c.estimatedFractionAmount, allocations:c.allocations });
}
export function evaluateCapitalReduction(lots: Lot[], action: PositionAction, prefix: readonly unknown[]) {
  const input = action.capitalReduction;
  if (!input) throw new Error(`Capital reduction ${action.id} is missing source details`);
  try {
    const calculation = calculateCashCapitalReduction({ lots: lots.filter(l => l.accountId === action.accountId && l.ticker === action.ticker), ...input.announcement, confirmedWholeQuantity:input.confirmedWholeQuantity });
    return { actionId:action.sourceReference ?? action.id.replace(/^pa-/, ""), calculation:calculationSnapshot(calculation), reconciliation:calculateCapitalReductionSettlement(calculation, input), lots:calculation.lots, sourceDigest:capitalReductionDigest({ prefix, input:reductionInputSource(input) }) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cause = message.includes("allocated to a lot") ? "repayment_exceeds_lot_cost"
      : message.includes("Gross repayment exceeds") ? "repayment_exceeds_aggregate_cost"
      : message.includes("delivered quantity") ? "confirmed_delivery_mismatch"
      : message.includes("fraction") || message.includes("Fraction") ? "fraction_settlement_exceeds_entitlement" : "invalid_dependent_entitlement";
    throw routeError(409, "capital_reduction_dependent_conflict", `Dependent event ${input.announcement.eventId}: ${message}`, { actionId:action.sourceReference, eventId:input.announcement.eventId, cause });
  }
}
export type CapitalReductionReplayResult = ReturnType<typeof evaluateCapitalReduction>;
export function applyCapitalReductionReplay(
  store: Pick<Store,"accounts"|"accounting">, accountId: string, ticker: string, results: readonly CapitalReductionReplayResult[],
  origin?: CapitalReductionReplayOriginDto, baseline?: readonly AccountCapitalReductionDto[],
): CapitalReductionDependentChangeDto[] {
  const facts = store.accounting.facts.capitalReductions;
  if (!facts || results.length === 0) return [];
  const scopeDigest = capitalReductionScopeDigest(store.accounting, accountId, ticker);
  const replayOrigin = origin ?? { kind:"MAINTENANCE", operationId:`replay-${scopeDigest}`, replayRunId:`replay-${scopeDigest}` };
  const auditId = `cr-replay-${capitalReductionDigest({ accountId, ticker, scopeDigest, operationId:replayOrigin.operationId })}`;
  const changes: CapitalReductionDependentChangeDto[] = [];
  let initialOrigin = false;
  const now = new Date().toISOString();
  for (const action of facts.actions.filter(a => a.accountId === accountId && a.ticker === ticker)) {
    if (action.generation.sourceDigest && action.generation.sourceDigest !== scopeDigest) action.generation = { ...action.generation, status:"stale", token:undefined, completedSourceDigest:undefined, retryable:true, updatedAt:now };
    action.generation.sourceDigest = scopeDigest;
  }
  for (const result of results) {
    const action = facts.actions.find(a => a.id === result.actionId);
    if (!action || action.status !== "POSTED") continue;
    const prior = baseline?.find(a => a.id === action.id) ?? action;
    const priorDerivation=prior.derivation ? structuredClone(prior.derivation) : undefined;
    const before = { calculation:calculationSnapshot(prior.calculation), reconciliation:structuredClone(prior.reconciliation) };
    const after = { calculation:result.calculation, reconciliation:result.reconciliation };
    const projectionDigest = capitalReductionDigest(after);
    const changed = capitalReductionDigest(before) !== projectionDigest || Boolean(prior.derivation && prior.derivation.sourceDigest !== result.sourceDigest);
    const firstConfirmation=replayOrigin.kind==="CAPITAL_REDUCTION" && replayOrigin.actionId===action.id && !baseline?.some(a=>a.id===action.id);
    if (!changed && (!firstConfirmation || prior.derivation)) continue;
    initialOrigin ||= firstConfirmation;
    const revision = (prior.derivation?.revision ?? 0) + (changed ? 1 : 0);
    action.calculation = result.calculation;
    action.reconciliation = result.reconciliation;
    action.derivation = { revision, sourceDigest:result.sourceDigest, projectionDigest, originAuditId:auditId, origin:replayOrigin, computedAt:now };
    if (!changed) continue;
    const input = action.revisions.at(-1)!.input;
    const components = [...input.repaymentReceipts, ...(input.fractionSettlement ? [input.fractionSettlement] : []), ...(input.fractionAdjustments ?? [])];
    const fromDate = [input.announcement.suspensionStartDate, input.announcement.conversionDate, action.generation.fromDate].sort()[0]!;
    action.generation = { ...action.generation, status:"stale", fromDate, sourceDigest:scopeDigest, completedSourceDigest:undefined, token:undefined, retryable:true, updatedAt:now, error:undefined };
    changes.push({ actionId:action.id, accountId, ticker, eventId:action.eventId, sourceRevision:action.revision, announcementVersion:input.announcement.version, accountName:store.accounts.find(account => account.id === accountId)?.name, officialReference:input.announcement.officialReference, conversionDate:input.announcement.conversionDate,
      evidenceReferences:[input.evidenceReference, ...components.map(c => c.evidenceReference)], receiptIds:components.map(c => c.id),
      beforeDerivationRevision:priorDerivation?.revision ?? 0, afterDerivationRevision:revision,
      beforeSourceDigest:priorDerivation?.sourceDigest ?? "", afterSourceDigest:result.sourceDigest, before, after,
      cashDeltaAmount:roundToDecimal(after.reconciliation.cashAmount-before.reconciliation.cashAmount,2), feeDeltaAmount:roundToDecimal(after.reconciliation.feeAmount-before.reconciliation.feeAmount,2), snapshotFromDate:fromDate });
  }
  if (changes.length || initialOrigin) {
    facts.replayAudits ??= [];
    if (!facts.replayAudits.some(a => a.id === auditId)) facts.replayAudits.push({ id:auditId, accountId, ticker, sourceDigest:scopeDigest, origin:replayOrigin, changes:structuredClone(changes), createdAt:now });
  }
  return changes;
}
export function assertCapitalReductionHistory(previous: AccountingStore["facts"]["capitalReductions"], next: AccountingStore["facts"]["capitalReductions"]): void {
  if (!previous) return;
  for (const old of previous.actions) {
    const current = next?.actions.find(a => a.id === old.id);
    if (!current || current.revision < old.revision || capitalReductionDigest(current.revisions.slice(0, old.revisions.length)) !== capitalReductionDigest(old.revisions)) throw new Error("Capital reduction confirmed revision history is immutable");
    if (current.revision === old.revision && current.status !== old.status) throw new Error("Capital reduction status change requires a confirmed revision");
  }
  for (const audit of previous.replayAudits ?? []) if (!next?.replayAudits?.some(a => a.id === audit.id && capitalReductionDigest(a) === capitalReductionDigest(audit))) throw new Error("Capital reduction replay audit history is immutable");
}

/** Merge only selected accounts; stale whole-owner simulation cannot erase another scope. */
export function mergeCapitalReductionFacts(
  previous: AccountingStore["facts"]["capitalReductions"], next: AccountingStore["facts"]["capitalReductions"], accountIds?: readonly string[],
): AccountingStore["facts"]["capitalReductions"] {
  if (!next) return structuredClone(previous);
  if (!previous) return structuredClone(next);
  const accounts = accountIds ? new Set(accountIds) : undefined;
  const scoped = <T extends { accountId:string }>(before: T[], after: T[]) => accounts
    ? [...before.filter(row => !accounts.has(row.accountId)), ...after.filter(row => accounts.has(row.accountId))] : after;
  const merged = structuredClone({ ...next,
    snapshotGeneration:accounts ? previous.snapshotGeneration : next.snapshotGeneration,
    recomputePreviews:accounts ? [...(previous.recomputePreviews ?? []).filter(row=>!row.affectedAccountIds.some(id=>accounts.has(id))),...(next.recomputePreviews ?? []).filter(row=>row.affectedAccountIds.some(id=>accounts.has(id)))] : next.recomputePreviews,
    sourceMutationPreviews:accounts ? [...(previous.sourceMutationPreviews ?? []).filter(row=>!row.affectedAccountIds.some(id=>accounts.has(id))),...(next.sourceMutationPreviews ?? []).filter(row=>row.affectedAccountIds.some(id=>accounts.has(id)))] : next.sourceMutationPreviews,
    draftPostingPreviews:accounts ? [...(previous.draftPostingPreviews ?? []).filter(row=>!row.affectedAccountIds.some(id=>accounts.has(id))),...(next.draftPostingPreviews ?? []).filter(row=>row.affectedAccountIds.some(id=>accounts.has(id)))] : next.draftPostingPreviews,
    actions:scoped(previous.actions, next.actions),
    replayAudits:scoped(previous.replayAudits ?? [], next.replayAudits ?? []),
    announcementGenerations:scoped(previous.announcementGenerations ?? [], next.announcementGenerations ?? []),
    tradePreviews:accounts ? [...(previous.tradePreviews ?? []).filter(row => !row.affectedAccountIds.some(id => accounts.has(id))), ...(next.tradePreviews ?? []).filter(row => row.affectedAccountIds.some(id => accounts.has(id)))] : next.tradePreviews,
    previews:accounts ? [...previous.previews.filter(row => !accounts.has(row.preview.input.accountId)), ...next.previews.filter(row => accounts.has(row.preview.input.accountId))] : next.previews,
    announcementPreviews:accounts ? [...(previous.announcementPreviews ?? []).filter(row => !accounts.has(row.preview.input.accountId)), ...(next.announcementPreviews ?? []).filter(row => accounts.has(row.preview.input.accountId))] : next.announcementPreviews,
  });
  const preserveIssued=<T extends {result?:unknown}>(before:readonly T[],after:T[]|undefined,identity:(row:T)=>string,allowExpiryRenewal=false):T[]=>{
    const records=[...(after ?? [])];
    for(const old of before){
      const current=records.find(record=>identity(record)===identity(old));
      if(!current){records.push(structuredClone(old));continue;}
      const envelope=(record:T)=>{const {result,...proof}=record;void result;if(allowExpiryRenewal && old.result===undefined) {const {expiresAt,...stable}=proof as typeof proof & {expiresAt?:string};void expiresAt;return stable;}return proof;};
      if(capitalReductionDigest(envelope(old))!==capitalReductionDigest(envelope(current))) throw new Error("Issued confirmation proof is immutable");
      if(old.result!==undefined){
        if(current.result!==undefined && capitalReductionDigest(current.result)!==capitalReductionDigest(old.result)) throw new Error("Consumed confirmation result is immutable");
        current.result=structuredClone(old.result);
      }
    }
    return records;
  };
  merged.previews=preserveIssued(previous.previews,merged.previews,record=>record.preview.previewId);
  merged.announcementPreviews=preserveIssued(previous.announcementPreviews ?? [],merged.announcementPreviews,record=>record.preview.previewId);
  merged.sourceMutationPreviews=preserveIssued(previous.sourceMutationPreviews ?? [],merged.sourceMutationPreviews,record=>record.preview.previewId);
  merged.tradePreviews=preserveIssued(previous.tradePreviews ?? [],merged.tradePreviews,record=>record.preview.previewId);
  merged.draftPostingPreviews=preserveIssued(previous.draftPostingPreviews ?? [],merged.draftPostingPreviews,record=>`${record.actorId}:${record.digest}`,true);
  const recompute=[...(merged.recomputePreviews ?? [])];
  for(const old of previous.recomputePreviews ?? []){
    const current=recompute.find(record=>record.jobId===old.jobId);
    if(!current) recompute.push(structuredClone(old));
    else if(capitalReductionDigest(current)!==capitalReductionDigest(old)) throw new Error("Issued recompute proof is immutable");
  }
  merged.recomputePreviews=recompute;
  assertCapitalReductionHistory(previous, merged);
  return merged;
}

export function capitalReductionGenerationProjectionDigest(accounting: AccountingStore, accountId: string, ticker: string): string {
  return capitalReductionDigest(accounting.facts.capitalReductions?.actions.filter(a => a.accountId === accountId && a.ticker === ticker).map(a => ({ id:a.id, revision:a.revision, status:a.status, calculation:a.calculation, reconciliation:a.reconciliation, derivation:a.derivation ? { revision:a.derivation.revision, sourceDigest:a.derivation.sourceDigest, projectionDigest:a.derivation.projectionDigest } : undefined })).sort((a,b) => a.id.localeCompare(b.id)));
}
export function capitalReductionGenerationSourceDigest(accounting: AccountingStore, accountId: string, ticker: string, announcement?: {eventId:string;version:number}): string {
  const scope = capitalReductionScopeDigest(accounting,accountId,ticker);
  return announcement ? capitalReductionDigest({ scope, announcement:accounting.facts.capitalReductions?.announcements.find(a => a.eventId===announcement.eventId && a.version===announcement.version) }) : scope;
}
export function capitalReductionGenerationMatches(store: Store, batch: import("../persistence/types.js").CapitalReductionGenerationCommit): boolean {
  const facts=store.accounting.facts.capitalReductions;
  const actions = facts?.actions.filter(a => a.accountId === batch.accountId && a.ticker === batch.ticker) ?? [];
  const generations = batch.announcement
    ? (actions.some(a => a.eventId===batch.announcement!.eventId && a.status==="POSTED") ? [] : (facts?.announcementGenerations ?? []).filter(g => g.accountId===batch.accountId && g.eventId===batch.announcement!.eventId && g.version===batch.announcement!.version).map(g => g.generation))
    : actions.map(a => a.generation);
  return generations.length > 0 && generations.every(g => g.token===batch.token && g.sourceDigest===batch.sourceDigest)
    && capitalReductionGenerationSourceDigest(store.accounting,batch.accountId,batch.ticker,batch.announcement) === batch.sourceDigest
    && capitalReductionGenerationProjectionDigest(store.accounting,batch.accountId,batch.ticker) === batch.projectionDigest;
}
export function completeCapitalReductionGeneration(store: Store, batch: import("../persistence/types.js").CapitalReductionGenerationCommit): void {
  if (batch.holdingSnapshots.some(s => s.userId !== store.userId || s.accountId !== batch.accountId || s.ticker !== batch.ticker || s.marketCode !== "TW")
    || batch.walletSnapshots.some(s => s.userId !== store.userId || s.accountId !== batch.accountId)) throw new Error("Capital reduction generation batch scope mismatch");
  const facts=store.accounting.facts.capitalReductions;
  const targets = batch.announcement ? (facts?.announcementGenerations ?? []).filter(g => g.accountId===batch.accountId && g.eventId===batch.announcement!.eventId && g.version===batch.announcement!.version)
    : (facts?.actions ?? []).filter(a => a.accountId===batch.accountId && a.ticker===batch.ticker);
  for (const target of targets) target.generation = { ...target.generation, status:"current", sourceDigest:batch.sourceDigest, completedSourceDigest:batch.sourceDigest, token:batch.token, updatedAt:batch.completedAt, retryable:false, error:undefined };
}

/** Generation bookkeeping may change alone; financial roots require accounting in the same commit. */
export function assertCapitalReductionMetadataOnly(previous: AccountingStore["facts"]["capitalReductions"], next: AccountingStore["facts"]["capitalReductions"]): void {
  const financial = (value: typeof previous) => value?.actions.map(action => ({id:action.id,accountId:action.accountId,ticker:action.ticker,eventId:action.eventId,revision:action.revision,status:action.status,revisions:action.revisions,calculation:action.calculation,reconciliation:action.reconciliation,derivation:action.derivation})).sort((a,b)=>a.id.localeCompare(b.id)) ?? [];
  if (capitalReductionDigest(financial(previous))!==capitalReductionDigest(financial(next))) throw new Error("Capital reduction financial state requires an atomic accounting commit");
}
export function invalidateCapitalReductionGenerations(accounting: AccountingStore): void {
  const facts=accounting.facts.capitalReductions;
  if (!facts) return;
  const scopes=new Map<string,string>();
  for (const action of facts.actions) {
    const key=`${action.accountId}:${action.ticker}`;
    const digest=scopes.get(key) ?? capitalReductionScopeDigest(accounting,action.accountId,action.ticker);
    scopes.set(key,digest);
    if (action.generation.sourceDigest && action.generation.sourceDigest!==digest) action.generation={...action.generation,status:"stale",sourceDigest:digest,completedSourceDigest:undefined,token:undefined,retryable:true,updatedAt:new Date().toISOString()};
  }
}

export function snapshotSourceDigest(store: Store): string {
  const facts = { ...store.accounting.facts };
  delete facts.capitalReductions;
  const sourceFacts = {
    ...facts,
    tradeEvents: facts.tradeEvents.map(replayTradeSource),
    cashLedgerEntries: facts.cashLedgerEntries.map(row=>sourceInstants(row,["bookedAt"])),
    dividendLedgerEntries: facts.dividendLedgerEntries.map(row=>sourceInstants(row,["bookedAt","supersededAt"])),
    dividendDeductionEntries: facts.dividendDeductionEntries.map(row=>sourceInstants(row,["bookedAt"])),
    dividendSourceLines: facts.dividendSourceLines.map(row=>sourceInstants(row,["bookedAt"])),
    dividendCalculationVersions: facts.dividendCalculationVersions.map(row=>sourceInstants(row,["confirmedAt","supersededAt","createdAt"])),
    positionActions: facts.positionActions.map(row=>({ ...sourceInstants(row,["actionTimestamp","bookedAt","supersededAt"]), capitalReduction:row.capitalReduction ? reductionInputSource(row.capitalReduction) : undefined })),
  };
  return capitalReductionDigest({accounts:store.accounts.map(a=>({id:a.id,userId:a.userId,defaultCurrency:a.defaultCurrency})),facts:sourceFacts,capital:store.accounting.facts.capitalReductions ? {announcements:store.accounting.facts.capitalReductions.announcements.map(row=>({ ...row, conversionTimestamp: row.conversionTimestamp ? normalizeExecutableAccountingTimestamp(row.conversionTimestamp) : undefined })),actions:store.accounting.facts.capitalReductions.actions.map(a=>({id:a.id,accountId:a.accountId,eventId:a.eventId,revision:a.revision,status:a.status,input:a.revisions.at(-1)?.input ? reductionInputSource(a.revisions.at(-1)!.input) : undefined}))} : {announcements:[],actions:[]}});
}
export function snapshotProjectionDigest(store: Store): string {
  return capitalReductionDigest({allocations:store.accounting.projections.lotAllocations.map(({createdAt:_time,...row})=>row),realized:store.accounting.facts.tradeEvents.map(t=>({id:t.id,amount:t.realizedPnlAmount,currency:t.realizedPnlCurrency})),capital:store.accounting.facts.capitalReductions?.actions.map(a=>({id:a.id,revision:a.revision,status:a.status,calculation:a.calculation,reconciliation:a.reconciliation,derivation:a.derivation ? {revision:a.derivation.revision,sourceDigest:a.derivation.sourceDigest,projectionDigest:a.derivation.projectionDigest} : undefined})) ?? []});
}
export function snapshotReplacementMatches(store: Store,batch:import("../persistence/types.js").SnapshotReplacementCommit):boolean {
  return store.accounting.facts.capitalReductions?.snapshotGeneration?.token===batch.token && snapshotSourceDigest(store)===batch.sourceDigest && snapshotProjectionDigest(store)===batch.projectionDigest;
}
export function completeSnapshotReplacement(store:Store,batch:import("../persistence/types.js").SnapshotReplacementCommit):void {
  if (batch.holdingSnapshots.some(row=>row.userId!==store.userId || !batch.holdingScopes.some(scope=>row.accountId===scope.accountId&&row.ticker===scope.ticker&&row.marketCode===scope.marketCode)) || batch.walletSnapshots.some(row=>row.userId!==store.userId || !batch.walletAccountIds.includes(row.accountId))) throw new Error("Snapshot replacement scope mismatch");
  const facts=store.accounting.facts.capitalReductions!;
  for (const target of batch.actionTargets) {
    const action=facts.actions.find(a=>a.id===target.id);
    if (!action || action.generation.token!==batch.token) throw new Error("Snapshot generation target changed");
    action.generation={...action.generation,status:"current",sourceDigest:target.sourceDigest,completedSourceDigest:target.sourceDigest,token:batch.token,updatedAt:batch.completedAt,retryable:false,error:undefined};
  }
  for (const target of batch.announcementTargets) {
    const entry=facts.announcementGenerations?.find(a=>a.accountId===target.accountId&&a.eventId===target.eventId&&a.version===target.version);
    if (!entry || entry.generation.token!==batch.token) throw new Error("Announcement generation target changed");
    entry.generation={...entry.generation,status:"current",sourceDigest:target.sourceDigest,completedSourceDigest:target.sourceDigest,token:batch.token,updatedAt:batch.completedAt,retryable:false,error:undefined};
  }
  facts.snapshotGeneration={token:batch.token,sourceDigest:batch.sourceDigest,status:"current",updatedAt:batch.completedAt};
}
