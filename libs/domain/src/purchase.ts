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

interface PurchaseCost extends PurchasePrice {
  commissionAmount: number;
  taxAmount: number;
}

export function resolvePurchaseAmounts(input: PurchaseCost & { suggestedCommissionAmount?: number }) {
  const gross = resolvePurchaseGross(input);
  const total = units(gross.effectiveGrossAmount) + units(input.commissionAmount) + units(input.taxAmount);
  const bookedCostAmount = total / 10_000;
  if (units(bookedCostAmount) !== total) throw new RangeError("Purchase cost exceeds supported precision");
  return {
    ...gross,
    bookedCostAmount,
    commissionMismatch: input.suggestedCommissionAmount !== undefined && input.suggestedCommissionAmount !== input.commissionAmount,
  };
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
