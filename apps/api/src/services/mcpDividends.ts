import { scheduleCommittedReplayFollowUp } from "./replayPositionHistory.js";
import { capitalReductionDigest } from "./capitalReductionReplay.js";
import { stageCapitalReductionSourceMutation } from "./capitalReductionReplayStage.js";
import { previewSourceMutation,commitSourceMutation,getIssuedSourceMutationProof,type SourceMutationDescriptor } from "./capitalReductionSourceMutationPreview.js";
import type {CapitalReductionContext} from "./capitalReduction.js";
import type {PostDividendResult} from "./dividends.js";
import type { DividendSourceLine, MarketCode } from "@vakwen/shared-types";
import { roundToDecimal, validateSourceLineReconciliation } from "@vakwen/domain";
import { routeError } from "../lib/routeError.js";
import type { McpToolHandlerContext } from "../mcp/types.js";
import type { DividendDeductionEntry, DividendLedgerEntry, Store } from "../types/store.js";
import type {
  DividendLedgerListOptions,
  DividendReviewResponseRowWithDetails,
} from "../persistence/types.js";
import { buildConfirmationDigest } from "./mcpNameResolution.js";
import {
  buildDividendLedgerEntryDetails,
  postDividend,
  preparePostedCashDividendUpdate,
  resolveDividendEventMarketCode,
} from "./dividends.js";

type ReceiptSourceResult=PostDividendResult & {responseLedgerEntry?:ReturnType<typeof buildDividendLedgerEntryDetails>[number] | DividendLedgerEntry};

type ReconciliationStatus = DividendLedgerEntry["reconciliationStatus"];
type SourceCompositionStatus = DividendLedgerEntry["sourceCompositionStatus"];

interface TickerMarketInput {
  ticker: string;
  marketCode: MarketCode;
}

interface GetDividendReviewInput {
  fromPaymentDate?: string;
  toPaymentDate?: string;
  accountIds?: string[];
  accountNames?: string[];
  tickerMarkets?: TickerMarketInput[];
  postingStatus?: DividendLedgerEntry["postingStatus"];
  reconciliationStatus?: ReconciliationStatus;
  limit?: number;
  offset?: number;
}

interface DeductionInput {
  deductionType: DividendDeductionEntry["deductionType"];
  amount: number;
  currencyCode?: string;
  withheldAtSource?: boolean;
  source?: string;
  sourceReference?: string;
  note?: string;
}

interface SourceLineInput {
  id?: string;
  sourceBucket: DividendSourceLine["sourceBucket"];
  amount: number;
  currencyCode?: string;
  source?: string;
  sourceReference?: string;
  note?: string;
}

interface DividendReceiptInput {
  rowId: string;
  receivedCashAmount?: number;
  receivedStockQuantity?: number;
  deductions?: DeductionInput[];
  sourceLines?: SourceLineInput[];
  sourceCompositionStatus?: SourceCompositionStatus;
}

interface ConfirmDividendReceiptInput extends DividendReceiptInput {
  confirmationSummary: string;
  confirmationDigest: string;
  idempotencyKey: string;
}

interface AmendDividendReceiptInput extends DividendReceiptInput {
  rowId: string;
}

interface ConfirmAmendDividendReceiptInput extends AmendDividendReceiptInput {
  confirmationSummary: string;
  confirmationDigest: string;
  idempotencyKey: string;
}

interface ReconciliationInput {
  rowId: string;
  status: ReconciliationStatus;
  note?: string;
}

interface ConfirmReconciliationInput extends ReconciliationInput {
  confirmationSummary: string;
  confirmationDigest: string;
}

interface ResolvedReviewRow {
  row: DividendReviewResponseRowWithDetails;
  store: Pick<Store, "accounts">;
  userId: string;
}

type DividendReviewFetchOptions = Omit<DividendLedgerListOptions, "page" | "limit" | "sortBy" | "sortOrder">;

function contextUserId(deps: McpToolHandlerContext): string {
  return deps.requestContext.resolvedContext.portfolioContextUserId;
}

function accountNameById(store: Pick<Store, "accounts">): Map<string, string> {
  return new Map(store.accounts.map((account) => [account.id, account.name || account.id]));
}

function normalizeDeductions(input: DeductionInput[] = [], defaultCurrency = "TWD") {
  return input.map((entry) => ({
    deductionType: entry.deductionType,
    amount: entry.amount,
    currencyCode: entry.currencyCode ?? defaultCurrency,
    withheldAtSource: entry.withheldAtSource ?? true,
    source: entry.source ?? "mcp_dividend_posting",
    sourceReference: entry.sourceReference,
    note: entry.note,
  }));
}

