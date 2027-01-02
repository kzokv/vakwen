import type { Persistence } from "../../src/persistence/types.js";

export async function setRewardFunding(db: Persistence, ownerIds = ["user-1"], paused = false) {
  const { version } = await db.getRewardFundingPolicy();
  return db.saveRewardFundingPolicy({
    actorUserId: "user-1", policy: { mode: "selected", ownerIds, paused, version },
  });
}
