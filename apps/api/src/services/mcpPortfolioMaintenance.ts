import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { DailyBar, MarketCode } from "@vakwen/domain";
import { MARKET_CODES, marketCodeFor, type MarketCode as SharedMarketCode, type RecomputeFeeMode } from "@vakwen/shared-types";
import { routeError } from "../lib/routeError.js";
import type { McpToolHandlerContext } from "../mcp/types.js";
import type { HoldingSnapshotScopePair, McpReplayRunRecord, McpReplayScopeRecord } from "../persistence/types.js";
import type { RecomputeJob, Store } from "../types/store.js";
import { listHoldings } from "./portfolio.js";
import { previewRecompute, confirmRecompute } from "./recompute.js";
import { commitPositionReplay } from "./replayPositionHistory.js";
import { recomputeSnapshotsForTicker, generateHoldingSnapshots } from "./snapshotGeneration.js";
import { generateCurrencyWalletSnapshots } from "./currencyWalletSnapshotGeneration.js";
import { refreshReplayWallets } from "./replayWallets.js";
import { getEffectiveTickerPriceFreshnessConfig } from "./appConfig/tickerPriceFreshness.js";
import { canonicalJsonStringify } from "./canonicalJson.js";
import { enqueueDemandIntradayRefreshes } from "./market-data/intradayDemandRefresh.js";
import { isRegularSessionMarketCode } from "./market-data/marketRegularSession.js";
import { runCloseRefresh } from "./market-data/closeRefreshService.js";
import { enqueueCloseRefresh } from "./market-data/closeRefreshWorker.js";
import { TwseStockDayCloseProvider, YahooChartCloseProvider } from "./market-data/providers/index.js";
import { upsertDailyBars } from "./market-data/upserts.js";
import {
  BACKFILL_QUEUE,
  getBackfillJobSingletonKey,
  type BackfillJobData,
} from "./market-data/backfillWorker.js";

export const MCP_REPLAY_POSITION_RUN_QUEUE = "mcp-replay-position-runs";
const MAX_REPLAY_SCOPES = 50;
const MAX_SNAPSHOT_PAGE_SIZE = 200;
const REPLAY_CONFIRMATION_TTL_MS = 15 * 60 * 1000;
const MUTATION_REBUILD_MAX_ATTEMPTS = 3;

interface TickerMarketInput {
  ticker: string;
  marketCode: SharedMarketCode;
}

interface ScopedInput {
  accountIds?: string[];
  accountNames?: string[];
  tickerMarkets?: TickerMarketInput[];
}

export interface RefreshPortfolioPricesInput extends ScopedInput {
  includeIntraday?: boolean;
}

export interface RecomputePortfolioFeesPreviewInput extends ScopedInput {
  profileId?: string;
  useFallbackBindings?: boolean;
  mode?: RecomputeFeeMode;
}

export interface RecomputePortfolioFeesInput {
  jobId: string;
  confirmationSummary: string;
  confirmationDigest: string;
  fingerprint: string;
}

export type ReplayPortfolioPositionsPreviewInput = ScopedInput;

export interface ReplayPortfolioPositionsInput {
  previewId: string;
  confirmationSummary: string;
  confirmationDigest: string;
}

export interface GetReplayPortfolioPositionsRunInput {
  runId: string;
}

export interface BackfillTickersInput extends ScopedInput {
  startDate?: string;
  endDate?: string;
  includeBars?: boolean;
  includeDividends?: boolean;
}

export interface GetDailySnapshotsInput extends ScopedInput {
  startDate?: string;
  endDate?: string;
  includeProvisional?: boolean;
  limit?: number;
  offset?: number;
}

interface ScopedPair {
  accountId: string;
  accountName: string;
  ticker: string;
  marketCode: MarketCode;
}

function normalizeTicker(ticker: string): string {
  return ticker.trim().toUpperCase();
}

function assertSharedMarketCode(marketCode: string): asserts marketCode is SharedMarketCode {
  if (!(MARKET_CODES as readonly string[]).includes(marketCode)) {
    throw routeError(400, "mcp_invalid_market_code", `Unsupported marketCode ${marketCode}`);
  }
}

async function loadContextStore(deps: McpToolHandlerContext): Promise<{ userId: string; store: Store }> {
  const userId = deps.requestContext.resolvedContext.portfolioContextUserId;
  return { userId, store: await deps.app.persistence.loadStore(userId) };
}

