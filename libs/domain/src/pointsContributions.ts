import type { ResolvedRedemption } from "./purchase.js";

export type ContributionAllocation = { amount: number } & (
  | { category: "NAMED"; program: string }
  | { category: "UNKNOWN" | "UNALLOCATED"; program: null }
);

export function attributeContribution(line: ResolvedRedemption): ContributionAllocation {
  if (line.kind === "AGGREGATE") {
    const identified = line.programs.some(detail => detail.program?.trim());
    return { category: identified ? "UNALLOCATED" : "UNKNOWN", program: null, amount: line.amount };
  }
  const program = line.program?.trim();
  return program ? { category: "NAMED", program, amount: line.amount }
    : { category: "UNKNOWN", program: null, amount: line.amount };
}

function addAmount(total: number, value: number) {
  const units = Math.round(value * 10_000);
  const sum = Math.round(total * 10_000) + units;
  if (units <= 0 || units / 10_000 !== value || !Number.isSafeInteger(sum) || Math.round(sum / 10_000 * 10_000) !== sum) {
    throw new RangeError("Invalid points contribution or unsupported precision");
  }
  return sum / 10_000;
}

export function summarizeContributions(items: readonly (ContributionAllocation & { currency: string })[]) {
  const groups = new Map<string, {
    amount: number; unknownAmount: number; unallocatedAmount: number; programs: Map<string, number>;
  }>();
  for (const item of items) {
    const group = groups.get(item.currency) ?? {
      amount: 0, unknownAmount: 0, unallocatedAmount: 0, programs: new Map<string, number>(),
    };
    group.amount = addAmount(group.amount, item.amount);
    if (item.category === "NAMED") {
      group.programs.set(item.program, addAmount(group.programs.get(item.program) ?? 0, item.amount));
    } else if (item.category === "UNKNOWN") {
      group.unknownAmount = addAmount(group.unknownAmount, item.amount);
    } else {
      group.unallocatedAmount = addAmount(group.unallocatedAmount, item.amount);
    }
    groups.set(item.currency, group);
  }
  return [...groups.keys()].sort().map(currency => {
    const { programs, ...totals } = groups.get(currency)!;
    return { currency, ...totals, programs: [...programs.keys()].sort().map(program => ({ program, amount: programs.get(program)! })) };
  });
}
