import type { AccountCapitalReductionDto, CapitalReductionAnnouncementDto, CapitalReductionPreviewDto, CapitalReductionTradePreviewDto } from "@vakwen/shared-types";
import type { BookedTradeEvent } from "./store.js";
export interface CapitalReductionTradePreviewRecord {
  kind: "TRANSACTION" | "AI_BATCH";
  actorId: string;
  accessDigest: string;
  accountingDigest: string;
  inputDigest: string;
  affectedAccountIds: string[];
  trades: BookedTradeEvent[];
  preview: CapitalReductionTradePreviewDto;
  result?: BookedTradeEvent[];
}
export interface CapitalReductionPreviewRecord {
  actorId: string;
  accessDigest: string;
  accountingDigest: string;
  preview: CapitalReductionPreviewDto;
  reservation?: { actionId: string; bookedAt: string; operationId: string };
  result?: AccountCapitalReductionDto;
}
export interface CapitalReductionAnnouncementPreviewRecord {
  actorId: string;
  accessDigest: string;
  accountingDigest: string;
  preview: import("@vakwen/shared-types").CapitalReductionAnnouncementPreviewDto;
  result?: CapitalReductionAnnouncementDto;
}
export interface CapitalReductionReplayAuditRecord {
  id: string;
  accountId: string;
  ticker: string;
  sourceDigest: string;
  origin: import("@vakwen/shared-types").CapitalReductionReplayOriginDto;
  changes: import("@vakwen/shared-types").CapitalReductionDependentChangeDto[];
  createdAt: string;
}
export interface CapitalReductionDraftPostingPreviewRecord {
  batchId:string; batchVersion:number; rowIds:string[]; rowVersions:Array<{rowId:string;expectedVersion:number}>;
  affectedAccountIds:string[]; actorId:string; accessDigest:string; digest:string; expiresAt:string;
  result?:import("@vakwen/shared-types").McpPostTransactionDraftRowsResultDto;
}
export interface CapitalReductionRecomputePreviewRecord {
  fundingExclusions?: import("@vakwen/shared-types").RecomputeFundingExclusionDto[];
  jobId:string;
  affectedAccountIds:string[];
  dependentCapitalReductions:import("@vakwen/shared-types").CapitalReductionDependentChangeDto[];
  capitalReductionDependencyDigest:string;
}
export interface CapitalReductionSourceMutationPreviewRecord {
  stagedResultDigest?:string;
  kind:"DIVIDEND_POST"|"DIVIDEND_UPDATE"|"POSITION_ACTION";
  actorId:string;
  accessDigest:string;
  accountingDigest:string;
  inputDigest:string;
  affectedAccountIds:string[];
  reservation:{operationId:string;sourceId:string;bookedAt:string;childIds?:string[]};
  input:unknown;
  preview:import("@vakwen/shared-types").CapitalReductionSourceMutationPreviewDto;
  result?:unknown;
}
export interface CapitalReductionFacts {
  recomputePreviews?:CapitalReductionRecomputePreviewRecord[];
  sourceMutationPreviews?:CapitalReductionSourceMutationPreviewRecord[];
  draftPostingPreviews?: CapitalReductionDraftPostingPreviewRecord[];
  snapshotGeneration?: { token: string; sourceDigest: string; status: "running" | "current" | "failed"; updatedAt: string;
    pending?:{holdingScopes:Array<{accountId:string;ticker:string;marketCode:import("@vakwen/domain").MarketCode;fromDate:string|null}>;walletAccountIds:string[];replaceAllHoldings:boolean};
  };
  tradePreviews?: CapitalReductionTradePreviewRecord[];
  replayAudits?: CapitalReductionReplayAuditRecord[];

  announcementPreviews?: CapitalReductionAnnouncementPreviewRecord[];
  announcementGenerations?: import("@vakwen/shared-types").CapitalReductionAnnouncementGenerationDto[];
  announcements: CapitalReductionAnnouncementDto[];
  actions: AccountCapitalReductionDto[];
  previews: CapitalReductionPreviewRecord[];
}