function resolveAccountIds(store: Store, input: ScopedInput): Set<string> {
  const activeAccounts = store.accounts;
  const activeIds = new Set(activeAccounts.map((account) => account.id));
  const hasAccountIdFilter = input.accountIds !== undefined && input.accountIds.length > 0;
  const accountIds = hasAccountIdFilter
    ? new Set(input.accountIds)
    : new Set(activeIds);

  for (const accountId of accountIds) {
    if (!activeIds.has(accountId)) {
      throw routeError(404, "mcp_account_not_found", `Active account ${accountId} was not found`);
    }
  }

  if (!input.accountNames || input.accountNames.length === 0) return accountIds;
  const byName = new Map<string, Store["accounts"]>();
  for (const account of activeAccounts) {
    const key = account.name.trim().toLowerCase();
    const bucket = byName.get(key) ?? [];
    bucket.push(account);
    byName.set(key, bucket);
  }
  const fromNames = new Set<string>();
  for (const accountName of input.accountNames) {
    const matches = byName.get(accountName.trim().toLowerCase()) ?? [];
    if (matches.length === 0) {
      throw routeError(404, "mcp_account_not_found", `Active account named ${accountName} was not found`);
    }
    if (matches.length > 1) {
      throw routeError(409, "mcp_account_name_ambiguous", `Account name ${accountName} matched multiple active accounts`);
    }
    fromNames.add(matches[0]!.id);
  }
  const idList = [...accountIds].sort();
  const nameList = [...fromNames].sort();
  if (hasAccountIdFilter && (idList.length !== nameList.length || idList.some((id, index) => id !== nameList[index]))) {
    throw routeError(409, "mcp_account_filter_conflict", "accountIds and accountNames resolved to different accounts");
  }
  return fromNames;
}

function resolveHeldMarketCode(store: Store, holding: { accountId: string; ticker: string; currency: string }): MarketCode | null {
  const tradeMarkets = [...new Set(
    store.accounting.facts.tradeEvents
      .filter((trade) => trade.accountId === holding.accountId && trade.ticker === holding.ticker)
      .map((trade) => trade.marketCode),
  )];
  if (tradeMarkets.length === 1) return tradeMarkets[0]!;
  if (tradeMarkets.length > 1) {
    throw routeError(400, "mcp_ambiguous_market_scope", `Holding ${holding.ticker} has multiple trade markets; provide or repair explicit market identity`);
  }
  const instrumentMarkets = [...new Set(
    store.instruments
      .filter((instrument) => instrument.ticker === holding.ticker)
      .map((instrument) => instrument.marketCode),
  )];
  if (instrumentMarkets.length === 1) return instrumentMarkets[0]!;
  if (instrumentMarkets.length > 1) {
    throw routeError(400, "mcp_ambiguous_market_scope", `Holding ${holding.ticker} has multiple instrument markets; provide or repair explicit market identity`);
  }
  const account = store.accounts.find((item) => item.id === holding.accountId);
  return account ? marketCodeFor(account.defaultCurrency) : null;
}

function resolveHeldPairs(store: Store, userId: string, input: ScopedInput): ScopedPair[] {
  const accountIds = resolveAccountIds(store, input);
  const requestedTickerMarkets = input.tickerMarkets && input.tickerMarkets.length > 0
    ? input.tickerMarkets
    : null;
  const requested = requestedTickerMarkets
    ? new Set(requestedTickerMarkets.map((pair) => {
        assertSharedMarketCode(pair.marketCode);
        return `${normalizeTicker(pair.ticker)}\0${pair.marketCode}`;
      }))
    : null;
  const requestedTickers = requestedTickerMarkets
    ? new Set(requestedTickerMarkets.map((pair) => normalizeTicker(pair.ticker)))
    : null;
  const accountsById = new Map(store.accounts.map((account) => [account.id, account]));
  const pairs = new Map<string, ScopedPair>();
  for (const holding of listHoldings(store, userId)) {
    if (holding.quantity <= 0 || !accountIds.has(holding.accountId)) continue;
    const ticker = normalizeTicker(holding.ticker);
    if (requestedTickers && !requestedTickers.has(ticker)) continue;
    const marketCode = resolveHeldMarketCode(store, holding);
    if (!marketCode) continue;
    assertSharedMarketCode(marketCode);
    if (requested && !requested.has(`${ticker}\0${marketCode}`)) continue;
    const account = accountsById.get(holding.accountId);
    if (!account) continue;
    pairs.set(`${holding.accountId}\0${ticker}\0${marketCode}`, {
      accountId: holding.accountId,
      accountName: account.name,
      ticker,
      marketCode,
    });
  }
  if (requested) {
    const resolvedTickerMarkets = new Set([...pairs.values()].map((pair) => `${pair.ticker}\0${pair.marketCode}`));
    const missing = [...requested].filter((key) => !resolvedTickerMarkets.has(key));
    if (missing.length > 0) {
      throw routeError(400, "mcp_ticker_not_in_portfolio_scope", "tickerMarkets must be held by the selected portfolio/account scope");
    }
  }
  return [...pairs.values()].sort((left, right) =>
    left.accountName.localeCompare(right.accountName)
    || left.ticker.localeCompare(right.ticker)
    || left.marketCode.localeCompare(right.marketCode));
}

