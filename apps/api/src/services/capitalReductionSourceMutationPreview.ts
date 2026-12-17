import { randomUUID } from "node:crypto";
import type { CapitalReductionSourceMutationPreviewDto, TradeConfirmationProofDto } from "@vakwen/shared-types";
import type { Persistence, TransactionWriteContext } from "../persistence/types.js";
import type { Store } from "../types/store.js";
import type { CapitalReductionSourceMutationPreviewRecord } from "../types/capitalReduction.js";
import { routeError } from "../lib/routeError.js";
import { capitalReductionDigest } from "./capitalReductionReplay.js";
import type { CapitalReductionContext } from "./capitalReduction.js";
import type { CapitalReductionSourceReservation, stageCapitalReductionSourceMutation } from "./capitalReductionReplayStage.js";
import type { ReplaySummary } from "./replayPositionHistory.js";

type Kind = CapitalReductionSourceMutationPreviewRecord["kind"];
export type SourceMutationStageResult<T extends object> = Awaited<ReturnType<typeof stageCapitalReductionSourceMutation<T>>>;
export interface SourceMutationDescriptor<T extends object> {
  kind: Kind;
  input: unknown;
  affectedAccountIds: string[];
  sourceId?: string;
  childCount?: number;
  dividendReplay?: { eventId: string; ledgerEntryId?: string };
  stageContextDigest?: string;
  stage: (freshStore: Store, reservation: CapitalReductionSourceReservation, writer: TransactionWriteContext) => Promise<SourceMutationStageResult<T>>;
  resultForConfirmation?: (staged: SourceMutationStageResult<T>) => unknown;
  confirmationSummary?: (staged: SourceMutationStageResult<T>) => string;
  positionActionPreview?: (staged: SourceMutationStageResult<T>) => CapitalReductionSourceMutationPreviewDto["positionActionPreview"];
  audit?: { ipAddress?: string; metadata: (result: T) => Record<string, unknown> };
}
export interface SourceMutationCommitResult<T extends object> {
  result: T;
  replaySummaries: ReplaySummary[];
  reusedResult: boolean;
}
function state(store: Store) {
  return store.accounting.facts.capitalReductions ??= { announcements: [], actions: [], previews: [] };
}
type SourceAccountingInput = Pick<SourceMutationDescriptor<object>, "affectedAccountIds" | "stageContextDigest" | "dividendReplay">;
type ProofCatalog = Pick<Store, "marketData" | "instruments">;

async function loadSourceStore(writer: TransactionWriteContext, owner: string, descriptor: SourceAccountingInput) {
  const { dividendReplay, affectedAccountIds } = descriptor;
  const loadCatalog = writer.loadDividendProofCatalog?.bind(writer);
  // Choose once. Memory writers publish the entire store, and cached retries need no proof read.
  if (!dividendReplay) {
    const store = await writer.loadStore(owner);
    return { store, prepareAccounting: () => accountingDigest(writer, store, descriptor, store) };
  }

  const store = await writer.loadStore(owner, loadCatalog ? { marketDataTickers: [] } : undefined);
  const prepareAccounting = async () => {
    const catalog = loadCatalog ? await loadCatalog() : store;
    const tickers = new Set<string>();
    for (const action of store.accounting.facts.capitalReductions?.actions ?? []) {
      if (affectedAccountIds.includes(action.accountId)) tickers.add(action.ticker);
    }
    // Updates must still resolve the original event to detect an event mismatch.
    const original = dividendReplay.ledgerEntryId
      ? store.accounting.facts.dividendLedgerEntries.find(entry =>
          entry.id === dividendReplay.ledgerEntryId && affectedAccountIds.includes(entry.accountId))
      : undefined;
    for (const event of catalog.marketData.dividendEvents) {
      if (event.id === dividendReplay.eventId || event.id === original?.dividendEventId) tickers.add(event.ticker);
    }
    const replayCatalog = {
      instruments: catalog.instruments.filter(row => tickers.has(row.ticker)),
      marketData: {
        instruments: catalog.marketData.instruments.filter(row => tickers.has(row.ticker)),
        dividendEvents: catalog.marketData.dividendEvents.filter(row => tickers.has(row.ticker)),
      },
    };
    if (loadCatalog) Object.assign(store, replayCatalog);
    return accountingDigest(writer, store, descriptor, replayCatalog);
  };
  return { store, prepareAccounting };
}

