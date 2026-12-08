import { createAssistantFactory } from "@vakwen/test-framework/config";
import { CapitalReductionReviewArrange } from "./CapitalReductionReviewArrange.js";
import { CapitalReductionReviewActions } from "./CapitalReductionReviewActions.js";
import { CapitalReductionReviewAssert } from "./CapitalReductionReviewAssert.js";
export const capitalReductionReviewFactory = createAssistantFactory({ Arrange: CapitalReductionReviewArrange, Actions: CapitalReductionReviewActions, Assert: CapitalReductionReviewAssert });
export type TCapitalReductionReviewAssistant = ReturnType<typeof capitalReductionReviewFactory>;
export * from "./types.js";
