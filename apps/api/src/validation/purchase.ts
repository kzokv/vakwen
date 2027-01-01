import { Env } from "@vakwen/config";
import { z } from "zod";
import { routeError } from "../lib/routeError.js";
import { bookedChargeFieldSchema } from "./bookedCharge.js";

export const currencyCodeSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/);
const redemptionFields = {
  id: z.string().trim().min(1).max(100),
  source: z.enum(["BROKER", "MANUAL"]).optional(),
};
const programName = z.string().trim().min(1).max(200);
const pointsCount = z.number().positive().optional().describe("Positive number of points redeemed. Used for display only.");
const redemptionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...redemptionFields, kind: z.literal("INDIVIDUAL"), program: programName.optional(),
    count: pointsCount, amount: z.number().positive().optional(),
  }),
  z.strictObject({
    ...redemptionFields, kind: z.literal("AGGREGATE"), amount: z.number().positive(),
    programs: z.array(z.strictObject({ program: programName.optional(), count: pointsCount })),
  }),
]);
export const purchaseAmountsSchema = {
  pointsFunding: z.strictObject({
    evidence: z.enum(["USER_INSTRUCTION", "BROKER_STATEMENT"]),
    cashAmount: z.number().nonnegative().optional().describe("Actual wallet debit in settlement currency. Zero for a fully funded purchase."),
    cashSource: z.enum(["BROKER", "MANUAL"]).optional(),
    redemptionSource: z.enum(["BROKER", "MANUAL"]).optional(),
    currency: currencyCodeSchema,
    amount: z.number().positive().optional(),
    count: pointsCount,
    program: programName.optional(),
    redemptions: z.array(redemptionSchema).min(1).optional().describe("Ordered redemption lines with stable IDs. Use AGGREGATE for a shared value without per-program amounts."),
  }).optional(),
  brokerGrossAmount: bookedChargeFieldSchema("Broker gross").optional(),
  commissionAmount: bookedChargeFieldSchema("Commission").optional(),
  taxAmount: bookedChargeFieldSchema("Tax").optional(),
};

export const draftPurchaseFields = {
  brokerGrossAmount: purchaseAmountsSchema.brokerGrossAmount.nullable().describe("Confirmed purchase gross before fees. Null restores quantity times unit price."),
  pointsFunding: purchaseAmountsSchema.pointsFunding.unwrap().partial().refine(
    input => !input.redemptions || [input.amount, input.count, input.program, input.redemptionSource].every(value => value === undefined),
    "Provide individual or aggregate redemptions separately from legacy single redemption fields",
  ).nullish().describe("BUY only. Supply settlement currency and explicit BROKER_STATEMENT or USER_INSTRUCTION evidence. Omit one amount to derive it. Zero cash means points only. Null clears the payment."),
};

export const fundingAmendmentSchema = purchaseAmountsSchema.pointsFunding.nullable()
  .describe("Replace the complete BUY payment with confirmed evidence. Null restores cash-only settlement. Requires preview and confirmation.");

export function checkPointsAccess(input: { accountId: string; pointsFunding?: unknown }, before?: { pointsFunding?: unknown } | null) {
  const correcting = Boolean(before?.pointsFunding);
  if (!input.pointsFunding && !correcting) return;
  const policy = Env.pointsPurchasePolicy(input.accountId);
  if (!policy.enabled) throw routeError(403, "points_disabled", "Points purchases are disabled for this account");
  // Only the audited mutation service can supply an existing posted payment.
  if (policy.paused && !correcting) throw routeError(403, "points_paused", "New points purchases are paused");
}

export const contributionFilterFields = {
  fromDate: z.iso.date().optional(),
  toDate: z.iso.date().optional(),
  ticker: z.string().trim().min(1).max(32).optional(),
  program: z.string().trim().min(1).max(200).optional(),
};
