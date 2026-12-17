"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../../lib/api";
import { resolveErrorMessage } from "../../../lib/utils";
import { previewDividendPosting, submitDividendPosting } from "../services/dividendService";
import type { CapitalReductionSourceMutationPreviewDto, LocaleCode, TradeConfirmationProofDto } from "@vakwen/shared-types";
import { getCapitalReductionCopy } from "../../capital-reduction/i18n";
import type { DividendPostingPayload, DividendPostingResult } from "../types";

interface UseDividendPostingOptions {
  locale?: LocaleCode;
  contextKey?: string | null;
  reviewKey?: string;
  versionConflictMessage: string;
  stockEditNotAllowedMessage: string;
}

export function useDividendPosting({
  locale = "en",
  contextKey = null,
  reviewKey = "",
  versionConflictMessage,
  stockEditNotAllowedMessage,
}: UseDividendPostingOptions) {
  const copy = getCapitalReductionCopy(locale);
  const reviewScopeKey = JSON.stringify([contextKey, reviewKey]);
  const reviewScopeRef = useRef(reviewScopeKey);
  reviewScopeRef.current = reviewScopeKey;
  const [review, setReview] = useState<{ scopeKey: string; payloadKey: string; preview: CapitalReductionSourceMutationPreviewDto } | null>(null);
  const capitalReductionPreview = review?.scopeKey === reviewScopeKey ? review.preview : null;
  useEffect(() => { setReview(null); }, [reviewScopeKey]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const submit = useCallback(async (payload: DividendPostingPayload): Promise<DividendPostingResult | null> => {
    if (isSubmitting) return null;
    const payloadKey = JSON.stringify(payload);
    let issued = review?.scopeKey === reviewScopeKey && review.payloadKey === payloadKey ? review.preview : null;
    setIsSubmitting(true);
    setMessage("");
    setErrorMessage("");

    try {
      if (!issued || Date.parse(issued.expiresAt) <= Date.now()) {
        const refreshing = issued !== null;
        const next = await previewDividendPosting(payload);
        if (reviewScopeRef.current !== reviewScopeKey) return null;
        if (refreshing || next.dependentCapitalReductions.length > 0) {
          setReview({ scopeKey: reviewScopeKey, payloadKey, preview: next });
          setMessage(refreshing ? copy.postingPreviewRefreshed : copy.dependentPreviewReady);
          return null;
        }
        issued = next;
      }
      const proof: TradeConfirmationProofDto = {
        capitalReductionPreviewId: issued.previewId,
        capitalReductionDependencyDigest: issued.capitalReductionDependencyDigest,
        capitalReductionConfirmationDigest: issued.confirmationDigest,
      };
      setReview({ scopeKey: reviewScopeKey, payloadKey, preview: issued });
      const result = await submitDividendPosting(payload, proof);
      setReview(null);
      setMessage("ok");
      return result;
    } catch (error) {
      const rejected = error instanceof ApiError && error.status >= 400 && error.status < 500;
      const stalePreview = rejected &&
        (error.code === "capital_reduction_preview_stale" || error.code === "capital_reduction_preview_expired");
      if (issued && !rejected && reviewScopeRef.current === reviewScopeKey) setReview({ scopeKey: reviewScopeKey, payloadKey, preview: issued });
      else setReview(null);
      if (rejected && issued?.dependentCapitalReductions.length && reviewScopeRef.current === reviewScopeKey) {
        try {
          const refreshed = await previewDividendPosting(payload);
          if (reviewScopeRef.current === reviewScopeKey) {
            setReview({ scopeKey: reviewScopeKey, payloadKey, preview: refreshed });
            setMessage(copy.postingPreviewRefreshed);
            if (stalePreview) return null;
          }
        } catch { /* Keep the original rejected write visible; refreshing never posts. */ }
      }
      if (error instanceof ApiError) {
        if (stalePreview) {
          setErrorMessage(copy.dividendPreviewStale);
          return null;
        }
        if (error.code === "dividend_version_conflict") {
          setErrorMessage(versionConflictMessage);
          return null;
        }
        if (error.code === "stock_dividend_in_place_edit_unsupported") {
          setErrorMessage(stockEditNotAllowedMessage);
          return null;
        }
      }

      const resolved = resolveErrorMessage(error);
      setErrorMessage(resolved);
      return null;
    } finally {
      setIsSubmitting(false);
    }
  }, [copy.dependentPreviewReady, copy.dividendPreviewStale, copy.postingPreviewRefreshed, isSubmitting, review, reviewScopeKey, stockEditNotAllowedMessage, versionConflictMessage]);

  return {
    isSubmitting,
    capitalReductionPreview,
    message,
    errorMessage,
    setMessage,
    setErrorMessage,
    submit,
  };
}