function normalizeSourceLines(input: SourceLineInput[] = []) {
  return input.map((entry) => ({
    ...(entry.id ? { id: entry.id } : {}),
    sourceBucket: entry.sourceBucket,
    amount: entry.amount,
    currencyCode: entry.currencyCode ?? "TWD",
    source: entry.source ?? "mcp_dividend_posting",
    sourceReference: entry.sourceReference,
    note: entry.note,
  }));
}

function deductionTotal(deductions: ReadonlyArray<Pick<DividendDeductionEntry, "amount">>): number {
  return roundToDecimal(deductions.reduce((sum, deduction) => sum + deduction.amount, 0), 2);
}

function withheldDeductionTotal(deductions: ReadonlyArray<Pick<DividendDeductionEntry, "amount" | "withheldAtSource">>): number {
  return deductionTotal(deductions.filter((deduction) => deduction.withheldAtSource));
}

function actualCashEconomicAmount(
  receivedCashAmount: number,
  deductions: ReadonlyArray<Pick<DividendDeductionEntry, "amount" | "withheldAtSource">>,
): number {
  return roundToDecimal(receivedCashAmount + withheldDeductionTotal(deductions), 2);
}

function resolveSourceCompositionStatus(
  sourceLines: ReadonlyArray<SourceLineInput>,
  status?: SourceCompositionStatus,
  hasCallerSourceLines = sourceLines.length > 0,
): SourceCompositionStatus {
  if (hasCallerSourceLines && status === "unknown_pending_disclosure") {
    throw routeError(
      400,
      "mcp_dividend_source_lines_conflict",
      "sourceCompositionStatus cannot be unknown_pending_disclosure when sourceLines are provided.",
    );
  }
  if (sourceLines.length > 0) return "provided";
  return status ?? "unknown_pending_disclosure";
}

function resolvePreviewSourceLines(
  resolved: ResolvedReviewRow,
  sourceLines: ReturnType<typeof normalizeSourceLines>,
  actualCashAmount: number,
): ReturnType<typeof normalizeSourceLines> {
  if (sourceLines.length > 0 || resolved.row.instrumentType !== "STOCK" || actualCashAmount <= 0) return sourceLines;
  return [{
    sourceBucket: "DIVIDEND_INCOME",
    amount: actualCashAmount,
    currencyCode: resolved.row.cashCurrency,
    source: "dividend_posting",
    sourceReference: resolved.row.dividendEventId,
    note: undefined,
  }];
}

function assertPreviewSourceReconciliation(
  sourceLines: ReturnType<typeof normalizeSourceLines>,
  sourceCompositionStatus: SourceCompositionStatus,
  actualCashAmount: number,
): void {
  if (sourceCompositionStatus !== "provided") return;
  const reconciliation = validateSourceLineReconciliation(sourceLines, actualCashAmount);
  if (reconciliation.ok) return;
  throw routeError(
    400,
    "mcp_dividend_source_line_mismatch",
    `Dividend source lines must reconcile to gross cash within NT$1 (variance ${reconciliation.variance})`,
  );
}

function rowSummary(row: DividendReviewResponseRowWithDetails, store: Pick<Store, "accounts">) {
  const names = accountNameById(store);
  const deductions = row.deductions ?? [];
  const deductionAmount = deductionTotal(deductions);
  const actualCash = actualCashEconomicAmount(row.receivedCashAmount, deductions);
  const displayName = row.tickerName ?? null;
  const deepLink = `/dividends?view=ledger&accountId=${encodeURIComponent(row.accountId)}&ticker=${encodeURIComponent(row.ticker)}&marketCode=${encodeURIComponent(row.marketCode)}${row.paymentDate ? `&fromPaymentDate=${row.paymentDate}&toPaymentDate=${row.paymentDate}` : ""}`;

  return {
    rowId: row.id,
    rowKind: row.rowKind,
    dividendEventId: row.dividendEventId,
    dividendLedgerEntryId: row.rowKind === "ledger" ? row.id : null,
    deepLink,
    accountId: row.accountId,
    accountName: names.get(row.accountId) ?? row.accountId,
    ticker: row.ticker,
    marketCode: row.marketCode,
    displayName,
    instrumentType: row.instrumentType,
    eventType: row.eventType,
    exDividendDate: row.exDividendDate,
    paymentDate: row.paymentDate,
    cashCurrency: row.cashCurrency,
    eligibleQuantity: row.eligibleQuantity,
    expectedCashAmount: row.expectedCashAmount,
    expectedStockQuantity: row.expectedStockQuantity,
    postingStatus: row.postingStatus,
    reconciliationStatus: row.reconciliationStatus,
    receivedCashAmount: row.receivedCashAmount,
    receivedStockQuantity: row.receivedStockQuantity,
    deductionTotal: deductionAmount,
    actualCashEconomicAmount: actualCash,
    cashVarianceAmount: roundToDecimal(row.expectedCashAmount - actualCash, 2),
    stockVarianceQuantity: row.expectedStockQuantity == null ? null : row.expectedStockQuantity - row.receivedStockQuantity,
    sourceCompositionStatus: row.sourceCompositionStatus,
    canPostReceipt: row.postingStatus === "expected",
    canUpdateReconciliation: row.rowKind === "ledger" && row.postingStatus !== "expected",
    warnings: [
      ...(row.expectedStockQuantity != null && row.expectedStockQuantity > 0
        ? ["Posting a stock or mixed dividend creates or updates an inventory lot."]
        : []),
      ...(row.rowKind === "expected" && row.paymentDate === null ? ["Payment date is not set on this dividend event."] : []),
    ],
  };
}

