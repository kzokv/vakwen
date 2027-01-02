import { roundToDecimal } from "./money.js";

interface PurchasePrice {
  quantity: number;
  unitPrice: number;
  brokerGrossAmount?: number;
}

// Work in ten-thousandths, the storage precision for booked charges.
function units(amount: number): number {
  const scaled = Number(amount.toFixed(4).replace(".", ""));
  if (amount < 0 || !Number.isSafeInteger(scaled) || scaled / 10_000 !== amount) {
    throw new RangeError("Invalid purchase amount or unsupported precision");
  }
  return scaled;
}

/** Validate new orders at the storage scale. Historical replay accepts archived price precision. */
export function isBookableUnitPrice(price: number) {
  return Number.isFinite(price) && price > 0 && Number(price.toFixed(2)) === price;
}

export function resolvePurchaseGross(input: PurchasePrice) {
  if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0
    || !Number.isFinite(input.unitPrice) || input.unitPrice <= 0) {
    throw new RangeError("Invalid purchase quantity or unit price");
  }
  if (input.brokerGrossAmount !== undefined) {
    if (units(input.brokerGrossAmount) === 0) throw new RangeError("Broker gross must be positive");
  }
  const calculatedGrossAmount = roundToDecimal(input.quantity * input.unitPrice, 2);
  units(calculatedGrossAmount);
  const effectiveGrossAmount = input.brokerGrossAmount ?? calculatedGrossAmount;
  return { calculatedGrossAmount, effectiveGrossAmount, grossMismatch: effectiveGrossAmount !== calculatedGrossAmount };
}

export interface IndividualRedemption {
  id: string;
  kind: "INDIVIDUAL";
  program?: string;
  count?: number;
  amount?: number;
  source?: "MANUAL" | "BROKER";
}

export interface AggregateRedemption {
  id: string;
  kind: "AGGREGATE";
  programs: { program?: string; count?: number }[];
  amount?: number;
  source?: "MANUAL" | "BROKER";
}

export type Redemption = IndividualRedemption | AggregateRedemption;
export type ResolvedRedemption = (Omit<IndividualRedemption, "source"> | Omit<AggregateRedemption, "source">) & {
  amount: number;
  source: FundingSource;
  rate: number | null;
};

export interface PointsFunding {
  redemptions?: Redemption[];
  evidence: "USER_INSTRUCTION" | "BROKER_STATEMENT";
  currency: string;
  cashAmount?: number;
  cashSource?: "MANUAL" | "BROKER";
  redemptionSource?: "MANUAL" | "BROKER";
  /** Retain provenance when materializing a derived settlement for storage. */
  cashDerived?: boolean;
  amount?: number;
  count?: number;
  program?: string;
}

interface PurchaseCost extends PurchasePrice {
  pointsFunding?: PointsFunding;
  priceCurrency?: string;
  type?: string;
  commissionAmount: number;
  taxAmount: number;
}

export function resolvePurchaseAmounts(input: PurchaseCost & { suggestedCommissionAmount?: number }) {
  const gross = resolvePurchaseGross(input);
  const total = units(gross.effectiveGrossAmount) + units(input.commissionAmount) + units(input.taxAmount);
  const bookedCostAmount = total / 10_000;
  if (units(bookedCostAmount) !== total) throw new RangeError("Purchase cost exceeds supported precision");
  return {
    ...gross, bookedCostAmount,
    ...resolveFunding(input, total),
    commissionMismatch: input.suggestedCommissionAmount !== undefined && input.suggestedCommissionAmount !== input.commissionAmount,
  };
}

export type PurchaseFunding = "CASH_ONLY" | "POINTS_ONLY" | "SPLIT";
export type FundingSource = "MANUAL" | "BROKER" | "DERIVED";

function resolveFunding(input: PurchaseCost, total: number) {
  const points = input.pointsFunding;
  if (points === undefined) {
    return {
      funding: "CASH_ONLY" as const, settlementAvailable: true, settlementAmount: total / 10_000,
      cashImpactAmount: total ? -total / 10_000 : 0, pointsRedemptionAmount: 0,
      cashSource: "DERIVED" as const, redemptions: undefined, redemptionSource: undefined, redemptionRate: null, redemptionValueDerived: false,
    };
  }
  if (!points || input.type === "SELL" || !total ||
    !["USER_INSTRUCTION", "BROKER_STATEMENT"].includes(points.evidence) ||
    !points.currency || points.currency !== input.priceCurrency ||
    (points.cashSource !== undefined && (points.cashAmount === undefined || points.cashDerived))) {
    throw new RangeError("Confirm points use and enter cash or a redemption in settlement currency");
  }
  const source = points.evidence === "BROKER_STATEMENT" ? "BROKER" : "MANUAL";
  const redemptions = resolveRedemptions(points, total, source);
  const redeemed = redemptions.reduce((sum, line) => sum + units(line.amount), 0);
  const cash = points.cashAmount === undefined ? total - redeemed : units(points.cashAmount);
  if (cash < 0 || total - cash !== redeemed) {
    throw new RangeError("Cash and positive points redemption must equal the purchase cost");
  }
  const settlementAmount = cash / 10_000;
  const pointsRedemptionAmount = redeemed / 10_000;
  if (units(settlementAmount) !== cash || units(pointsRedemptionAmount) !== redeemed) {
    throw new RangeError("Funding exceeds supported precision");
  }
  const single = redemptions.length === 1 ? redemptions[0] : undefined;
  const funding: PurchaseFunding = cash === 0 ? "POINTS_ONLY" : "SPLIT";
  const cashSource: FundingSource = points.cashAmount === undefined || points.cashDerived ? "DERIVED" : points.cashSource ?? source;
  return {
    funding, settlementAmount, settlementAvailable: true, cashImpactAmount: cash ? -settlementAmount : 0,
    pointsRedemptionAmount, redemptions, cashSource, redemptionRate: single?.rate ?? null,
    redemptionSource: single?.source, redemptionValueDerived: redemptions.some(line => line.source === "DERIVED"),
  };
}

