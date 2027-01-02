import { expect, it } from "vitest";
import { isBookableUnitPrice, compareConfirmedFunding, resolvePurchaseAmounts, purchaseLotAmounts } from "./index.js";

const cash = { quantity: 37, unitPrice: 27.05, commissionAmount: 1, taxAmount: 0 };

it("cash purchase: broker gross and fees differ → retain both discrepancies and book source amounts", () => {
  expect(resolvePurchaseAmounts({ ...cash, brokerGrossAmount: 1000, suggestedCommissionAmount: 20 })).toEqual({
    calculatedGrossAmount: 1000.85, effectiveGrossAmount: 1000, bookedCostAmount: 1001,
    grossMismatch: true, commissionMismatch: true,
    funding: "CASH_ONLY", settlementAvailable: true, settlementAmount: 1001, cashImpactAmount: -1001,
    pointsRedemptionAmount: 0, cashSource: "DERIVED", redemptionRate: null, redemptionValueDerived: false,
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

it("new trade: preserve two-decimal price precision → reject sub-cent prices", () => {
  expect(isBookableUnitPrice(10.004)).toBe(false);
  expect(isBookableUnitPrice(27.05)).toBe(true);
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
  for (const change of [{ evidence: undefined }, { cashAmount: 1002 }, { currency: "USD" },
    { amount: 1001.8499 }, { amount: 1001.85001 }, { count: 0 }, { count: Infinity }, { program: " " }]) {
    expect(() => resolvePurchaseAmounts({ ...cash, priceCurrency: "TWD",
      pointsFunding: { ...points, ...change } as typeof points })).toThrow(RangeError);
  }
  expect(() => resolvePurchaseAmounts({ ...cash, type: "SELL", priceCurrency: "TWD", pointsFunding: points })).toThrow(RangeError);
});

it("split purchase: omitted cash → derive the commission as the signed debit", () => {
  const buy = { ...cash, priceCurrency: "TWD", brokerGrossAmount: 1000 };
  const pointsFunding = { currency: "TWD", evidence: "BROKER_STATEMENT" as const, amount: 1000, count: 3000 };
  expect(resolvePurchaseAmounts({ ...buy, pointsFunding })).toMatchObject({
    funding: "SPLIT", settlementAmount: 1, cashImpactAmount: -1, bookedCostAmount: 1001,
    pointsRedemptionAmount: 1000, cashSource: "DERIVED", redemptionSource: "BROKER", redemptionRate: 1 / 3,
  });
  for (const change of [{ cashAmount: 0 }, { amount: 1002 }, { amount: undefined }, { amount: 0 }]) {
    expect(() => resolvePurchaseAmounts({ ...buy, pointsFunding: { ...pointsFunding, ...change } })).toThrow(RangeError);
  }
});

it("split purchase: four-place commission → keep the exact lot cost and reject a short debit", () => {
  const buy = { quantity: 1, unitPrice: 10, commissionAmount: 0.0125, taxAmount: 0, priceCurrency: "TWD" };
  const pointsFunding = { currency: "TWD", evidence: "USER_INSTRUCTION" as const, cashAmount: 0.0125 };
  expect(resolvePurchaseAmounts({ ...buy, pointsFunding })).toMatchObject({
    pointsRedemptionAmount: 10, cashImpactAmount: -0.0125, cashSource: "MANUAL", redemptionSource: "DERIVED",
  });
  expect(purchaseLotAmounts({ ...buy, pointsFunding })).toEqual({ totalCostAmount: 10.0125, preserveSubcentCost: true });
  for (const cashAmount of [0.0124, 0.01251, -1, 11]) {
    expect(() => resolvePurchaseAmounts({ ...buy, pointsFunding: { ...pointsFunding, cashAmount, amount: 10 } })).toThrow(RangeError);
  }
});

it("split purchase: record mixed sources → keep each supplied amount's origin", () => {
  const buy = { ...cash, priceCurrency: "TWD", brokerGrossAmount: 1000 };
  const pointsFunding = { currency: "TWD", evidence: "USER_INSTRUCTION" as const,
    cashAmount: 1, amount: 1000, redemptionSource: "BROKER" as const };
  expect(resolvePurchaseAmounts({ ...buy, pointsFunding })).toMatchObject({
    cashSource: "MANUAL", redemptionSource: "BROKER", cashImpactAmount: -1,
  });
  expect(() => resolvePurchaseAmounts({ ...buy, pointsFunding: { ...pointsFunding, amount: undefined } })).toThrow(RangeError);
});

const multiBuy = { ...cash, priceCurrency: "TWD", brokerGrossAmount: 1000, commissionAmount: 0 };
const confirmed = { currency: "TWD", cashAmount: 100, evidence: "USER_INSTRUCTION" as const };
const first = { id: "a", kind: "INDIVIDUAL" as const, program: "A", count: 3000, amount: 600, source: "BROKER" as const };
const second = { id: "b", kind: "INDIVIDUAL" as const, program: "B", count: 100 };

it("several programs: supply one missing amount → derive once and refresh after edits", () => {
  const pointsFunding = { ...confirmed, redemptions: [first, second] };
  expect(resolvePurchaseAmounts({ ...multiBuy, pointsFunding })).toMatchObject({
    pointsRedemptionAmount: 900, settlementAmount: 100, redemptionRate: null,
    redemptions: [{ ...first, rate: 0.2 }, { ...second, source: "DERIVED", amount: 300, rate: 3 }],
  });
  expect(resolvePurchaseAmounts({ ...multiBuy, commissionAmount: 0.0125, pointsFunding }))
    .toMatchObject({ redemptions: [{ amount: 600 }, { amount: 300.0125 }] });
  for (const change of [{ cashAmount: undefined }, { amount: 900 }, { redemptions: [first, first] },
    { redemptions: [first, { ...second, amount: 301 }] }, { redemptions: [] }]) {
    expect(() => resolvePurchaseAmounts({ ...multiBuy, pointsFunding: { ...pointsFunding, ...change } })).toThrow(RangeError);
  }
});

it("aggregate: keep program evidence → one contribution without allocations or rates", () => {
  const combined = { id: "total", kind: "AGGREGATE" as const, amount: 900, programs: [{ program: "A", count: 500 }, { program: "B" }] };
  const pointsFunding = { ...confirmed, redemptions: [combined] };
  expect(resolvePurchaseAmounts({ ...multiBuy, pointsFunding })).toMatchObject({
    pointsRedemptionAmount: 900, redemptionRate: null, redemptions: [{ ...combined, rate: null, source: "MANUAL" }],
  });
  for (const programs of [[], [{ program: "A" }], [{ count: 0.0001 }, { program: "B" }]]) {
    expect(resolvePurchaseAmounts({ ...multiBuy, pointsFunding: { ...confirmed, redemptions: [{ ...combined, programs }] } }))
      .toMatchObject({ redemptions: [{ programs, amount: 900, rate: null }] });
  }
  for (const programs of [[{ program: " " }], [{ count: 0 }], [{ count: Infinity }]]) {
    expect(() => resolvePurchaseAmounts({ ...multiBuy, pointsFunding: { ...confirmed, redemptions: [{ ...combined, programs }] } }))
      .toThrow(RangeError);
  }
  for (const redemptions of [[combined, first], [{ ...combined, amount: undefined }], [{ ...combined, count: 30 }],
    [{ ...combined, programs: [{ program: "A" }, { program: "A" }] }]]) {
    expect(() => resolvePurchaseAmounts({ ...multiBuy, pointsFunding: { ...confirmed, redemptions } })).toThrow(RangeError);
  }
});

it("fee change: proposed subcent decrease → keep previously derived values and report excess", () => {
  const trade = { ...multiBuy, commissionAmount: 0.0125, pointsFunding: { ...confirmed, redemptions: [first, second] } };
  expect(compareConfirmedFunding(trade, { commissionAmount: 0.0124, taxAmount: 0 })).toEqual({
    confirmedAmount: 1000.0125, proposedCostAmount: 1000.0124, differenceAmount: -0.0001,
  });
  expect(() => compareConfirmedFunding(trade, { commissionAmount: 0.00001, taxAmount: 0 })).toThrow(RangeError);
  expect(compareConfirmedFunding(multiBuy, { commissionAmount: 1, taxAmount: 0 })).toBeNull();
});
