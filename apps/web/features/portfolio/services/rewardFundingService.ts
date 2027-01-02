import type { AdminRewardFundingPolicyDto, AdminUserListResponse, RewardFundingAccess, RewardFundingPolicy } from "@vakwen/shared-types";
import { getJson, patchJson } from "../../../lib/api";

const path = "/admin/settings/reward-funding";

export function fetchRewardPolicy() {
  return getJson<AdminRewardFundingPolicyDto>(path);
}

export function saveRewardPolicy(policy: RewardFundingPolicy) {
  return patchJson<RewardFundingPolicy>(path, policy);
}

export function searchRewardOwners(query: string) {
  const params = new URLSearchParams({ status: "active", search: query.trim(), limit: "20" });
  return getJson<AdminUserListResponse>("/admin/users?" + params);
}

export function fetchRewardAccess() {
  return getJson<RewardFundingAccess>("/portfolio/reward-funding");
}
