import { expect, it } from "vitest";
import { attributeContribution, summarizeContributions } from "../src/pointsContributions.js";

const individual = (amount: number, program?: string) => attributeContribution({
  id: "line", kind: "INDIVIDUAL", amount, program, source: "MANUAL", rate: null,
});
const combined = (programs: { program?: string }[]) => attributeContribution({
  id: "total", kind: "AGGREGATE", amount: 900, programs, source: "BROKER", rate: null,
});

it("program allocation: replace a combined redemption → keep total contribution unchanged", () => {
  const base = [individual(6000, "A"), individual(2000, "B"), individual(1000)];
  const report = (extra: ReturnType<typeof individual>[]) => summarizeContributions(
    [...base, ...extra].map(item => ({ ...item, currency: "TWD" })));
  expect(report([combined([{ program: "A" }, { program: "B" }])])).toEqual([{
    currency: "TWD", amount: 9900, unknownAmount: 1000, unallocatedAmount: 900,
    programs: [{ program: "A", amount: 6000 }, { program: "B", amount: 2000 }],
  }]);
  expect(report([individual(600, "A"), individual(300, "B")])).toEqual([{
    currency: "TWD", amount: 9900, unknownAmount: 1000, unallocatedAmount: 0,
    programs: [{ program: "A", amount: 6600 }, { program: "B", amount: 2300 }],
  }]);
  expect(combined([{ }]).category).toBe("UNKNOWN");
});

it("native totals: preserve fractional charges and literal names → never pool currencies", () => {
  const items = [0.1, 0.2].map(amount => ({ ...individual(amount, "Unknown"), currency: "USD" }));
  expect(summarizeContributions([...items, { ...individual(0.0001), currency: "TWD" }])).toMatchObject([
    { currency: "TWD", amount: 0.0001 }, { currency: "USD", amount: 0.3, unknownAmount: 0, programs: [{ program: "Unknown", amount: 0.3 }] },
  ]);
  expect(() => summarizeContributions([{ ...items[0]!, amount: -1 }])).toThrow(RangeError);
});