function toSnapshotScopePairs(
  accountIds: readonly string[],
  tickerMarkets: readonly TickerMarketInput[] | undefined,
): HoldingSnapshotScopePair[] | undefined {
  if (!tickerMarkets || tickerMarkets.length === 0) return undefined;
  return accountIds.flatMap((accountId) => tickerMarkets.map((pair) => {
    assertSharedMarketCode(pair.marketCode);
    return {
      accountId,
      ticker: normalizeTicker(pair.ticker),
      marketCode: pair.marketCode,
    };
  }));
}

async function opportunisticUpsertDailyBars(app: FastifyInstance, bars: DailyBar[], marketCode: MarketCode): Promise<void> {
  if (bars.length === 0) return;
  const dates = [...new Set(bars.map((bar) => bar.barDate))];
  if ("getPool" in app.persistence && typeof app.persistence.getPool === "function") {
    await upsertDailyBars(app.persistence.getPool(), bars.map((bar) => ({
      ticker: bar.ticker,
      marketCode,
      barDate: bar.barDate,
      open: bar.open,
      high: bar.high,
      low: bar.low,
      close: bar.close,
      volume: bar.volume,
      quality: bar.quality,
      sourceId: bar.source,
    })));
  } else if ("_seedDailyBars" in app.persistence && typeof app.persistence._seedDailyBars === "function") {
    app.persistence._seedDailyBars(bars.map((bar) => ({ ...bar, marketCode })));
  }
  app.tradingCalendarCache.notifyBarsUpserted(marketCode, dates);
}

export async function refreshPortfolioPrices(
  deps: McpToolHandlerContext,
  input: RefreshPortfolioPricesInput,
) {
  const { userId, store } = await loadContextStore(deps);
  const heldPairs = resolveHeldPairs(store, userId, input)
    .filter((pair) => isRegularSessionMarketCode(pair.marketCode));
  const config = getEffectiveTickerPriceFreshnessConfig();
  const syncPairs = heldPairs.slice(0, config.syncTickerCap);
  const queuedPairs = heldPairs.slice(config.syncTickerCap);
  const fallbackProviders = {
    twseStockDay: new TwseStockDayCloseProvider(),
    ...(deps.app.tickerPriceChartRequestBudget
      ? {
          yahooChartClose: new YahooChartCloseProvider({
            range: config.yahooChartRange,
            interval: config.yahooChartInterval,
            persistence: deps.app.persistence,
            requestBudget: deps.app.tickerPriceChartRequestBudget,
          }),
        }
      : {}),
  };
  const result = await runCloseRefresh({
    pairs: syncPairs,
    persistence: deps.app.persistence,
    activityPersistence: deps.app.persistence,
    tradingCalendar: deps.app.tradingCalendarCache,
    marketDataProviders: deps.app.marketDataRegistry.marketData,
    fallbackProviders,
    upsertBars: (bars, marketCode) => opportunisticUpsertDailyBars(deps.app, bars, marketCode),
    closeRefreshGraceMinutes: config.closeRefreshGraceMinutes,
    supportedMarkets: config.supportedMarkets,
    log: deps.app.log,
  });
  for (const pair of queuedPairs) {
    const jobId = await enqueueCloseRefresh(deps.app.boss ?? null, {
      ticker: pair.ticker,
      marketCode: pair.marketCode,
      requestedAt: new Date().toISOString(),
    });
    result.items.push({
      ticker: pair.ticker,
      marketCode: pair.marketCode,
      status: jobId ? "queued" : "failed",
      barDate: null,
      source: null,
      quality: null,
      ...(jobId ? {} : { error: "close_refresh_queue_unavailable" }),
    });
    result.summary[jobId ? "queued" : "failed"] += 1;
  }
  const intraday = input.includeIntraday === false
    ? null
    : await enqueueDemandIntradayRefreshes({
        pairs: heldPairs,
        boss: deps.app.boss ?? null,
        persistence: deps.app.persistence,
        tradingCalendar: deps.app.tradingCalendarCache,
        log: deps.app.log,
      });
  return { ...result, intraday, scope: { heldTickerMarketPairs: heldPairs.length, syncCap: config.syncTickerCap } };
}