async function resolveRow(deps: McpToolHandlerContext, rowId: string): Promise<ResolvedReviewRow> {
  const userId = contextUserId(deps);
  const store = await deps.app.persistence.loadTradeAccountContext(userId);
  const row = await deps.app.persistence.findDividendReviewRow(userId, rowId);
  if (!row) throw routeError(404, "mcp_dividend_review_row_not_found", "Dividend review row not found");
  return { row, store, userId };
}

function compareDividendReviewRows(left: DividendReviewResponseRowWithDetails, right: DividendReviewResponseRowWithDetails): number {
  if (left.paymentDate === null && right.paymentDate !== null) return 1;
  if (left.paymentDate !== null && right.paymentDate === null) return -1;
  if (left.paymentDate !== null && right.paymentDate !== null && left.paymentDate !== right.paymentDate) {
    return right.paymentDate.localeCompare(left.paymentDate);
  }
  return left.id.localeCompare(right.id);
}

async function collectReviewPage(
  deps: McpToolHandlerContext,
  userId: string,
  opts: DividendReviewFetchOptions,
  collected: Map<string, DividendReviewResponseRowWithDetails>,
  keep: number,
): Promise<void> {
  const limit = 100;
  for (let page = 1; ; page++) {
    const { rows, total } = await deps.app.persistence.listDividendReviewPage(userId, {
      ...opts, page, limit, sortBy: "paymentDate", sortOrder: "desc",
    });
    if (!rows.length) return;
    for (const row of rows) collected.set(row.id, row);
    if (collected.size > keep) {
      const ordered = [...collected.values()].sort(compareDividendReviewRows);
      for (const row of ordered.slice(keep)) collected.delete(row.id);
      // Storage breaks payment-date ties differently. Read through the boundary
      // date before skipping older pages, including across overlapping filters.
      const cutoff = ordered[keep - 1]!.paymentDate;
      const last = rows[rows.length - 1]!.paymentDate;
      if (cutoff && (!last || last < cutoff)) return;
    }
    if (page * limit >= total) return;
  }
}

function receiptPreviewPayload(resolved: ResolvedReviewRow, input: DividendReceiptInput) {
  if (resolved.row.postingStatus !== "expected") {
    throw routeError(409, "mcp_dividend_receipt_requires_expected_row", "Posting over MCP requires an expected dividend review row.");
  }
  const deductions = normalizeDeductions(input.deductions, resolved.row.cashCurrency);
  const receivedCashAmount = input.receivedCashAmount ?? resolved.row.expectedCashAmount;
  const receivedStockQuantity = input.receivedStockQuantity ?? resolved.row.expectedStockQuantity ?? 0;
  assertReceiptStockQuantityAllowed(resolved.row.eventType, receivedStockQuantity);
  const actualCashAmount = actualCashEconomicAmount(receivedCashAmount, deductions);
  const hasCallerSourceLines = (input.sourceLines?.length ?? 0) > 0;
  const sourceLines = resolvePreviewSourceLines(resolved, normalizeSourceLines(input.sourceLines), actualCashAmount);
  const sourceCompositionStatus = resolveSourceCompositionStatus(sourceLines, input.sourceCompositionStatus, hasCallerSourceLines);
  assertPreviewSourceReconciliation(sourceLines, sourceCompositionStatus, actualCashAmount);
  const summary = `Post dividend receipt for ${resolved.row.ticker} ${resolved.row.marketCode} in ${accountNameById(resolved.store).get(resolved.row.accountId) ?? resolved.row.accountId}: cash ${receivedCashAmount} ${resolved.row.cashCurrency}, stock ${receivedStockQuantity}.`;
  const digestPayload = {
    action: "post_dividend_receipt",
    ownerUserId: resolved.userId,
    rowId: resolved.row.id,
    dividendEventId: resolved.row.dividendEventId,
    accountId: resolved.row.accountId,
    receivedCashAmount,
    receivedStockQuantity,
    deductions,
    sourceLines,
    sourceCompositionStatus,
    rowFacts: rowSummary(resolved.row, resolved.store),
  };
  return {
    row: rowSummary(resolved.row, resolved.store),
    receipt: {
      receivedCashAmount,
      receivedStockQuantity,
      deductions,
      sourceLines,
      sourceCompositionStatus,
      deductionTotal: deductionTotal(deductions),
      actualCashEconomicAmount: actualCashAmount,
      stockLotImpact: receivedStockQuantity > 0
        ? "Posting this receipt will create or update a stock-dividend position action and replay projection."
        : null,
    },
    confirmationSummary: summary,
    confirmationDigest: buildConfirmationDigest(digestPayload),
    requiresConfirmation: true,
    digestPayload,
  };
}

