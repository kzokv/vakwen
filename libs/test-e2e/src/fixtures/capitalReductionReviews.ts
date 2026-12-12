import { createHash } from "node:crypto";
import { createWebFixture } from "@vakwen/test-framework/config";
import { test as base } from "./appPages.js";
import { CapitalReductionReviewPage } from "../pages/capital-review/CapitalReductionReviewPage.js";
import type { TCapitalReductionReviewAssistant, ReviewLocale, ReviewScene } from "../assistants/capital-review/index.js";
export const emptyTest = base.extend<{ review: TCapitalReductionReviewAssistant; reviewTicker: string; reviewLocale: ReviewLocale }>({
  review: createWebFixture<TCapitalReductionReviewAssistant>(CapitalReductionReviewPage),
  reviewTicker: async ({ testUser }, use, info) => { await use(`SYNTH${createHash("sha256").update(`${testUser.userId}:${info.project.name}`).digest("hex").slice(0,5).toUpperCase()}`); },
  reviewLocale: ["en", { option: true }],
});
export const test = emptyTest.extend<{ scene: ReviewScene; reviewSettled: boolean; reviewCalculated: boolean }>({
  reviewSettled: [false, { option: true }], reviewCalculated: [false, { option: true }],
  scene: async ({ review, reviewTicker, reviewSettled, reviewCalculated, reviewLocale, portfolio }, use) => {
    await portfolio.arrange.setCapitalReductionLocale(reviewLocale);
    await use(await review.arrange.seedPair(reviewTicker, reviewSettled, reviewCalculated));
  },
});
export { capitalReductionScreenshotPath as reviewScreenshot } from "./capitalReductions.js";
