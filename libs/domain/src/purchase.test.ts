import { expect, it } from "vitest";
import { resolvePurchaseAmounts, purchaseLotAmounts } from "./index.js";

const cash = { quantity: 37, unitPrice: 27.05, commissionAmount: 1, taxAmount: 0 };

it("cash purchase: broker gross and fees differ → retain both discrepancies and book source amounts", () => {
  expect(resolvePurchaseAmounts({ ...cash, brokerGrossAmount: 1000, suggestedCommissionAmount: 20 })).toEqual({
    calculatedGrossAmount: 1000.85, effectiveGrossAmount: 1000, bookedCostAmount: 1001,
    grossMismatch: true, commissionMismatch: true,
  });
});

it("ordinary cash purchase: gross omitted → keep calculated gross and exact four-place charges", () => {
  expect(resolvePurchaseAmounts(cash).bookedCostAmount).toBe(1001.85);
  expect(resolvePurchaseAmounts({ ...cash, brokerGrossAmount: 0.1, commissionAmount: 0.2, taxAmount: 0.0001 }).bookedCostAmount).toBe(0.3001);
});

it("cash purchase: unsupported precision, overflow or invalid amounts → reject before booking", () => {
  for (const brokerGrossAmount of [0, -1, NaN, Infinity, 0.00001, Number.MAX_SAFE_INTEGER]) {
    expect(() => resolvePurchaseAmounts({ ...cash, brokerGrossAmount })).toThrow(RangeError);
  }
  expect(() => resolvePurchaseAmounts({ ...cash, commissionAmount: 0.00001 })).toThrow(RangeError);
  expect(() => resolvePurchaseAmounts({ ...cash, taxAmount: -1 })).toThrow(RangeError);
});

it("legacy purchase: fractional fees → retain exact debit and existing cent-based lot allocation", () => {
  const trade = { quantity: 10, unitPrice: 100, commissionAmount: 7.1234, taxAmount: 3.4321 };
  expect(resolvePurchaseAmounts(trade).bookedCostAmount).toBe(1010.5555);
  expect(purchaseLotAmounts(trade)).toEqual({ totalCostAmount: 1010.5555 });
  expect(purchaseLotAmounts({ ...trade, brokerGrossAmount: 1000 })).toEqual({ totalCostAmount: 1010.5555, preserveSubcentCost: true });
});

it("purchase: invalid source quantity or price → reject even with broker gross", () => {
  for (const detail of [{ quantity: -1 }, { quantity: 0 }, { unitPrice: Infinity }, { unitPrice: 0 }]) {
    expect(() => resolvePurchaseAmounts({ ...cash, brokerGrossAmount: 1000, ...detail })).toThrow(RangeError);
  }
});

it("confirmed external points: explicit zero → derive full cost independently of count", () => {
  const pointsFunding = { evidence: "USER_INSTRUCTION" as const, cashAmount: 0, currency: "TWD" };
  const buy = { ...cash, brokerGrossAmount: 1000, priceCurrency: "TWD", pointsFunding };
  expect(resolvePurchaseAmounts(buy)).toMatchObject({
    bookedCostAmount: 1001, settlementAmount: 0, settlementAvailable: true, pointsRedemptionAmount: 1001,
    redemptionRate: null, redemptionValueDerived: true,
  });
  expect(resolvePurchaseAmounts({ ...buy, commissionAmount: 0,
    pointsFunding: { ...pointsFunding, amount: 1000, count: 3000 } }))
    .toMatchObject({ pointsRedemptionAmount: 1000, redemptionRate: 1 / 3, redemptionValueDerived: false });
});

it("points-only: contradictory or unsupported funding → reject before booking", () => {
  const points = { currency: "TWD", cashAmount: 0, evidence: "BROKER_STATEMENT" as const };
  for (const change of [{ evidence: undefined }, { cashAmount: 1 }, { currency: "USD" },
    { amount: 1001.8499 }, { amount: 1001.85001 }, { count: 0 }, { count: Infinity }, { program: " " }]) {
    expect(() => resolvePurchaseAmounts({ ...cash, priceCurrency: "TWD",
      pointsFunding: { ...points, ...change } as typeof points })).toThrow(RangeError);
  }
  expect(() => resolvePurchaseAmounts({ ...cash, type: "SELL", priceCurrency: "TWD", pointsFunding: points })).toThrow(RangeError);
});