export async function previewRecomputePortfolioFees(
  deps: McpToolHandlerContext,
  input: RecomputePortfolioFeesPreviewInput,
) {
  const { userId, store } = await loadContextStore(deps);
  const hasAccountFilter = (input.accountIds && input.accountIds.length > 0)
    || (input.accountNames && input.accountNames.length > 0);
  const accountIds = hasAccountFilter ? resolveAccountIds(store, input) : new Set<string>();
  if (hasAccountFilter && accountIds.size > 1) {
    throw routeError(400, "mcp_single_account_required", "preview_recompute_portfolio_fees supports one account scope per preview");
  }
  const job = previewRecompute(store, {
    userId,
    profileId: input.profileId,
    accountId: hasAccountFilter ? [...accountIds][0] : undefined,
    useFallbackBindings: input.useFallbackBindings ?? true,
    mode: input.mode ?? "KEEP_RECORDED",
    accountRevisions: Object.fromEntries(await Promise.all(
      [...new Set(store.accounting.facts.tradeEvents
        .filter((trade) => trade.userId === userId && (!hasAccountFilter || accountIds.has(trade.accountId)))
        .map((trade) => trade.accountId))]
        .map(async (accountId) => [accountId, await deps.app.persistence.getAccountAccountingRevision(userId, accountId)] as const),
    )),
  });
  await deps.app.persistence.saveRecomputeJob(job);
  const confirmation = buildRecomputeConfirmation(job, store);
  const included = includedTrades(job);
  return {
    jobId: job.id,
    status: job.status,
    mode: job.mode,
    fingerprint: job.fingerprint,
    counts: job.counts,
    impactsByCurrency: job.impactsByCurrency,
    fundingExclusions: (job.fundingExclusions ?? []).map(({ tradeEventId: _trade, accountId, ...detail }) => ({
      ...detail, accountName: store.accounts.find(row => row.id === accountId)?.name ?? "Unavailable account",
    })),
    _meta: {
      fundingExclusions: job.fundingExclusions ?? [],
      deltaTradeEventIds: included.slice(0, 100).map(item => item.tradeEventId),
    },
    dependentCapitalReductions:job.dependentCapitalReductions ?? [],
    capitalReductionDependencyDigest:job.capitalReductionDependencyDigest,
    affectedItemCount: included.length,
    confirmationSummary: confirmation.summary,
    confirmationDigest: confirmation.digest,
    expiresAt: job.expiresAt,
    deltas: included.slice(0, 100).map((item) => ({
      ticker: store.accounting.facts.tradeEvents.find(trade => trade.id === item.tradeEventId)?.ticker,
      commissionDelta: item.nextCommissionAmount - item.previousCommissionAmount,
      taxDelta: item.nextTaxAmount - item.previousTaxAmount,
    })),
    deltasTruncated: included.length > 100,
  };
}

export async function recomputePortfolioFees(
  deps: McpToolHandlerContext,
  input: RecomputePortfolioFeesInput,
) {
  const { userId, store } = await loadContextStore(deps);
  const preview = store.recomputeJobs.find((item) => item.id === input.jobId && item.userId === userId);
  if (!preview) throw routeError(404, "job_not_found", "Recompute job not found");
  const confirmation = buildRecomputeConfirmation(preview, store);
  if (input.confirmationSummary !== confirmation.summary || input.confirmationDigest !== confirmation.digest) {
    throw routeError(409, "mcp_recompute_confirmation_mismatch", "Recompute confirmation does not match the latest preview");
  }
  const workingStore = structuredClone(store);
  const job = await confirmRecompute(workingStore, userId, input.jobId, input.fingerprint, new Date(), {
    onRunning: async (runningJob) => {
      const started = await deps.app.persistence.startRecomputeJob(
        userId,
        runningJob.id,
        runningJob.startedAt ?? new Date().toISOString(),
      );
      if (!started) throw routeError(409, "recompute_preview_consumed", "Recompute preview is no longer confirmable");
    },
    onFailed: async (failedJob) => {
      await deps.app.persistence.failRecomputeJob(userId, failedJob.id, {
        startedAt: failedJob.startedAt!,
        completedAt: failedJob.completedAt ?? new Date().toISOString(),
        errorCode: failedJob.errorCode ?? "recompute_failed",
        errorMessage: failedJob.errorMessage ?? "Recompute failed",
      });
    },
  });
  try {
    const committed = await deps.app.persistence.commitRecomputeStore(userId, workingStore.accounting, job);
    if (!committed) throw routeError(409, "recompute_preview_consumed", "Recompute preview is no longer confirmable");
  } catch (error) {
    await deps.app.persistence.failRecomputeJob(userId, job.id, {
      startedAt: job.startedAt!,
      completedAt: new Date().toISOString(),
      errorCode: typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? error.code
        : "recompute_failed",
      errorMessage: error instanceof Error ? error.message : String(error),
    }).catch(() => false);
    throw error;
  }
  const snapshotRunId = randomUUID();
  setImmediate(async () => {
    try {
      const result = await generateHoldingSnapshots(userId, deps.app.persistence, { generationRunId: snapshotRunId });
      if (deps.app.boss && result.tickersNeedingBackfill.length > 0) {
        for (const { ticker, marketCode } of result.tickersNeedingBackfill) {
          await deps.app.boss.send(
            BACKFILL_QUEUE,
            { ticker, marketCode, trigger: "first_trade", includeBars: true } satisfies BackfillJobData,
            { singletonKey: getBackfillJobSingletonKey({ ticker, marketCode }) },
          );
        }
      }
      await generateCurrencyWalletSnapshots(userId, deps.app.persistence);
    } catch (error) {
      deps.app.log.warn({ err: error instanceof Error ? error.message : String(error), snapshotRunId }, "mcp_recompute_snapshot_refresh_failed");
    }
  });
  return {
    jobId: job.id,
    status: job.status,
    mode: job.mode,
    counts: job.counts,
    affectedItemCount: includedTrades(job).length,
    holdingSnapshotGenerationRunId: snapshotRunId,
    walletSnapshotRefreshQueued: true,
  };
}