export class FundingMismatchError extends RangeError {
  constructor(readonly difference: number) {
    super("Cash and positive points redemption must equal the purchase cost");
  }
}

export function normalizePointsFunding(points: PointsFunding) {
  const { amount, count, program, redemptionSource: source, redemptions, ...base } = points;
  if (redemptions && [amount, count, program, source].some(value => value !== undefined)) {
    throw new RangeError("Supply detailed redemptions or a single legacy redemption");
  }
  const lines: Redemption[] = redemptions ?? [{ id: "legacy", kind: "INDIVIDUAL", amount, count, program, source }];
  return { ...base, redemptions: lines };
}

function resolveRedemptions(points: PointsFunding, total: number, fallback: "BROKER" | "MANUAL"): ResolvedRedemption[] {
  const { redemptions: lines } = normalizePointsFunding(points);
  const ids = new Set<string>();
  let remaining = total - (points.cashAmount === undefined ? 0 : units(points.cashAmount));
  let unknown = points.cashAmount === undefined || points.cashDerived ? 1 : 0;
  for (const line of lines) {
    if (!line.id.trim() || ids.has(line.id) || !["INDIVIDUAL", "AGGREGATE"].includes(line.kind) ||
      (line.kind === "INDIVIDUAL" && (line.program !== undefined && !line.program.trim() || "programs" in line)) ||
      (line.source !== undefined && (line.amount === undefined || !["BROKER", "MANUAL"].includes(line.source)))) {
      throw new RangeError("Invalid redemption details");
    }
    if (line.kind === "AGGREGATE") {
      const names = line.programs.flatMap(item => item.program === undefined ? [] : [item.program.trim()]);
      if (lines.length !== 1 || line.amount === undefined || "count" in line || "program" in line ||
        names.includes("") || new Set(names).size !== names.length ||
        line.programs.some(item => item.count !== undefined && (item.count <= 0 || !Number.isFinite(item.count)))) {
        throw new RangeError("Confirm one aggregate with distinct program evidence");
      }
    }
    ids.add(line.id);
    if (line.amount === undefined) unknown++;
    else remaining -= units(line.amount);
    if (!Number.isSafeInteger(remaining)) throw new RangeError("Redemptions exceed supported precision");
  }
  if (!lines.length || unknown > 1) throw new RangeError("Provide all but one funding amount");
  if (!unknown && remaining !== 0) throw new FundingMismatchError(remaining / 10_000);
  if (remaining < 0) throw new RangeError("Redemptions exceed available cost");
  return lines.map(line => {
    const value = line.amount ?? remaining / 10_000;
    if (units(value) === 0) throw new RangeError("Redemption must be positive");
    const quantity = line.kind === "INDIVIDUAL" ? line.count : undefined;
    const rate = quantity === undefined ? null : value / quantity;
    if (quantity !== undefined && (!(quantity > 0) || !Number.isFinite(quantity) || !Number.isFinite(rate))) {
      throw new RangeError("Points count must be positive and finite");
    }
    return { ...line, amount: value, source: line.amount === undefined ? "DERIVED" : line.source ?? fallback, rate };
  });
}

/** Resolve omitted components against the recorded cost before pricing a fee proposal. */
export function compareConfirmedFunding(input: PurchaseCost, proposed: Pick<PurchaseCost, "commissionAmount" | "taxAmount">) {
  if (!input.pointsFunding) return null;
  const recorded = resolvePurchaseAmounts(input);
  const confirmedUnits = units(recorded.settlementAmount) + units(recorded.pointsRedemptionAmount);
  const proposedUnits = units(recorded.effectiveGrossAmount) + units(proposed.commissionAmount) + units(proposed.taxAmount);
  if (units(proposedUnits / 10_000) !== proposedUnits) throw new RangeError("Unsupported proposed cost");
  return {
    confirmedAmount: confirmedUnits / 10_000,
    proposedCostAmount: proposedUnits / 10_000,
    differenceAmount: (proposedUnits - confirmedUnits) / 10_000,
  };
}

export function signedPurchaseSettlement(input: PurchaseCost) {
  return resolvePurchaseAmounts(input).cashImpactAmount;
}

// Legacy lots round at allocation, after combining open costs.
export function purchaseLotAmounts(input: PurchaseCost) {
  const { bookedCostAmount } = resolvePurchaseAmounts(input);
  return {
    totalCostAmount: bookedCostAmount,
    ...((input.brokerGrossAmount !== undefined || input.pointsFunding) && units(bookedCostAmount) % 100 !== 0
      ? { preserveSubcentCost: true } : {}),
  };
}
