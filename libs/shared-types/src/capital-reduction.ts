import type { PurchasePaymentDto, DraftPurchaseInput, McpTransactionDraftPostingPreviewGroupDto } from "./index.js";

/** Decimal source inputs remain strings; displayed numbers must never replace source precision. */
export interface CapitalReductionAnnouncementDto {
  eventId: string;
  version: number;
  ticker: string;
  marketCode: "TW";
  venue: "TWSE" | "TPEX";
  instrumentType: "STOCK";
  currency: "TWD";
  officialReference: string;
  sourceUrl: string;
  publishedDate: string;
  reductionDate: string;
  suspensionStartDate: string;
  suspensionEndDate: string;
  exchangeRecordDate: string;
  conversionDate: string;
  conversionTimestamp?: string;
  scheduledPaymentDate: string;
  ratioNumerator: string;
  ratioDenominator: string;
  repaymentPerOldShare: string;
  payoutRounding: "FLOOR" | "HALF_UP";
  officialReferencePrice?: string;
  fractionReferencePrice?: string;
}
export interface CapitalReductionRepaymentDto {
  id: string;
  evidenceReference: string;
  receivedDate: string;
  /** Classification-only entries have cashAmount zero. */
  grossAmount: number;
  cashAmount: number;
  feeAmount: number;
}
export interface CapitalReductionFractionSettlementDto {
  id: string;
  evidenceReference: string;
  receivedDate: string;
  grossAmount: number;
  processingFeeAmount: number;
  feeOffsetAmount: number;
  cashAmount: number;
  feeCashPaidAmount: number;
}
export interface CapitalReductionFractionAdjustmentDto {
  id: string;
  evidenceReference: string;
  occurredDate: string;
  processingFeeAmount: number;
  feeOffsetAmount: number;
  cashAmount: number;
  feeCashPaidAmount: number;
}
export interface CapitalReductionInputDto {
  operation: "POST" | "RECONCILE" | "AMEND" | "VOID" | "RESTORE";
  accountId: string;
  ticker: string;
  announcement: CapitalReductionAnnouncementDto;
  actionId?: string;
  expectedRevision?: number;
  confirmedWholeQuantity: number;
  evidenceReference: string;
  reason: string;
  repaymentReceipts: CapitalReductionRepaymentDto[];
  fractionSettlement?: CapitalReductionFractionSettlementDto;
  fractionAdjustments?: CapitalReductionFractionAdjustmentDto[];
}
export interface CapitalReductionCalculationDto {
  theoreticalQuantity: string;
  wholeQuantity: number;
  fractionalQuantity: string;
  grossRepaymentAmount: number;
  remainingCostAmount: number;
  wholeCostAmount: number;
  fractionalCostAmount: number;
  estimatedFractionAmount: number | null;
  allocations: Array<{ lotId: string; oldQuantity: number; oldCostAmount: number; wholeQuantity: number; repaymentAmount: number; wholeCostAmount: number }>;
}
export interface CapitalReductionReconciliationDto {
  outstandingRepaymentAmount: number;
  cashAmount: number;
  feeAmount: number;
  fractionalRealizedAmount: number;
  outstandingFractionFeeAmount: number;
  outstandingFractionProceedsAmount: number;
  fractionalStatus: "NONE" | "PENDING" | "SETTLED";
  reconciled: boolean;
}
export interface CapitalReductionValuationDto {
  status: "SUSPENDED" | "MARKET" | "OFFICIAL_REFERENCE" | "INCOMPLETE";
  valuationDate: string | null;
  sharePrice: number | null;
  deliveredShareValue: number | null;
  repaymentReceivableValue: number;
  pendingFractionValue: number | null;
  totalAssetValue: number | null;
  unresolvedFees: boolean;
}
export interface CapitalReductionGenerationDto {
  status: "stale" | "queued" | "running" | "failed" | "current";
  sourceDigest?: string;
  completedSourceDigest?: string;
  token?: string;
  fromDate: string;
  updatedAt: string;
  error?: string;
  retryable: boolean;
}
export interface CapitalReductionRevisionDto {
  revision: number;
  operation: CapitalReductionInputDto["operation"];
  actorId: string;
  confirmedAt: string;
  reason: string;
  input: CapitalReductionInputDto;
  calculation: CapitalReductionCalculationDto;
  reconciliation: CapitalReductionReconciliationDto;
  supersededFactIds: string[];
  dependentCapitalReductions?: CapitalReductionDependentChangeDto[];
  replayAuditId?: string;
}
export interface AccountCapitalReductionDto {
  derivation?: CapitalReductionDerivationDto;
  id: string;
  accountId: string;
  ticker: string;
  eventId: string;
  revision: number;
  status: "POSTED" | "VOIDED";
  revisions: CapitalReductionRevisionDto[];
  calculation: CapitalReductionCalculationDto;
  reconciliation: CapitalReductionReconciliationDto;
  valuation: CapitalReductionValuationDto;
  generation: CapitalReductionGenerationDto;
}
export interface CapitalReductionPreviewDto {
  dependentCapitalReductions?: CapitalReductionDependentChangeDto[];
  capitalReductionDependencyDigest?: string;
  previewId: string;
  fingerprint: string;
  confirmationDigest: string;
  confirmationSummary: string;
  expiresAt: string;
  input: CapitalReductionInputDto;
  calculation: CapitalReductionCalculationDto | null;
  reconciliation: CapitalReductionReconciliationDto | null;
  valuation: CapitalReductionValuationDto | null;
  priorAction?: AccountCapitalReductionDto;
  eligibleLots: Array<{ id: string; openQuantity: number; totalCostAmount: number; openedAt: string; openedSequence?: number }>;
  supersededFactIds: string[];
  laterSales: Array<{ tradeEventId: string; priorCostAmount: number; nextCostAmount: number; differenceAmount: number }>;
  affectedSnapshotDates: string[];
  cashDifferenceAmount: number;
  receivableDifferenceAmount: number;
  warnings: string[];
  blockers: Array<{ code: string; message: string }>;
}
export interface CapitalReductionConfirmDto {
  previewId: string;
  fingerprint: string;
  confirmationDigest: string;
  confirmationSummary: string;
  confirmed: true;
}
export interface CapitalReductionPortfolioSummaryDto {
  currency: "TWD";
  outstandingRepaymentAmount: number;
  pendingFractionValueAmount: number | null;
  pendingFractionCostAmount: number;
  confirmedFeeAmount: number;
  fractionalRealizedAmount: number;
  outstandingFractionFeeAmount: number;
  outstandingFractionProceedsAmount: number;
  cashBalanceAmount: number;
  deliveredStockValueAmount: number | null;
  navAmount: number | null;
  valuationComplete: boolean;
  generationStatus: CapitalReductionGenerationDto["status"];
  returnsComplete: boolean;
}
export interface CapitalReductionAnnouncementInputDto {
  accountId: string;
  announcement: CapitalReductionAnnouncementDto;
  reason: string;
}
export interface CapitalReductionAnnouncementPreviewDto {
  previewId: string;
  fingerprint: string;
  confirmationDigest: string;
  confirmationSummary: string;
  expiresAt: string;
  input: CapitalReductionAnnouncementInputDto;
  blockers: Array<{ code: string; message: string }>;
  warnings: string[];
}
export interface CapitalReductionAnnouncementGenerationDto {
  accountId: string;
  eventId: string;
  version: number;
  generation: CapitalReductionGenerationDto;
}
/** Canonical parent link on cash-ledger wire records; sourceReference identifies one effect. */
export interface CapitalReductionCashEffectLinkDto {
  relatedCapitalReductionId?: string;
}