function includedTrades(job: RecomputeJob) {
  const excluded = new Set(job.fundingExclusions?.map(row => row.tradeEventId));
  return job.items.filter(item => !excluded.has(item.tradeEventId));
}

function buildRecomputeConfirmation(job: RecomputeJob, store: Store): { summary: string; digest: string } {
  const impactParts = job.impactsByCurrency.map((impact) => (
    `${impact.currency}: commission ${impact.commissionDelta >= 0 ? "+" : ""}${impact.commissionDelta}, tax ${impact.taxDelta >= 0 ? "+" : ""}${impact.taxDelta}`
  ));
  const base = `${job.mode}: recompute history for ${includedTrades(job).length} trade event(s) in ${job.accountId ? `account ${store.accounts.find(row => row.id === job.accountId)?.name ?? "unavailable"}` : "all selected accounts"}; expires ${job.expiresAt}`;
  if (job.counts.excluded) impactParts.unshift(`${job.counts.excluded} excluded for confirmed funding conflicts. Review a separate purchase amendment.`);
  const summary = buildBoundedConfirmationSummary(base, impactParts);
  const digest = createHash("sha256").update(canonicalJsonStringify({
    jobId: job.id,
    userId: job.userId,
    accountId: job.accountId ?? null,
    profileId: job.profileId,
    mode: job.mode,
    fingerprint: job.fingerprint,
    expiresAt: job.expiresAt,
    counts: job.counts,
    impactsByCurrency: job.impactsByCurrency,
    fundingExclusions: job.fundingExclusions ?? [],
    dependentCapitalReductions:job.dependentCapitalReductions ?? [],
    capitalReductionDependencyDigest:job.capitalReductionDependencyDigest,
    createdAt: job.createdAt,
    items: job.items.map((item) => ({
      tradeEventId: item.tradeEventId,
      previousCommissionAmount: item.previousCommissionAmount,
      previousTaxAmount: item.previousTaxAmount,
      nextCommissionAmount: item.nextCommissionAmount,
      nextTaxAmount: item.nextTaxAmount,
      feesSource: item.feesSource,
      currency: item.currency,
      appliedProfileId: item.appliedProfileId,
      appliedFeeProfile: item.appliedFeeProfile,
    })),
  })).digest("hex");
  return { summary, digest };
}

function buildBoundedConfirmationSummary(base: string, impactParts: readonly string[]): string {
  const limit = 500;
  if (impactParts.length === 0) return `${base}; no booked currencies`.slice(0, limit);
  let included = 0;
  let summary = base;
  while (included < impactParts.length) {
    const remainingAfter = impactParts.length - included - 1;
    const suffix = remainingAfter > 0 ? `; +${remainingAfter} more currencies` : "";
    const candidate = `${summary}; ${impactParts[included]}${suffix}`;
    if (candidate.length > limit) break;
    summary = `${summary}; ${impactParts[included]}`;
    included += 1;
  }
  const remaining = impactParts.length - included;
  const marker = remaining > 0 ? `; +${remaining} more currencies` : "";
  if (`${summary}${marker}`.length <= limit) return `${summary}${marker}`;
  return `${summary.slice(0, Math.max(0, limit - marker.length))}${marker}`;
}

function buildReplayConfirmation(scopes: readonly McpReplayScopeRecord[]): { summary: string; digest: string } {
  const summary = `Replay ${scopes.length} position scope(s): ${scopes
    .map((scope) => `${scope.accountName}/${scope.ticker}.${scope.marketCode}`)
    .join(", ")}`;
  const digest = createHash("sha256").update(JSON.stringify(scopes.map((scope) => ({
    accountId: scope.accountId,
    ticker: scope.ticker,
    marketCode: scope.marketCode,
  })))).digest("hex");
  return { summary, digest };
}