function assertReceiptStockQuantityAllowed(eventType: string, receivedStockQuantity: number): void {
  if (eventType === "CASH" && receivedStockQuantity > 0) {
    throw routeError(400, "cash_dividend_stock_quantity_not_allowed", "Cash dividends cannot receive stock quantity.");
  }
}

function assertConfirmation(input: { confirmationSummary?: string; confirmationDigest?: string }, summary: string, digestPayload: Record<string, unknown>) {
  const digest = buildConfirmationDigest(digestPayload);
  if (!input.confirmationSummary || !input.confirmationDigest) {
    throw routeError(409, "mcp_confirmation_required", "confirmationSummary and confirmationDigest are required.", {
      expectedSummary: summary,
      expectedDigest: digest,
    });
  }
  if (input.confirmationSummary !== summary || input.confirmationDigest !== digest) {
    throw routeError(409, "mcp_confirmation_stale", "The supplied confirmationSummary or confirmationDigest is stale. Re-run the preview tool.", {
      expectedSummary: summary,
      expectedDigest: digest,
    });
  }
}

function withoutDigestPayload<T extends { digestPayload: Record<string, unknown> }>(payload: T): Omit<T, "digestPayload"> {
  const { digestPayload, ...sanitized } = payload;
  void digestPayload;
  return sanitized;
}

function resolveAccountFilterIds(store: Pick<Store, "accounts">, userId: string, input: GetDividendReviewInput): Set<string> | null {
  const idsFromIds = input.accountIds && input.accountIds.length > 0 ? new Set(input.accountIds) : null;
  if (!input.accountNames || input.accountNames.length === 0) return idsFromIds;

  const accountsByName = new Map<string, Store["accounts"]>();
  for (const account of store.accounts.filter((candidate) => candidate.userId === userId)) {
    const key = account.name.trim().toLowerCase();
    const bucket = accountsByName.get(key) ?? [];
    bucket.push(account);
    accountsByName.set(key, bucket);
  }

  const idsFromNames = new Set<string>();
  for (const accountName of input.accountNames) {
    const matches = accountsByName.get(accountName.trim().toLowerCase()) ?? [];
    if (matches.length === 0) throw routeError(404, "mcp_account_not_found", `Active account named ${accountName} was not found`);
    if (matches.length > 1) throw routeError(409, "mcp_account_name_ambiguous", `Active account name ${accountName} matched multiple accounts`);
    idsFromNames.add(matches[0]!.id);
  }

  if (idsFromIds) {
    const idList = [...idsFromIds].sort();
    const nameList = [...idsFromNames].sort();
    if (idList.length !== nameList.length || idList.some((id, index) => id !== nameList[index])) {
      throw routeError(409, "mcp_account_filter_conflict", "accountIds and accountNames resolved to different accounts");
    }
  }

  return idsFromNames;
}

