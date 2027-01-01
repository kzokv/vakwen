import type { Persistence } from "../persistence/types.js";
import { generateCurrencyWalletSnapshots } from "./currencyWalletSnapshotGeneration.js";

export async function refreshReplayWallets(userId: string, persistence: Persistence) {
  try {
    await generateCurrencyWalletSnapshots(userId, persistence);
    return [];
  } catch {
    return [{ code: "posted_transaction_mutation_rebuild_failed", message: "Wallet snapshot rebuild failed" }];
  }
}
