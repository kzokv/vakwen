import type { Persistence } from "../persistence/types.js";

export function heapTelemetry(persistence: Persistence) {
  const { heapUsed, rss } = process.memoryUsage();
  return { heapUsed, rss, pool: persistence.poolStats?.() };
}