export async function getDividendReview(deps: McpToolHandlerContext, input: GetDividendReviewInput = {}) {
  const userId = contextUserId(deps);
  const store = await deps.app.persistence.loadTradeAccountContext(userId);
  const names = accountNameById(store);
  const accountIds = resolveAccountFilterIds(store, userId, input);
  const tickerMarkets = input.tickerMarkets ?? [];
  const pageSize = Math.min(Math.max(input.limit ?? 25, 1), 100);
  const offset = Math.max(input.offset ?? 0, 0);
  const collected = new Map<string, DividendReviewResponseRowWithDetails>();

  const filters = tickerMarkets.length > 0 ? tickerMarkets : [undefined];
  for (const tickerMarket of filters) {
    for (const accountId of accountIds && accountIds.size > 0 ? Array.from(accountIds) : [undefined]) {
      await collectReviewPage(deps, userId, {
        accountId,
        fromPaymentDate: input.fromPaymentDate,
        toPaymentDate: input.toPaymentDate,
        ticker: tickerMarket?.ticker,
        marketCode: tickerMarket?.marketCode,
        postingStatus: input.postingStatus,
        reconciliationStatus: input.reconciliationStatus,
      }, collected, offset + pageSize + 1);
    }
  }

  const sorted = Array.from(collected.values()).sort(compareDividendReviewRows);
  const rows = sorted.slice(offset, offset + pageSize).map((row) => rowSummary(row, store));
  return {
    rows,
    limit: pageSize,
    offset,
    hasMore: sorted.length > offset + pageSize,
    accountNamesById: Object.fromEntries([...names.entries()]),
  };
}