async function accountingDigest(writer: TransactionWriteContext, store: Store, descriptor: SourceAccountingInput, catalog: ProofCatalog) {
  for (const id of descriptor.affectedAccountIds) {
    if (!store.accounts.some(a => a.id === id && a.userId === store.userId)) throw routeError(404, "account_not_found", "Account not found");
  }
  const { capitalReductions, ...facts } = store.accounting.facts;
  return capitalReductionDigest({
    revisions: await Promise.all([...descriptor.affectedAccountIds].sort().map(async id => [id, await writer.getAccountAccountingRevision(store.userId, id)])),
    accounts: store.accounts,
    profiles: store.feeProfiles,
    bindings: store.feeProfileBindings,
    // Dividend backfills refresh these timestamps even when the economic terms are unchanged.
    instruments: descriptor.dividendReplay
      ? catalog.instruments.map(row => ({ ...row, lastSyncedAt: undefined }))
      : catalog.instruments,
    dividendEvents: descriptor.dividendReplay
      ? catalog.marketData.dividendEvents.map(row => ({ ...row, createdAt: undefined }))
      : catalog.marketData.dividendEvents,
    facts,
    stageContext: descriptor.stageContextDigest,
    actions: (capitalReductions?.actions ?? []).map(a => ({ id: a.id, revision: a.revision, status: a.status, calculation: a.calculation, reconciliation: a.reconciliation,
      derivation: a.derivation ? { revision: a.derivation.revision, sourceDigest: a.derivation.sourceDigest, projectionDigest: a.derivation.projectionDigest } : undefined })),
  });
}

function confirmationResultDigest<T extends object>(descriptor: SourceMutationDescriptor<T>, staged: SourceMutationStageResult<T>) {
  return capitalReductionDigest(descriptor.resultForConfirmation?.(staged) ?? { result: staged.result });
}