export async function previewReplayPortfolioPositions(
  deps: McpToolHandlerContext,
  input: ReplayPortfolioPositionsPreviewInput,
) {
  const { userId, store } = await loadContextStore(deps);
  const heldPairs = resolveHeldPairs(store, userId, input);
  const scopes = heldPairs.slice(0, MAX_REPLAY_SCOPES).map((pair) => ({
    accountId: pair.accountId,
    accountName: pair.accountName,
    ticker: pair.ticker,
    marketCode: pair.marketCode,
  }));
  if (scopes.length === 0) throw routeError(400, "mcp_no_replay_scopes", "No held position scopes matched the request");
  const warnings = heldPairs.length > MAX_REPLAY_SCOPES
    ? [`Scope capped at ${MAX_REPLAY_SCOPES} position scopes`]
    : [];
  const confirmation = buildReplayConfirmation(scopes);
  const now = new Date();
  const preview = {
    id: randomUUID(),
    sessionUserId: deps.requestContext.resolvedContext.sessionUserId,
    portfolioContextUserId: userId,
    scopes,
    warnings,
    confirmationSummary: confirmation.summary,
    confirmationDigest: confirmation.digest,
    expiresAt: new Date(now.getTime() + REPLAY_CONFIRMATION_TTL_MS).toISOString(),
    createdAt: now.toISOString(),
  };
  await deps.app.persistence.saveMcpReplayPreview(preview);
  return preview;
}

export async function replayPortfolioPositions(
  deps: McpToolHandlerContext,
  input: ReplayPortfolioPositionsInput,
) {
  const userId = deps.requestContext.resolvedContext.portfolioContextUserId;
  const preview = await deps.app.persistence.getMcpReplayPreview(input.previewId);
  if (!preview || preview.portfolioContextUserId !== userId) {
    throw routeError(404, "mcp_replay_preview_not_found", "Replay preview not found");
  }
  if (new Date(preview.expiresAt).getTime() < Date.now()) {
    throw routeError(409, "mcp_replay_preview_expired", "Replay preview expired");
  }
  if (preview.confirmationSummary !== input.confirmationSummary || preview.confirmationDigest !== input.confirmationDigest) {
    throw routeError(409, "mcp_replay_confirmation_mismatch", "Replay confirmation does not match the latest preview");
  }
  const { store } = await loadContextStore(deps);
  const currentScopes = resolveHeldPairs(store, userId, { tickerMarkets: preview.scopes.map((scope) => ({
    ticker: scope.ticker,
    marketCode: scope.marketCode as SharedMarketCode,
  })), accountIds: [...new Set(preview.scopes.map((scope) => scope.accountId))] });
  const currentKeys = new Set(currentScopes.map((scope) => `${scope.accountId}\0${scope.ticker}\0${scope.marketCode}`));
  const previewKeys = preview.scopes.map((scope) => `${scope.accountId}\0${scope.ticker}\0${scope.marketCode}`);
  if (currentKeys.size !== previewKeys.length || previewKeys.some((key) => !currentKeys.has(key))) {
    throw routeError(409, "mcp_replay_scope_changed", "Replay scope changed after preview; create a new preview");
  }
  const now = new Date().toISOString();
  if (!deps.app.boss) {
    throw routeError(503, "mcp_replay_queue_unavailable", "Replay queue is unavailable");
  }
  const run: McpReplayRunRecord = {
    id: randomUUID(),
    previewId: preview.id,
    sessionUserId: deps.requestContext.resolvedContext.sessionUserId,
    portfolioContextUserId: userId,
    status: "queued",
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    scopes: preview.scopes.map((scope) => ({
      ...scope,
      status: "pending",
      errorMessage: null,
      replayedTradeCount: null,
      snapshotGenerationRunId: null,
      updatedAt: now,
    })),
  };
  await deps.app.persistence.createMcpReplayRun(run);
  try {
    await deps.app.boss.send(MCP_REPLAY_POSITION_RUN_QUEUE, { runId: run.id }, {
      singletonKey: preview.id,
    });
  } catch (error) {
    await deps.app.persistence.updateMcpReplayRunStatus({
      runId: run.id,
      status: "failed",
      finishedAt: new Date().toISOString(),
    });
    for (const scope of run.scopes) {
      await deps.app.persistence.updateMcpReplayRunScope({
        ...scope,
        runId: run.id,
        status: "failed",
        errorMessage: error instanceof Error ? error.message : String(error),
        updatedAt: new Date().toISOString(),
      });
    }
    throw error;
  }
  return run;
}