function mutationContext(deps:McpToolHandlerContext):CapitalReductionContext {
  return {ownerUserId:contextUserId(deps),actorId:deps.requestContext.auth.sessionUserId,authorize:async reader=>{
    if(!reader || !deps.requestContext.authorizeTransaction) throw routeError(403,"mcp_authorization_context_required","Financial mutations require the current server authorization context");
    return deps.requestContext.authorizeTransaction(reader);
  }};
}
function receiptSourceInput(input:DividendReceiptInput):DividendReceiptInput {
  return {rowId:input.rowId,receivedCashAmount:input.receivedCashAmount,receivedStockQuantity:input.receivedStockQuantity,deductions:input.deductions,sourceLines:input.sourceLines,sourceCompositionStatus:input.sourceCompositionStatus};
}
function receiptSourceDescriptor(resolved:ResolvedReviewRow,input:DividendReceiptInput,amend:boolean,deps:McpToolHandlerContext):SourceMutationDescriptor<ReceiptSourceResult> {
  const kind=amend ? "DIVIDEND_UPDATE" as const : "DIVIDEND_POST" as const;
  return {kind,input:receiptSourceInput(input),affectedAccountIds:[resolved.row.accountId],
    dividendReplay: { eventId: resolved.row.dividendEventId, ledgerEntryId: amend ? resolved.row.id : undefined },
    audit:{ipAddress:deps.requestContext.sourceIp ?? undefined,metadata:result=>({tool:amend?"amend_dividend_receipt":"post_dividend_receipt",dividendLedgerEntryId:result.dividendLedgerEntry.id})},
    confirmationSummary:staged=>{const summary=`${amend?"Amend":"Post"} dividend receipt for ${staged.result.dividendEvent.ticker} ${resolveDividendEventMarketCode(staged.result.dividendEvent)} in ${accountNameById(resolved.store).get(staged.result.dividendLedgerEntry.accountId) ?? staged.result.dividendLedgerEntry.accountId}: cash ${staged.result.dividendLedgerEntry.receivedCashAmount} ${staged.result.dividendEvent.cashDividendCurrency}, stock ${staged.result.dividendLedgerEntry.receivedStockQuantity}.`;return staged.dependentCapitalReductions.length ? `${summary} Related capital reductions ${staged.dependentCapitalReductions.length}; digest ${staged.capitalReductionDependencyDigest}.` : summary;},
    stage:async(fresh,reservation)=>{const staged=await stageCapitalReductionSourceMutation<PostDividendResult>(fresh,{kind,reservation,sourceIdentity:result=>result.dividendLedgerEntry.id,
      scopes:result=>result.positionAction || result.dividendEvent.eventType!=="CASH" ? [{accountId:result.dividendLedgerEntry.accountId,ticker:result.dividendEvent.ticker,marketCode:resolveDividendEventMarketCode(result.dividendEvent)}] : [],
      applySource:draft=>{
        const current=draft.accounting.facts.dividendLedgerEntries.find(row=>row.id===resolved.row.id);
        if(current && current.version!==resolved.row.version) throw routeError(409,"dividend_version_conflict","Dividend changed while preparing the review");
        const latest={...resolved,store:draft,row:{...resolved.row,...current}};
        const payload=amend?amendReceiptPreviewPayload(latest,input):receiptPreviewPayload(latest,input);
        const deductions=payload.receipt.deductions.map((entry,index)=>({...entry,id:reservation.childIds?.[index] ?? `${reservation.operationId}-deduction-${index}`}));
        const sourceLines=payload.receipt.sourceLines.map((entry,index)=>({...entry,id:entry.id ?? reservation.childIds?.[deductions.length+index] ?? `${reservation.operationId}-source-${index}`}));
        if(amend) return preparePostedCashDividendUpdate(draft,resolved.userId,{accountId:resolved.row.accountId,dividendEventId:resolved.row.dividendEventId,dividendLedgerEntryId:resolved.row.id,expectedVersion:resolved.row.version,receivedCashAmount:payload.receipt.receivedCashAmount,receivedStockQuantity:payload.receipt.receivedStockQuantity,deductions,sourceLines,sourceCompositionStatus:payload.receipt.sourceCompositionStatus,bookedAt:reservation.bookedAt,operationId:reservation.operationId,replacementLedgerEntryId:`${resolved.row.id}:replacement:${reservation.sourceId}`}).response;
        return postDividend(draft,resolved.userId,{id:reservation.sourceId,operationId:reservation.operationId,bookedAt:reservation.bookedAt,accountId:resolved.row.accountId,dividendEventId:resolved.row.dividendEventId,receivedCashAmount:payload.receipt.receivedCashAmount,receivedStockQuantity:payload.receipt.receivedStockQuantity,deductions,sourceLines,sourceCompositionStatus:payload.receipt.sourceCompositionStatus});
      }});
      const current=staged.store.accounting.facts.dividendLedgerEntries.find(row=>row.id===staged.result.dividendLedgerEntry.id) ?? staged.result.dividendLedgerEntry;
      const responseLedgerEntry=buildDividendLedgerEntryDetails(staged.store,[{...current,deductions:staged.result.dividendDeductionEntries,sourceLines:staged.result.dividendSourceLines}])[0] ?? current;
      return {...staged,result:{...staged.result,responseLedgerEntry:structuredClone(responseLedgerEntry)}};
    },
  };
}
type ReceiptConfirmationResponse = {
  dividendLedgerEntryId:string;
  ledgerEntry:NonNullable<ReceiptSourceResult["responseLedgerEntry"]>;
  confirmationSummary:string;
  confirmationDigest:string;
};
function confirmReceiptSource(deps:McpToolHandlerContext,input:ConfirmDividendReceiptInput,amend:false):Promise<ReceiptConfirmationResponse & {posted:true}>;
function confirmReceiptSource(deps:McpToolHandlerContext,input:ConfirmDividendReceiptInput,amend:true):Promise<ReceiptConfirmationResponse & {amended:true}>;
async function confirmReceiptSource(deps:McpToolHandlerContext,input:ConfirmDividendReceiptInput,amend:boolean):Promise<ReceiptConfirmationResponse & ({posted:true}|{amended:true})> {
  const context=mutationContext(deps),owner=context.ownerUserId,kind=amend?"DIVIDEND_UPDATE" as const:"DIVIDEND_POST" as const;
  const normalized=receiptSourceInput(input);
  const claimed=await deps.app.persistence.claimIdempotencyKey(owner,input.idempotencyKey);
  try {
    const initial=await deps.app.persistence.loadStore(owner, { marketDataTickers: [] });
    const consumed=initial.accounting.facts.capitalReductions?.sourceMutationPreviews?.find(record=>record.kind===kind&&record.actorId===context.actorId&&record.inputDigest===capitalReductionDigest(normalized)&&record.preview.confirmationDigest===input.confirmationDigest&&record.preview.confirmationSummary===input.confirmationSummary&&record.result!==undefined);
    let committed;
    if(consumed){
      const descriptor:SourceMutationDescriptor<ReceiptSourceResult>={kind,input:normalized,affectedAccountIds:consumed.affectedAccountIds,stage:async()=>{throw new Error("Consumed source preview must not restage");}};
      committed=await deps.app.persistence.withTransactionWriteLock(owner,async writer=>{
        const fresh=await writer.loadStore(owner, { marketDataTickers: [] });
        const proof=getIssuedSourceMutationProof(fresh,context.actorId,kind,normalized,input.confirmationDigest,input.confirmationSummary);
        return commitSourceMutation(writer,context,descriptor,proof,!claimed);
      });
    }else{
      if(!claimed) throw routeError(409,"duplicate_idempotency_key","duplicate idempotency key");
      const resolved=await resolveRow(deps,input.rowId),descriptor=receiptSourceDescriptor(resolved,input,amend,deps);
      committed=await deps.app.persistence.withTransactionWriteLock(owner,async writer=>{
        const fresh=await writer.loadStore(owner, { marketDataTickers: [] });
        let proof;
        try {proof=getIssuedSourceMutationProof(fresh,context.actorId,kind,normalized,input.confirmationDigest,input.confirmationSummary);}
        catch(error){
          if((error as {code?:string}).code!=="capital_reduction_confirmation_mismatch") throw error;
          const legacy=amend?amendReceiptPreviewPayload(resolved,input):receiptPreviewPayload(resolved,input);
          assertConfirmation(input,legacy.confirmationSummary,legacy.digestPayload);
          proof={};
        }
        return commitSourceMutation(writer,context,descriptor,proof);
      });
    }
    const result=committed.result;
    if(!committed.reusedResult) await deps.app.eventBus.publishEvent(owner,amend?"dividend_updated":"dividend_posted",{dividendLedgerEntryId:result.dividendLedgerEntry.id,dividendEventId:result.dividendEvent.id,accountId:result.dividendLedgerEntry.accountId,version:result.dividendLedgerEntry.version});
    if(!committed.reusedResult) for(const summary of committed.replaySummaries) scheduleCommittedReplayFollowUp(deps.app.persistence,deps.app.eventBus,owner,summary,{logger:deps.requestContext.logger,snapshotFromDate:result.positionAction?.actionDate ?? result.dividendEvent.paymentDate ?? "1970-01-01",marketCode:result.positionAction?.marketCode ?? resolveDividendEventMarketCode(result.dividendEvent)});
    const ledgerEntry=result.responseLedgerEntry ?? result.dividendLedgerEntry;
    const response={dividendLedgerEntryId:result.dividendLedgerEntry.id,ledgerEntry,confirmationSummary:input.confirmationSummary,confirmationDigest:input.confirmationDigest};
    return amend ? {...response,amended:true} : {...response,posted:true};
  } catch (error) {
    if (claimed) await deps.app.persistence.releaseIdempotencyKey(owner, input.idempotencyKey);
    if (error !== null && typeof error === "object"
      && "statusCode" in error && error.statusCode === 409
      && "code" in error && error.code === "capital_reduction_preview_stale") {
      const metadata = "metadata" in error && error.metadata !== null && typeof error.metadata === "object"
        ? Object.fromEntries(Object.entries(error.metadata)) : undefined;
      throw routeError(409, "mcp_confirmation_stale", "The dividend receipt preview is stale. Re-run the preview tool.", metadata);
    }
    throw error;
  }
}
export async function previewPostDividendReceipt(deps:McpToolHandlerContext,input:DividendReceiptInput) {
  const resolved=await resolveRow(deps,input.rowId),payload=receiptPreviewPayload(resolved,input);
  const issued=await previewSourceMutation(deps.app.persistence,mutationContext(deps),receiptSourceDescriptor(resolved,input,false,deps));
  return {...withoutDigestPayload(payload),...issued};
}
export async function postDividendReceipt(deps:McpToolHandlerContext,input:ConfirmDividendReceiptInput) {return confirmReceiptSource(deps,input,false);}

