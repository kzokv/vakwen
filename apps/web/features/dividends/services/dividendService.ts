import type {
  CapitalReductionSourceMutationPreviewDto,
  TradeConfirmationProofDto,
  DividendDailyHighlightsDto,
  DividendLedgerAggregates,
  DividendReviewEnrichmentDto,
  DividendReviewFilterDto,
  DividendReviewPrimaryDto,
  DividendReviewPrimaryQueryDto,
  DividendReviewRowDetailDto,
  DividendStockReconciliationUpdateDto,
  MarketCode,
} from "@vakwen/shared-types";
import { getJson, patchJson, postJson } from "../../../lib/api";
import type {
  DividendCalendarSnapshot,
  DividendEventListItem,
  DividendLedgerEntryDetails,
  DividendPostingPayload,
  DividendPostingResult,
  DividendReconciliationStatus,
} from "../types";
import { clearDividendReviewCaches } from "../dividendReviewCache";

export interface DividendQuery {
  fromPaymentDate?: string;
  toPaymentDate?: string;
  accountId?: string;
  ticker?: string;
  limit?: number;
  marketCode?: MarketCode;
}

export interface DividendReviewQuery {
  fromPaymentDate?: string;
  toPaymentDate?: string;
  accountIds?: string[];
  tickers?: string[];
  marketCode?: MarketCode;
  postingStatus?: string;
  reconciliationStatus?: string;
  cashStatuses?: DividendReviewFilterDto["cashStatuses"];
  stockStatuses?: DividendReviewFilterDto["stockStatuses"];
  excludeExpected?: boolean;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
  sourceComposition?: "pending";
}

interface DividendRequestOptions {
  signal?: AbortSignal;
}

export interface DividendLedgerReviewResponse {
  ledgerEntries: DividendLedgerEntryDetails[];
  reviewRows?: DividendLedgerEntryDetails[];
  total: number;
  aggregates: DividendLedgerAggregates;
}

type DividendStockReconciliationUpdateInput = Omit<DividendStockReconciliationUpdateDto, "note"> & {
  note?: string | null;
};

function buildQuery(params: DividendQuery): string {
  const query = new URLSearchParams({
    limit: String(params.limit ?? 500),
  });

  if (params.fromPaymentDate) {
    query.set("fromPaymentDate", params.fromPaymentDate);
  }
  if (params.toPaymentDate) {
    query.set("toPaymentDate", params.toPaymentDate);
  }
  if (params.accountId) {
    query.set("accountId", params.accountId);
  }
  if (params.ticker) {
    query.set("ticker", params.ticker);
  }
  if (params.marketCode) {
    query.set("marketCode", params.marketCode);
  }

  return query.toString();
}

function buildReviewQuery(params: DividendReviewQuery | DividendReviewFilterDto | DividendReviewPrimaryQueryDto): string {
  const query = new URLSearchParams();

  if (params.fromPaymentDate) query.set("fromPaymentDate", params.fromPaymentDate);
  if (params.toPaymentDate) query.set("toPaymentDate", params.toPaymentDate);
  if (params.accountIds?.length) {
    for (const accountId of params.accountIds) query.append("accountId", accountId);
  }
  if ("tickers" in params && params.tickers) {
    for (const ticker of params.tickers) query.append("ticker", ticker);
  } else if ("ticker" in params && params.ticker) {
    query.set("ticker", params.ticker);
  }
  if (params.marketCode) query.set("marketCode", params.marketCode);
  if (params.postingStatus) query.set("postingStatus", params.postingStatus);
  if (params.reconciliationStatus) query.set("reconciliationStatus", params.reconciliationStatus);
  if (params.cashStatuses?.length) {
    for (const cashStatus of params.cashStatuses) {
      if (cashStatus) query.append("cashStatus", cashStatus);
    }
  }
  if (params.stockStatuses?.length) {
    for (const stockStatus of params.stockStatuses) {
      if (stockStatus) query.append("stockStatus", stockStatus);
    }
  }
  if (params.excludeExpected) query.set("excludeExpected", "true");
  if (params.sourceComposition) query.set("sourceComposition", params.sourceComposition);
  if ("sortBy" in params && params.sortBy) query.set("sortBy", params.sortBy);
  if ("sortOrder" in params && params.sortOrder) query.set("sortOrder", params.sortOrder);
  if ("page" in params && params.page) query.set("page", String(params.page));
  if ("limit" in params && params.limit) query.set("limit", String(params.limit));

  return query.toString();
}

function unwrapEvents(payload: unknown): DividendEventListItem[] {
  if (payload && typeof payload === "object" && "dividendEvents" in payload) {
    return ((payload as { dividendEvents?: DividendEventListItem[] }).dividendEvents ?? []);
  }

  if (payload && typeof payload === "object" && "events" in payload) {
    return ((payload as { events?: DividendEventListItem[] }).events ?? []);
  }

  return Array.isArray(payload) ? (payload as DividendEventListItem[]) : [];
}

function unwrapLedger(payload: unknown): DividendLedgerEntryDetails[] {
  if (payload && typeof payload === "object" && "ledgerEntries" in payload) {
    return ((payload as { ledgerEntries?: DividendLedgerEntryDetails[] }).ledgerEntries ?? []);
  }

  if (payload && typeof payload === "object" && "entries" in payload) {
    return ((payload as { entries?: DividendLedgerEntryDetails[] }).entries ?? []);
  }

  return Array.isArray(payload) ? (payload as DividendLedgerEntryDetails[]) : [];
}

export async function fetchDividendEvents(params: DividendQuery): Promise<DividendEventListItem[]> {
  const payload = await getJson<unknown>(`/dividend-events?${buildQuery(params)}`);
  return unwrapEvents(payload);
}

