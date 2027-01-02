import { describe, expect, it } from "vitest";
import { canAmendPurchase, editableFunding, fundingUpdate, mutationProof } from "../../../features/portfolio/fundingAmendmentMapper";

const item = { id: "trade-1", type: "BUY" as const, priceCurrency: "TWD", unitPrice: 1000, quantity: 1, commissionAmount: 1, taxAmount: 0 };
const points = { currency: "TWD", evidence: "USER_INSTRUCTION" as const, amount: 900 };

describe("funding amendment", () => {
  it("paused history: allow corrections on funded rows without exposing payment evidence", () => {
    const paused = { canFund: false, canCorrect: true };
    expect(canAmendPurchase({ ...item, funding: "CASH_ONLY" }, paused)).toBe(false);
    expect(canAmendPurchase({ ...item, funding: "SPLIT" }, paused)).toBe(true);
    expect(canAmendPurchase({ ...item, funding: "POINTS_ONLY" }, paused)).toBe(true);
    expect(canAmendPurchase({ ...item, funding: "SPLIT" }, { ...paused, canCorrect: false })).toBe(false);
  });

  it("derived cash: edit → keep omission distinct from explicit zero", () => {
    expect(editableFunding({ ...points, cashAmount: 101, cashDerived: true })).toEqual(points);
    expect(editableFunding({ ...points, cashAmount: 0 })).toEqual({ ...points, cashAmount: 0 });
    expect(fundingUpdate(item, null, 1).patch).toEqual({ pointsFunding: null });
    expect(fundingUpdate(item, points, 3).patch).toEqual({ pointsFunding: points, commissionAmount: 3 });
  });

  it("incomplete inputs: missing aggregate or zero count → reject before review", () => {
    expect(() => fundingUpdate(item, { ...points, count: 0 }, 1)).toThrow(RangeError);
    expect(() => fundingUpdate(item, { currency: "TWD", evidence: "USER_INSTRUCTION",
      redemptions: [{ id: "abc", kind: "AGGREGATE", programs: [] }] }, 1)).toThrow(RangeError);
  });

  it("approval: return only reviewed confirmation fields", () => {
    const proof = { operation: "update" as const, previewVersion: 2, fingerprint: "f", confirmationSummary: "s", confirmationDigest: "d" };
    const preview = { ...proof, previewId: "preview", reason: "correction" };
    expect(mutationProof(preview)).toEqual(proof);
  });
});