function amendReceiptPreviewPayload(resolved: ResolvedReviewRow, input: AmendDividendReceiptInput) {
  if (resolved.row.rowKind !== "ledger" || resolved.row.postingStatus !== "posted") {
    throw routeError(409, "mcp_dividend_amend_requires_posted_row", "Dividend receipt amendments require a posted dividend ledger row.");
  }
  const deductions = normalizeDeductions(
    input.deductions ?? resolved.row.deductions,
    resolved.row.cashCurrency,
  );
  const receivedCashAmount = input.receivedCashAmount ?? resolved.row.receivedCashAmount;
  const receivedStockQuantity = input.receivedStockQuantity ?? resolved.row.receivedStockQuantity;
  assertReceiptStockQuantityAllowed(resolved.row.eventType, receivedStockQuantity);
  const actualCashAmount = actualCashEconomicAmount(receivedCashAmount, deductions);
  const hasCallerSourceLines = input.sourceLines !== undefined;
  const sourceLines = normalizeSourceLines(input.sourceLines ?? resolved.row.sourceLines);
  const sourceCompositionStatus = resolveSourceCompositionStatus(
    sourceLines,
    input.sourceCompositionStatus ?? resolved.row.sourceCompositionStatus,
    hasCallerSourceLines,
  );
  assertPreviewSourceReconciliation(sourceLines, sourceCompositionStatus, actualCashAmount);
  const summary = `Amend dividend receipt for ${resolved.row.ticker} ${resolved.row.marketCode} in ${accountNameById(resolved.store).get(resolved.row.accountId) ?? resolved.row.accountId}: cash ${receivedCashAmount} ${resolved.row.cashCurrency}, stock ${receivedStockQuantity}.`;
  const digestPayload = {
    action: "amend_dividend_receipt",
    ownerUserId: resolved.userId,
    rowId: resolved.row.id,
    dividendLedgerEntryId: resolved.row.id,
    dividendEventId: resolved.row.dividendEventId,
    accountId: resolved.row.accountId,
    version: resolved.row.version,
    receivedCashAmount,
    receivedStockQuantity,
    deductions,
    sourceLines,
    sourceCompositionStatus,
    rowFacts: rowSummary(resolved.row, resolved.store),
  };
  return {
    row: rowSummary(resolved.row, resolved.store),
    receipt: {
      receivedCashAmount,
      receivedStockQuantity,
      deductions,
      sourceLines,
      sourceCompositionStatus,
      deductionTotal: deductionTotal(deductions),
      actualCashEconomicAmount: actualCashAmount,
      stockLotImpact: receivedStockQuantity !== resolved.row.receivedStockQuantity
        ? "Amending this receipt will update the linked stock-dividend position action and replay projection unless a blocking sell requires reversal plus replacement."
        : null,
    },
    confirmationSummary: summary,
    confirmationDigest: buildConfirmationDigest(digestPayload),
    requiresConfirmation: true,
    digestPayload,
  };
}

