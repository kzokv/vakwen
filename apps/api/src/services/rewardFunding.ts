import { z } from "zod";
import type { RewardFundingAccess, RewardFundingPolicy } from "@vakwen/shared-types";
import type { AuditLogInput, Persistence, PostedTransactionMutationPreviewRecord } from "../persistence/types.js";
import { routeError } from "../lib/routeError.js";

export const rewardFundingSchema = z.strictObject({
  mode: z.enum(["off", "selected", "all"]),
  ownerIds: z.array(z.string().trim().min(1).max(200)),
  paused: z.boolean(),
  version: z.number().int().nonnegative(),
}).refine(p => p.mode === "selected" || !p.ownerIds.length)
  .refine(p => p.mode !== "off" || !p.paused)
  .refine(p => new Set(p.ownerIds).size === p.ownerIds.length);

export type PolicyChange = {
  policy: RewardFundingPolicy;
  actorUserId: string;
  ipAddress?: string | null;
};

export function preparePolicyChange(before: RewardFundingPolicy, input: PolicyChange) {
  if (input.policy.version !== before.version) {
    throw routeError(409, "policy_conflict", "Reward funding changed. Reload before saving.");
  }
  const after = rewardFundingSchema.parse({ ...input.policy, version: before.version + 1 });
  const audit: AuditLogInput = {
    actorUserId: input.actorUserId, ipAddress: input.ipAddress, action: "app_config_updated",
    metadata: { type: "value_change", before: { rewardFunding: before }, after: { rewardFunding: after } },
  };
  return { after, audit };
}

type Reader = Pick<Persistence, "getRewardFundingPolicy">;

export async function rewardFundingAccess(reader: Reader, ownerId: string): Promise<RewardFundingAccess> {
  try {
    const policy = await reader.getRewardFundingPolicy();
    const eligible = policy.mode === "all" || (policy.mode === "selected" && policy.ownerIds.includes(ownerId));
    return { canFund: eligible && !policy.paused, canCorrect: eligible };
  } catch {
    throw routeError(503, "points_unavailable", "Reward funding is temporarily unavailable");
  }
}

export async function checkPointsAccess(reader: Reader, ownerId: string, correcting = false) {
  const access = await rewardFundingAccess(reader, ownerId);
  if (!access.canCorrect) throw routeError(403, "points_disabled", "Reward funding is disabled for this portfolio");
  if (!correcting && !access.canFund) throw routeError(403, "points_paused", "New points purchases are paused");
}

export async function checkFundingAmendments(reader: Reader, preview: PostedTransactionMutationPreviewRecord) {
  if (preview.operation !== "update") return;
  const funded = preview.items.filter(item => item.before?.pointsFunding || item.after?.pointsFunding);
  if (funded.length) await checkPointsAccess(reader, preview.ownerUserId, funded.every(item => !!item.before?.pointsFunding));
}