export async function previewSourceMutation<T extends object>(persistence: Persistence, context: CapitalReductionContext, descriptor: SourceMutationDescriptor<T>): Promise<CapitalReductionSourceMutationPreviewDto> {
  return persistence.withTransactionWriteLock(context.ownerUserId, async writer => {
    const accessDigest = await context.authorize(writer);
    const { store, prepareAccounting } = await loadSourceStore(writer, context.ownerUserId, descriptor);
    const accounting = await prepareAccounting();
    const previewId = randomUUID();
    const reservation: CapitalReductionSourceReservation = {
      operationId: previewId, sourceId: descriptor.sourceId ?? randomUUID(), bookedAt: new Date().toISOString(),
      childIds: Array.from({ length: descriptor.childCount ?? 0 }, () => randomUUID()),
    };
    const staged = await descriptor.stage(store, reservation, writer);
    const stagedResultDigest = confirmationResultDigest(descriptor, staged);
    const confirmationSummary = descriptor.confirmationSummary?.(staged);
    const positionActionPreview = descriptor.positionActionPreview?.(staged);
    const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const inputDigest = capitalReductionDigest(descriptor.input);
    const preview: CapitalReductionSourceMutationPreviewDto = {
      previewId, dependentCapitalReductions: staged.dependentCapitalReductions,
      capitalReductionDependencyDigest: staged.capitalReductionDependencyDigest, expiresAt, confirmationSummary, positionActionPreview,
      confirmationDigest: capitalReductionDigest({ previewId, kind: descriptor.kind, actor: context.actorId, owner: context.ownerUserId,
        accessDigest, accounting, inputDigest, reservation, stagedResultDigest, dependencyDigest: staged.capitalReductionDependencyDigest, confirmationSummary, positionActionPreview, expiresAt }),
    };
    (state(store).sourceMutationPreviews ??= []).push({ kind: descriptor.kind, actorId: context.actorId, accessDigest,
      accountingDigest: accounting, inputDigest, stagedResultDigest, affectedAccountIds: [...descriptor.affectedAccountIds], reservation,
      input: structuredClone(descriptor.input), preview });
    await writer.saveCapitalReductionStore(context.ownerUserId, store);
    return preview;
  });
}
/** Existing MCP confirmation fields may identify this same issued, actor-bound proof. */
export function getIssuedSourceMutationProof(store: Store, actorId: string, kind: Kind, input: unknown, confirmationDigest: string, confirmationSummary?: string): TradeConfirmationProofDto {
  const record = state(store).sourceMutationPreviews?.find(r => r.actorId === actorId && r.kind === kind
    && r.inputDigest === capitalReductionDigest(input) && r.preview.confirmationDigest === confirmationDigest
    && r.preview.confirmationSummary === confirmationSummary);
  if (!record) throw routeError(409, "capital_reduction_confirmation_mismatch", "Confirm the exact issued source-mutation preview");
  return { capitalReductionPreviewId: record.preview.previewId, capitalReductionDependencyDigest: record.preview.capitalReductionDependencyDigest,
    capitalReductionConfirmationDigest: record.preview.confirmationDigest };
}
/** Caller owns the transaction; staging performs no writes to live persistence. */
export async function commitSourceMutation<T extends object>(writer: TransactionWriteContext, context: CapitalReductionContext, descriptor: SourceMutationDescriptor<T>, proof: TradeConfirmationProofDto, retryOnly = false): Promise<SourceMutationCommitResult<T>> {
  const accessDigest = await context.authorize(writer);
  const { store, prepareAccounting } = await loadSourceStore(writer, context.ownerUserId, descriptor);
  const supplied = Object.values(proof).some(value => value !== undefined);
  const record = supplied ? state(store).sourceMutationPreviews?.find(r => r.preview.previewId === proof.capitalReductionPreviewId && r.actorId === context.actorId && r.kind === descriptor.kind) : undefined;
  if (supplied && (!record || record.inputDigest !== capitalReductionDigest(descriptor.input) || record.accessDigest !== accessDigest
    || record.preview.capitalReductionDependencyDigest !== proof.capitalReductionDependencyDigest
    || record.preview.confirmationDigest !== proof.capitalReductionConfirmationDigest)) throw routeError(409, "capital_reduction_confirmation_mismatch", "Confirm the exact authorized source preview");
  // The private server-produced envelope preserves the complete original response.
  if (record?.result !== undefined) {
    const cached = record.result as { version: number; result: T; replaySummaries: ReplaySummary[] };
    if (cached.version !== 1 || !cached.result || !Array.isArray(cached.replaySummaries)) throw routeError(409, "capital_reduction_result_invalid", "Stored confirmation result is unavailable");
    return { result: structuredClone(cached.result), replaySummaries: structuredClone(cached.replaySummaries), reusedResult: true };
  }
  if (retryOnly) throw routeError(409, "duplicate_idempotency_key", "Duplicate idempotency key has no committed result for this preview");
  if (record && Date.parse(record.preview.expiresAt) <= Date.now()) throw routeError(409, "capital_reduction_preview_expired", "Source preview expired; request another preview");
  const accounting = await prepareAccounting();
  if (record && record.accountingDigest !== accounting) throw routeError(409, "capital_reduction_preview_stale", "Source history changed; request another preview");
  const reservation = record?.reservation ?? { operationId: randomUUID(), sourceId: descriptor.sourceId ?? randomUUID(), bookedAt: new Date().toISOString(), childIds: Array.from({ length: descriptor.childCount ?? 0 }, () => randomUUID()) };
  const staged = await descriptor.stage(store, reservation, writer);
  if (record ? staged.capitalReductionDependencyDigest !== record.preview.capitalReductionDependencyDigest : staged.dependentCapitalReductions.length > 0) throw routeError(409, record ? "capital_reduction_preview_stale" : "capital_reduction_preview_required", "Review dependent capital reductions before posting");
  if (record && (record.stagedResultDigest !== confirmationResultDigest(descriptor, staged)
    || record.preview.confirmationSummary !== descriptor.confirmationSummary?.(staged)
    || capitalReductionDigest(record.preview.positionActionPreview ?? null) !== capitalReductionDigest(descriptor.positionActionPreview?.(staged) ?? null))) throw routeError(409, "capital_reduction_preview_stale", "The staged source result changed; request another preview");
  if (record) state(staged.store).sourceMutationPreviews!.find(r => r.preview.previewId === record.preview.previewId)!.result = structuredClone({ version: 1, result: staged.result, replaySummaries: staged.replaySummaries });
  await writer.saveCapitalReductionStore(context.ownerUserId, staged.store, true);
  if (descriptor.audit && context.actorId !== context.ownerUserId) {
    const share = (await writer.listSharesForOwner(context.ownerUserId)).active.find(s => s.granteeUserId === context.actorId);
    if (!share) throw routeError(403, "share_revoked", "Portfolio access changed");
    await writer.appendAuditLog({ actorUserId: context.actorId, action: "delegated_portfolio_write", targetUserId: context.ownerUserId,
      ipAddress: descriptor.audit.ipAddress, metadata: { ...descriptor.audit.metadata(staged.result), delegatedByUserId: context.actorId,
        ownerUserId: context.ownerUserId, contextUserId: context.ownerUserId, shareId: share.id, source: "shared_context",
        dependentCapitalReductions: staged.dependentCapitalReductions, capitalReductionDependencyDigest: staged.capitalReductionDependencyDigest } });
  }
  return { result: staged.result, replaySummaries: staged.replaySummaries, reusedResult: false };
}