export async function previewAmendDividendReceipt(deps:McpToolHandlerContext,input:AmendDividendReceiptInput) {
  const resolved=await resolveRow(deps,input.rowId),payload=amendReceiptPreviewPayload(resolved,input);
  const issued=await previewSourceMutation(deps.app.persistence,mutationContext(deps),receiptSourceDescriptor(resolved,input,true,deps));
  return {...withoutDigestPayload(payload),...issued};
}
export async function amendDividendReceipt(deps:McpToolHandlerContext,input:ConfirmAmendDividendReceiptInput) {return confirmReceiptSource(deps,input,true);}

function reconciliationPreviewPayload(resolved: ResolvedReviewRow, input: ReconciliationInput) {
  if (resolved.row.rowKind !== "ledger" || resolved.row.postingStatus === "expected") {
    throw routeError(409, "mcp_dividend_reconciliation_requires_ledger_row", "Reconciliation updates require a posted dividend ledger row.");
  }
  if (input.status === "explained" && !input.note?.trim()) {
    throw routeError(400, "mcp_dividend_reconciliation_note_required", "A note is required for explained reconciliation status.");
  }
  const summary = `Update dividend reconciliation for ${resolved.row.ticker} ${resolved.row.marketCode} to ${input.status}.`;
  const digestPayload = {
    action: "update_dividend_reconciliation",
    ownerUserId: resolved.userId,
    rowId: resolved.row.id,
    dividendLedgerEntryId: resolved.row.id,
    version: resolved.row.version,
    status: input.status,
    note: input.note?.trim() || null,
    rowFacts: rowSummary(resolved.row, resolved.store),
  };
  return {
    row: rowSummary(resolved.row, resolved.store),
    nextStatus: input.status,
    note: input.note?.trim() || null,
    confirmationSummary: summary,
    confirmationDigest: buildConfirmationDigest(digestPayload),
    requiresConfirmation: true,
    digestPayload,
  };
}

export async function previewUpdateDividendReconciliation(deps: McpToolHandlerContext, input: ReconciliationInput) {
  const resolved = await resolveRow(deps, input.rowId);
  return withoutDigestPayload(reconciliationPreviewPayload(resolved, input));
}

export async function updateDividendReconciliation(deps: McpToolHandlerContext, input: ConfirmReconciliationInput) {
  const resolved = await resolveRow(deps, input.rowId);
  const preview = reconciliationPreviewPayload(resolved, input);
  assertConfirmation(input, preview.confirmationSummary, preview.digestPayload);
  await deps.app.persistence.updateDividendReconciliationStatus(
    resolved.userId,
    resolved.row.id,
    input.status,
    input.note?.trim() || undefined,
    resolved.row.version,
  );
  const detailed = await deps.app.persistence.getDividendLedgerEntryWithDetails(resolved.userId, resolved.row.id);
  const latestStore = await deps.app.persistence.loadStore(resolved.userId, { marketDataTickers: [resolved.row.ticker] });
  const ledgerEntry = detailed ? buildDividendLedgerEntryDetails(latestStore, [detailed])[0] : null;
  if (ledgerEntry) {
    await deps.app.eventBus.publishEvent(resolved.userId, "dividend_reconciliation_changed", {
      dividendLedgerEntryId: ledgerEntry.id,
      dividendEventId: ledgerEntry.dividendEventId,
      accountId: ledgerEntry.accountId,
      reconciliationStatus: ledgerEntry.reconciliationStatus,
      version: ledgerEntry.version,
    });
  }
  return {
    updated: true,
    dividendLedgerEntryId: resolved.row.id,
    ledgerEntry,
    confirmationSummary: preview.confirmationSummary,
    confirmationDigest: preview.confirmationDigest,
  };
}