export type CapitalReductionReplayOriginDto = { operationId: string } & (
  | { kind: "CAPITAL_REDUCTION"; actionId: string; revision: number }
  | { kind: "TRADE_POST"; tradeEventIds: string[] }
  | { kind: "POSTED_TRANSACTION_MUTATION"; previewId: string; runId: string }
  | { kind: "RECOMPUTE"; jobId: string }
  | { kind: "POSITION_ACTION"; positionActionId: string }
  | { kind: "DIVIDEND_MUTATION"; ledgerEntryIds: string[] }
  | { kind: "MAINTENANCE"; replayRunId: string }
  | { kind: "LEGACY_REPAIR"; repairKey: string }
);
export interface CapitalReductionDerivationDto {
  revision: number;
  sourceDigest: string;
  projectionDigest: string;
  originAuditId: string;
  origin: CapitalReductionReplayOriginDto;
  computedAt: string;
}
export interface CapitalReductionProjectionSnapshotDto {
  calculation: CapitalReductionCalculationDto;
  reconciliation: CapitalReductionReconciliationDto;
}
export interface CapitalReductionDependentChangeDto {
  actionId: string; accountId: string; ticker: string; eventId: string;
  sourceRevision: number; announcementVersion: number;
  accountName?: string; officialReference?: string; conversionDate?: string;
  evidenceReferences: string[]; receiptIds: string[];
  beforeDerivationRevision: number; afterDerivationRevision: number;
  beforeSourceDigest: string; afterSourceDigest: string;
  before: CapitalReductionProjectionSnapshotDto;
  after: CapitalReductionProjectionSnapshotDto;
  cashDeltaAmount: number; feeDeltaAmount: number;
  snapshotFromDate: string;
}

