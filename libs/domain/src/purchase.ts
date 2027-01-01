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

export interface PointsFunding {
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
      cashSource: "DERIVED" as const, redemptionSource: undefined, redemptionRate: null, redemptionValueDerived: false,
    };
  }
  if (!points || input.type === "SELL" || !total ||
    !["USER_INSTRUCTION", "BROKER_STATEMENT"].includes(points.evidence) ||
    !points.currency || points.currency !== input.priceCurrency ||
    (points.amount === undefined && (points.cashAmount === undefined || points.cashDerived)) ||
    (points.cashSource !== undefined && (points.cashAmount === undefined || points.cashDerived)) ||
    (points.redemptionSource !== undefined && points.amount === undefined) ||
    (points.program !== undefined && !points.program.trim())) {
    throw new RangeError("Confirm points use and enter cash or a redemption in settlement currency");
  }
  const cash = points.cashAmount === undefined ? total - units(points.amount!) : units(points.cashAmount);
  const redeemed = points.amount === undefined ? total - cash : units(points.amount);
  if (cash < 0 || redeemed <= 0 || total - cash !== redeemed) {
    throw new RangeError("Cash and positive points redemption must equal the purchase cost");
  }
  const settlementAmount = cash / 10_000;
  const pointsRedemptionAmount = redeemed / 10_000;
  if (units(settlementAmount) !== cash || units(pointsRedemptionAmount) !== redeemed) {
    throw new RangeError("Funding exceeds supported precision");
  }
  const redemptionRate = points.count === undefined ? null : pointsRedemptionAmount / points.count;
  if (points.count !== undefined && (!(points.count > 0) || !Number.isFinite(points.count) || !Number.isFinite(redemptionRate))) {
    throw new RangeError("Points count must be positive and finite");
  }
  const source: FundingSource = points.evidence === "BROKER_STATEMENT" ? "BROKER" : "MANUAL";
  const funding: PurchaseFunding = cash === 0 ? "POINTS_ONLY" : "SPLIT";
  const cashSource: FundingSource = points.cashAmount === undefined || points.cashDerived ? "DERIVED" : points.cashSource ?? source;
  const redemptionSource: FundingSource = points.amount === undefined ? "DERIVED" : points.redemptionSource ?? source;
  return {
    funding, settlementAmount, settlementAvailable: true, cashImpactAmount: cash ? -settlementAmount : 0,
    pointsRedemptionAmount, redemptionRate, cashSource, redemptionSource,
    redemptionValueDerived: points.amount === undefined,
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