export async function fetchDividendLedger(params: DividendQuery): Promise<DividendLedgerEntryDetails[]> {
  const payload = await getJson<unknown>(`/portfolio/dividends/ledger?${buildQuery(params)}`);
  return unwrapLedger(payload);
}

export async function fetchDividendCalendarSnapshot(
  params: DividendQuery,
  options: DividendRequestOptions = {},
): Promise<DividendCalendarSnapshot> {
  const payload = await getJson<unknown>(`/portfolio/dividends/calendar?${buildQuery(params)}`, { signal: options.signal });
  const events = unwrapEvents(payload);
  const ledgerEntries = unwrapLedger(payload);

  return { events, ledgerEntries };
}

export async function fetchDividendDailyHighlights(
  options: DividendRequestOptions = {},
): Promise<DividendDailyHighlightsDto> {
  const payload = await getJson<DividendDailyHighlightsDto>("/portfolio/dividends/daily-highlights", { signal: options.signal });
  return {
    payingToday: payload.payingToday ?? [],
    exDividendToday: payload.exDividendToday ?? [],
  };
}

export async function previewDividendPosting(payload: DividendPostingPayload): Promise<CapitalReductionSourceMutationPreviewDto> {
  return postJson<CapitalReductionSourceMutationPreviewDto>("/portfolio/dividends/postings/preview", payload);
}

export async function submitDividendPosting(payload: DividendPostingPayload, proof?: TradeConfirmationProofDto): Promise<DividendPostingResult> {
  const result = await postJson<DividendPostingResult>(
    "/portfolio/dividends/postings",
    { ...payload, ...proof },
    { "idempotency-key": `dividend-${payload.dividendLedgerEntryId ?? payload.dividendEventId}-${Date.now()}` },
  );
  clearDividendReviewCaches();
  return result;
}

export async function fetchDividendLedgerReview(params: DividendReviewQuery): Promise<DividendLedgerReviewResponse> {
  const payload = await getJson<DividendLedgerReviewResponse>(`/portfolio/dividends/review?${buildReviewQuery(params)}`);
  const ledgerEntries = payload.reviewRows ?? payload.ledgerEntries ?? [];
  return {
    ledgerEntries,
    total: payload.total ?? 0,
    aggregates: payload.aggregates ?? {
      totalExpectedCashAmount: {},
      totalReceivedCashAmount: {},
      openCount: 0,
      byMonth: {},
      byTicker: {},
    },
  };
}

export async function fetchDividendReviewPrimary(
  params: DividendReviewPrimaryQueryDto,
  options: DividendRequestOptions = {},
): Promise<DividendReviewPrimaryDto> {
  return getJson<DividendReviewPrimaryDto>(
    `/portfolio/dividends/review/primary?${buildReviewQuery(params)}`,
    { signal: options.signal },
  );
}

export async function fetchDividendReviewEnrichment(
  filters: DividendReviewFilterDto,
  options: DividendRequestOptions = {},
): Promise<DividendReviewEnrichmentDto> {
  const semanticFilters: DividendReviewFilterDto = {
    fromPaymentDate: filters.fromPaymentDate,
    toPaymentDate: filters.toPaymentDate,
    accountIds: filters.accountIds,
    ticker: filters.ticker,
    tickers: filters.tickers,
    marketCode: filters.marketCode,
    postingStatus: filters.postingStatus,
    reconciliationStatus: filters.reconciliationStatus,
    cashStatuses: filters.cashStatuses,
    stockStatuses: filters.stockStatuses,
    excludeExpected: filters.excludeExpected,
    sourceComposition: filters.sourceComposition,
  };
  return getJson<DividendReviewEnrichmentDto>(
    `/portfolio/dividends/review/enrichment?${buildReviewQuery(semanticFilters)}`,
    { signal: options.signal },
  );
}

export async function fetchDividendLedgerEntry(
  dividendLedgerEntryId: string,
  options: DividendRequestOptions = {},
): Promise<DividendReviewRowDetailDto> {
  return getJson<DividendReviewRowDetailDto>(
    `/portfolio/dividends/postings/${encodeURIComponent(dividendLedgerEntryId)}`,
    { signal: options.signal },
  );
}

export async function fetchDividendLedgerYears(): Promise<number[]> {
  const payload = await getJson<{ years: number[] }>("/portfolio/dividends/ledger/years");
  return payload.years ?? [];
}

export async function updateDividendReconciliation(
  dividendLedgerEntryId: string,
  status: DividendReconciliationStatus,
  note?: string,
): Promise<DividendLedgerEntryDetails> {
  const response = await patchJson<DividendLedgerEntryDetails | { ledgerEntry: DividendLedgerEntryDetails }>(
    `/portfolio/dividends/postings/${encodeURIComponent(dividendLedgerEntryId)}/reconciliation`,
    { status, note },
  );

  if (response && typeof response === "object" && "ledgerEntry" in response) {
    clearDividendReviewCaches();
    return response.ledgerEntry;
  }

  clearDividendReviewCaches();
  return response;
}

export async function updateDividendStockReconciliation(
  dividendLedgerEntryId: string,
  update: DividendStockReconciliationUpdateInput,
): Promise<DividendReviewRowDetailDto> {
  const response = await patchJson<{ ledgerEntry: DividendReviewRowDetailDto }>(
    `/portfolio/dividends/postings/${encodeURIComponent(dividendLedgerEntryId)}/stock-reconciliation`,
    update,
  );
  clearDividendReviewCaches();
  return response.ledgerEntry;
}
