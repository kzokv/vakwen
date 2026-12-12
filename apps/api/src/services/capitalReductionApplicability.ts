import { compareAccountingTimestamps, normalizeAccountingTimestamp, normalizeExecutableAccountingTimestamp } from "./accountingTimestamp.js";
import type { Lot } from "@vakwen/domain";
import type { AccountCapitalReductionDto, CapitalReductionAnnouncementDto } from "@vakwen/shared-types";

export interface CapitalReductionEligibilityBoundary {
  tradeDate: string;
  tradeTimestamp?: string;
  bookingSequence?: number;
}

export type CapitalReductionLotsBeforeBoundary = (
  boundary: CapitalReductionEligibilityBoundary,
) => readonly Pick<Lot, "openQuantity">[];

export interface CapitalReductionApplicabilityInput {
  accountId: string;
  ticker: string;
  announcement: CapitalReductionAnnouncementDto;
  actions: readonly AccountCapitalReductionDto[];
  asOf: string;
  lotsBeforeBoundary: CapitalReductionLotsBeforeBoundary;
}

export interface CapitalReductionApplicability {
  applicable: boolean;
  reason: "POSTED_ACTION" | "ELIGIBLE_OLD_SHARES" | "NO_ELIGIBLE_OLD_SHARES" | "BEFORE_SUSPENSION" | "OUTSIDE_SCOPE";
  phase: "BEFORE_SUSPENSION" | "SUSPENDED" | "CONVERSION_DUE";
  postedAction?: AccountCapitalReductionDto;
  eligibleOldQuantity: number | null;
  eligibilityBoundary: CapitalReductionEligibilityBoundary | null;
}

/** Event calendar dates belong to the Taiwan exchange, regardless of timestamp offset. */
export function capitalReductionAsOfDate(asOf: string): string {
  return asOf.length === 10 ? asOf : new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(asOf));
}

export function capitalReductionConversionIsEffective(
  announcement: Pick<CapitalReductionAnnouncementDto, "conversionDate" | "conversionTimestamp">,
  asOf: string,
): boolean {
  return announcement.conversionDate <= capitalReductionAsOfDate(asOf)
    && (asOf.length === 10 || !announcement.conversionTimestamp || compareAccountingTimestamps(normalizeExecutableAccountingTimestamp(announcement.conversionTimestamp), asOf) <= 0);
}

/** Public terms are reusable; only historical account shares establish entitlement. */
export function getCapitalReductionApplicability(input: CapitalReductionApplicabilityInput): CapitalReductionApplicability {
  const { announcement, asOf } = input;
  const date = capitalReductionAsOfDate(asOf);
  const effective = capitalReductionConversionIsEffective(announcement, asOf);
  const phase: CapitalReductionApplicability["phase"] = date < announcement.suspensionStartDate ? "BEFORE_SUSPENSION" : effective ? "CONVERSION_DUE" : "SUSPENDED";
  const base = { phase, eligibleOldQuantity: null, eligibilityBoundary: null };
  if (announcement.ticker !== input.ticker || announcement.marketCode !== "TW" || announcement.currency !== "TWD" || announcement.instrumentType !== "STOCK") {
    return { ...base, applicable: false, reason: "OUTSIDE_SCOPE" };
  }
  const postedAction = input.actions.find((action) => action.accountId === input.accountId && action.ticker === input.ticker && action.eventId === announcement.eventId && action.status === "POSTED");
  if (postedAction) return { ...base, applicable: true, reason: "POSTED_ACTION", postedAction };
  if (phase === "BEFORE_SUSPENSION") return { ...base, applicable: false, reason: "BEFORE_SUSPENSION" };

  let boundary: CapitalReductionEligibilityBoundary;
  if (effective) {
    // This is the same exclusive canonical boundary used by financial posting.
    boundary = { tradeDate: announcement.conversionDate, tradeTimestamp: announcement.conversionTimestamp ? normalizeExecutableAccountingTimestamp(announcement.conversionTimestamp) : undefined };
  } else if (asOf.length > 10) {
    boundary = { tradeDate: date, tradeTimestamp: normalizeAccountingTimestamp(asOf) };
  } else {
    const tomorrow = new Date(`${date}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    boundary = { tradeDate: tomorrow.toISOString().slice(0, 10) };
  }
  const eligibleOldQuantity = input.lotsBeforeBoundary(boundary).reduce((sum, lot) => sum + Math.max(0, lot.openQuantity), 0);
  return {
    phase, eligibleOldQuantity, eligibilityBoundary: boundary,
    applicable: eligibleOldQuantity > 0,
    reason: eligibleOldQuantity > 0 ? "ELIGIBLE_OLD_SHARES" : "NO_ELIGIBLE_OLD_SHARES",
  };
}
