import type { RecomputeJob, Store } from "../types/store.js";
import { capitalReductionDigest } from "./capitalReductionReplay.js";

export function saveRecomputeReview(store: Store, job: RecomputeJob) {
  const facts = store.accounting.facts.capitalReductions ??= { announcements: [], actions: [], previews: [] };
  const accountIds = new Set(Object.keys(job.accountRevisions));
  if (job.accountId) accountIds.add(job.accountId);
  const tradeIds = new Set(job.items.map(item => item.tradeEventId));
  for (const trade of store.accounting.facts.tradeEvents) {
    if (tradeIds.has(trade.id)) accountIds.add(trade.accountId);
  }
  facts.recomputePreviews = (facts.recomputePreviews ?? []).filter(record => record.jobId !== job.id);
  facts.recomputePreviews.push({
    jobId: job.id,
    affectedAccountIds: [...accountIds].sort(),
    fundingExclusions: structuredClone(job.fundingExclusions ?? []),
    dependentCapitalReductions: structuredClone(job.dependentCapitalReductions ?? []),
    capitalReductionDependencyDigest: job.capitalReductionDependencyDigest ?? capitalReductionDigest([]),
  });
  return facts;
}

export const RECOMPUTE_RUNNING_LEASE_MS = 5 * 60 * 1000;

export function isRecomputeRunningLeaseExpired(startedAt: string | undefined, now: Date): boolean {
  if (!startedAt) return false;
  const startedAtMs = new Date(startedAt).getTime();
  return Number.isFinite(startedAtMs) && startedAtMs + RECOMPUTE_RUNNING_LEASE_MS <= now.getTime();
}

export function recomputeRunningLeaseCutoff(startedAt: string): string {
  const startedAtMs = new Date(startedAt).getTime();
  if (!Number.isFinite(startedAtMs)) throw new Error("Invalid recompute startedAt timestamp");
  return new Date(startedAtMs - RECOMPUTE_RUNNING_LEASE_MS).toISOString();
}
