import type { Persistence } from "../persistence/types.js";
import { generateHoldingSnapshots } from "./snapshotGeneration.js";
export { buildCurrencyWalletSnapshots, type SnapshotBuildContext } from "./currencyWalletSnapshotBuilder.js";
export interface CurrencyWalletSnapshotGenerationOptions { generationRunId?: string }
export interface CurrencyWalletSnapshotGenerationResult { totalRows:number;generationRunId:string }
/** Stage wallet work (and any dependent capital holdings) before one guarded publication. */
export async function generateCurrencyWalletSnapshots(userId:string,persistence:Persistence,options:CurrencyWalletSnapshotGenerationOptions = {}):Promise<CurrencyWalletSnapshotGenerationResult> {
  const result=await generateHoldingSnapshots(userId,persistence,{...options,mode:"wallets"});
  return {totalRows:result.walletRows ?? 0,generationRunId:result.generationRunId};
}