export async function executeReplayRun(app: FastifyInstance, userId: string, runId: string): Promise<void> {
  const run = await app.persistence.getMcpReplayRun(runId);
  if (!run || run.portfolioContextUserId !== userId) return;
  const mutationRun = await app.persistence.getPostedTransactionMutationRun(runId);
  const startedAt = new Date().toISOString();
  await app.persistence.updateMcpReplayRunStatus({ runId, status: "running", startedAt });
  if (mutationRun) {
    await app.persistence.savePostedTransactionMutationRun({
      ...mutationRun,
      status: "running",
      rebuildStatus: "running",
      startedAt: mutationRun.startedAt ?? startedAt,
    });
    try {
      await app.eventBus.publishEvent(mutationRun.ownerUserId, "posted_transaction_mutation_rebuild", {
        runId: mutationRun.id,
        previewId: mutationRun.previewId,
        operation: mutationRun.operation,
        status: "running",
        affectedAccountIds: mutationRun.affectedAccountIds,
        affectedTickers: mutationRun.affectedTickers,
      });
    } catch {
      // The durable run remains authoritative if event delivery fails.
    }
  }
  const maintenanceSnapshotMaxAttempts = 3;
  let succeeded = 0;
  let failed = 0;
  for (const scope of run.scopes) {
    await app.persistence.updateMcpReplayRunScope({ ...scope, runId, status: "running", updatedAt: new Date().toISOString() });
    const maxAttempts = mutationRun ? MUTATION_REBUILD_MAX_ATTEMPTS : maintenanceSnapshotMaxAttempts;
    let lastError: unknown = null;
    let completed = false;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        const summary = await commitPositionReplay(app.persistence, userId, scope.accountId, scope.ticker, {
          marketCode: scope.marketCode,
          deletedTradeEventIds: scope.deletedTradeEventIds,
          capitalReductionOrigin:{kind:"MAINTENANCE",operationId:runId,replayRunId:runId},
        });
        const snapshotResult = await recomputeSnapshotsForTicker(
          userId,
          scope.accountId,
          scope.ticker,
          scope.earliestReplayDate ?? "1970-01-01",
          app.persistence,
          scope.marketCode,
        );
        await app.persistence.updateMcpReplayRunScope({
          ...scope,
          runId,
          status: "succeeded",
          replayedTradeCount: summary.affectedTradeCount,
          snapshotGenerationRunId: snapshotResult.generationRunId,
          updatedAt: new Date().toISOString(),
        });
        completed = true;
        succeeded++;
        break;
      } catch (error) {
        lastError = error;
        const obsoleteGeneration = error !== null && typeof error === "object"
          && "statusCode" in error && error.statusCode === 409
          && "code" in error && error.code === "snapshot_generation_obsolete"
          && "metadata" in error && error.metadata !== null && typeof error.metadata === "object"
          && "retryable" in error.metadata && error.metadata.retryable === true;
        // A newer writer can supersede this attempt; recapture the current cohort.
        if (!mutationRun && !obsoleteGeneration) break;
      }
    }
    if (!completed) {
      await app.persistence.updateMcpReplayRunScope({
        ...scope,
        runId,
        status: "failed",
        errorMessage: lastError instanceof Error ? lastError.message : String(lastError),
        updatedAt: new Date().toISOString(),
      });
      failed++;
    }
  }
  const walletErrors = succeeded > 0 ? await refreshReplayWallets(userId, app.persistence) : [];
  const complete = failed === 0 && walletErrors.length === 0;
  const replayTerminalStatus = complete ? "completed" : succeeded === 0 ? "failed" : "completed_with_failures";
  const mutationTerminalStatus = complete ? "completed" : succeeded === 0 ? "failed" : "partially_failed";
  const completedAt = new Date().toISOString();
  await app.persistence.updateMcpReplayRunStatus({
    runId,
    status: replayTerminalStatus,
    finishedAt: completedAt,
  });
  if (mutationRun) {
    const completedReplayRun = await app.persistence.getMcpReplayRun(runId);
    const scopeKey = (scope: { accountId: string; ticker: string; marketCode: string }) =>
      `${scope.accountId}\0${scope.ticker}\0${scope.marketCode}`;
    await app.persistence.savePostedTransactionMutationRun({
      ...mutationRun,
      status: mutationTerminalStatus,
      rebuildStatus: mutationTerminalStatus,
      startedAt: mutationRun.startedAt ?? startedAt,
      completedAt,
      errors: [
        ...mutationRun.errors,
        ...walletErrors,
        ...(completedReplayRun?.scopes ?? [])
          .filter((scope) => scope.status === "failed")
          .map((scope) => ({
            code: "posted_transaction_mutation_rebuild_failed",
            message: scope.errorMessage ?? `Snapshot rebuild failed for ${scope.ticker}.${scope.marketCode}`,
          })),
      ],
      scopes: mutationRun.scopes.map((scope) => {
        const replayScope = completedReplayRun?.scopes.find((candidate) => scopeKey(candidate) === scopeKey(scope));
        return {
          ...scope,
          status: replayScope?.status === "succeeded"
            ? "completed"
            : replayScope?.status === "pending"
              ? "queued"
              : replayScope?.status ?? scope.status,
          errorMessage: replayScope?.errorMessage ?? scope.errorMessage,
        };
      }),
    });
    try {
      await app.eventBus.publishEvent(mutationRun.ownerUserId, "posted_transaction_mutation_rebuild", {
        runId: mutationRun.id,
        previewId: mutationRun.previewId,
        operation: mutationRun.operation,
        status: mutationTerminalStatus,
        affectedAccountIds: mutationRun.affectedAccountIds,
        affectedTickers: mutationRun.affectedTickers,
      });
    } catch {
      // The durable terminal state remains authoritative if event delivery fails.
    }
  }
}

