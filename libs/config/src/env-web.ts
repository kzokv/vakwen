import { webEnvSchema } from "./env-schema.js";
import type { WebEnvConfig } from "./env-schema.js";

export { webEnvSchema } from "./env-schema.js";
export type { WebEnvConfig } from "./env-schema.js";

/**
 * Parsed web environment config. Safe to import in Edge Runtime (proxy.ts)
 * and Server Components — does not pull in any Node.js modules.
 */
export const WebEnv: WebEnvConfig = Object.freeze(webEnvSchema.parse({
  ...process.env,
  // Keep the Next.js build-time public flag aligned with the purchase form.
  NEXT_PUBLIC_POINTS_PURCHASES: process.env.NEXT_PUBLIC_POINTS_PURCHASES,
}));