export interface AiTradeReviewRowDto extends PurchasePaymentDto, DraftPurchaseInput {
  accountId: string;
  accountName: string;
  rowNumber: number;
  ticker: string;
  type: "BUY" | "SELL";
  tradeDate: string;
  priceCurrency: string;
  grossValueAmount: number;
  calculatedGrossAmount?: number;
  grossMismatch: boolean;
  calculatedCommissionAmount?: number;
  commissionMismatch?: boolean;
  calculatedTaxAmount?: number;
  taxMismatch?: boolean;
  commissionAmount: number;
  taxAmount: number;
  bookedCostAmount?: number;
  netCashImpactAmount: number;
  settlementAmount: number;
}

export interface CapitalReductionTradePreviewDto extends PurchasePaymentDto {
  rows?: AiTradeReviewRowDto[];
  groups?: McpTransactionDraftPostingPreviewGroupDto[];
  redemptionValueDerived?: boolean;
  settlementAmount?: number;
  settlementAvailable?: boolean;
  calculatedGrossAmount?: number;
  effectiveGrossAmount?: number;
  brokerGrossAmount?: number;
  grossMismatch?: boolean;
  commissionMismatch?: boolean;
  bookedCostAmount?: number;
  commissionAmount?: number;
  taxAmount?: number;
  previewId: string;
  dependentCapitalReductions: CapitalReductionDependentChangeDto[];
  capitalReductionDependencyDigest: string;
  confirmationDigest: string;
  confirmationSummary?: string;
  expiresAt: string;
}
export interface TradeConfirmationProofDto {
  capitalReductionPreviewId?: string;
  capitalReductionDependencyDigest?: string;
  capitalReductionConfirmationDigest?: string;
}

/** Issued dependent-effects review for a dividend or position-action source mutation. */
export interface CapitalReductionSourceMutationPreviewDto extends CapitalReductionTradePreviewDto {
  positionActionPreview?: {
    accountId:string;
    ticker:string;
    actionType:"SPLIT"|"REVERSE_SPLIT";
    beforeQuantity:number;
    afterQuantity:number;
    fractionalQuantity:number;
    blocked:boolean;
    blockingReason:"cash_in_lieu_required"|null;
  };
}


export interface CapitalReductionHistoryEventDto {
  eventId: string;
  conversionDate: string;
  preConversionShares: number;
  oldShareClose: { price: number; tradingDate: string } | null;
}

export interface CapitalReductionHistoryDto {
  events: CapitalReductionHistoryEventDto[];
}