export async function getReplayPortfolioPositionsRun(
  deps: McpToolHandlerContext,
  input: GetReplayPortfolioPositionsRunInput,
) {
  const userId = deps.requestContext.resolvedContext.portfolioContextUserId;
  const run = await deps.app.persistence.getMcpReplayRun(input.runId);
  if (!run || run.portfolioContextUserId !== userId) {
    throw routeError(404, "mcp_replay_run_not_found", "Replay run not found");
  }
  return run;
}

export async function backfillTickers(
  deps: McpToolHandlerContext,
  input: BackfillTickersInput,
) {
  if (!deps.app.boss) throw routeError(503, "mcp_backfill_queue_unavailable", "Backfill queue is unavailable");
  const { userId, store } = await loadContextStore(deps);
  const held = resolveHeldPairs(store, userId, {
    accountIds: input.accountIds,
    accountNames: input.accountNames,
  });
  const monitored = await deps.app.persistence.getMonitoredSet(userId);
  const eligible = new Map<string, { ticker: string; marketCode: MarketCode }>();
  for (const pair of held) eligible.set(`${pair.ticker}\0${pair.marketCode}`, pair);
  for (const pair of monitored) {
    assertSharedMarketCode(pair.marketCode);
    eligible.set(`${normalizeTicker(pair.ticker)}\0${pair.marketCode}`, {
      ticker: normalizeTicker(pair.ticker),
      marketCode: pair.marketCode,
    });
  }
  const requested = input.tickerMarkets && input.tickerMarkets.length > 0
    ? input.tickerMarkets.map((pair) => {
        assertSharedMarketCode(pair.marketCode);
        return `${normalizeTicker(pair.ticker)}\0${pair.marketCode}`;
      })
    : [...eligible.keys()];
  const enqueued = [];
  for (const key of requested) {
    const pair = eligible.get(key);
    if (!pair) throw routeError(400, "mcp_ticker_not_in_portfolio_scope", "Backfill is limited to held or monitored ticker-market pairs");
    const payload = {
      ticker: pair.ticker,
      marketCode: pair.marketCode,
      userId,
      trigger: "repair",
      startDate: input.startDate,
      endDate: input.endDate,
      includeBars: input.includeBars ?? true,
      includeDividends: input.includeDividends ?? true,
    } satisfies BackfillJobData;
    const jobId = await deps.app.boss.send(BACKFILL_QUEUE, payload, {
      singletonKey: getBackfillJobSingletonKey(payload),
    });
    enqueued.push({ ...pair, jobId });
  }
  return { enqueuedCount: enqueued.length, enqueued };
}

export async function getDailySnapshots(
  deps: McpToolHandlerContext,
  input: GetDailySnapshotsInput,
) {
  const { userId, store } = await loadContextStore(deps);
  const accountIds = [...resolveAccountIds(store, input)];
  if (accountIds.length === 0) {
    const limit = Math.min(input.limit ?? 100, MAX_SNAPSHOT_PAGE_SIZE);
    const offset = input.offset ?? 0;
    return {
      rows: [],
      summary: {
        total: 0,
        provisionalCount: 0,
        limit,
        offset,
        hasMore: false,
      },
    };
  }
  const scopePairs = toSnapshotScopePairs(accountIds, input.tickerMarkets);
  const limit = Math.min(input.limit ?? 100, MAX_SNAPSHOT_PAGE_SIZE);
  const offset = input.offset ?? 0;
  const result = await deps.app.persistence.listHoldingSnapshots(userId, {
    accountIds,
    pairs: scopePairs,
    startDate: input.startDate,
    endDate: input.endDate,
    includeProvisional: input.includeProvisional ?? true,
    limit,
    offset,
  });
  return {
    rows: result.rows,
    summary: {
      total: result.total,
      provisionalCount: result.provisionalCount,
      limit,
      offset,
      hasMore: offset + result.rows.length < result.total,
    },
  };
}
