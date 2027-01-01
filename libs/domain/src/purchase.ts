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
  cashAmount: number;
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
  const points = input.pointsFunding;
  if (points !== undefined && (!points || input.type === "SELL" || !total ||
    !["USER_INSTRUCTION", "BROKER_STATEMENT"].includes(points.evidence) ||
    !points.currency || points.currency !== input.priceCurrency || points.cashAmount !== 0 ||
    (points.amount !== undefined && units(points.amount) !== total) ||
    (points.count !== undefined && (!(points.count > 0) || !Number.isFinite(points.count) || !Number.isFinite(bookedCostAmount / points.count))) ||
    (points.program !== undefined && !points.program.trim()))) {
    throw new RangeError("Confirmed external points must cover the full purchase cost in settlement currency");
  }
  return {
    ...(points && {
      settlementAmount: 0, settlementAvailable: true,
      pointsRedemptionAmount: bookedCostAmount,
      redemptionRate: points.count === undefined ? null : bookedCostAmount / points.count,
      redemptionValueDerived: points.amount === undefined,
    }),
    ...gross,
    bookedCostAmount,
    commissionMismatch: input.suggestedCommissionAmount !== undefined && input.suggestedCommissionAmount !== input.commissionAmount,
  };
}

export function signedPurchaseSettlement(input: PurchaseCost) {
  const purchase = resolvePurchaseAmounts(input);
  return purchase.settlementAmount ?? -purchase.bookedCostAmount;
}

// Legacy lots round at allocation, after combining open costs.
export function purchaseLotAmounts(input: PurchaseCost) {
  const { bookedCostAmount } = resolvePurchaseAmounts(input);
  return {
    totalCostAmount: bookedCostAmount,
    ...(input.brokerGrossAmount !== undefined && units(bookedCostAmount) % 100 !== 0
      ? { preserveSubcentCost: true } : {}),
  };
}
