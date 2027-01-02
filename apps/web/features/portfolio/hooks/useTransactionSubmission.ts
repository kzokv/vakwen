"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { CapitalReductionTradePreviewDto, LocaleCode, SellAvailabilityDto, TradeConfirmationProofDto } from "@vakwen/shared-types";
import { fundingMessage } from "../tradeCopy";
import { resolveErrorMessage } from "../../../lib/utils";
import type { TransactionInput } from "../../../components/portfolio/types";
import {
  estimateTransaction,
  fetchSellAvailability,
  fetchMarketDataPrice,
  submitTransaction,
  previewTransaction,
  type MarketDataPriceResponse,
  type TransactionEstimateResponse,
} from "../services/portfolioService";

import { getCapitalReductionCopy } from "../../capital-reduction/i18n";

interface UseTransactionSubmissionOptions {
  locale?: LocaleCode;
  contextKey?: string | null;
  initialValue: TransactionInput;
  noAccountsMessage: string;
  tickerRequiredMessage: string;
  successMessage: string;
  refresh: () => Promise<void>;
}

export interface TransactionPriceHint {
  date: string;
  message: MarketDataPriceResponse["match"];
  reason?: MarketDataPriceResponse["reason"];
}

interface CachedPriceLookup {
  expiresAt: number;
  response: MarketDataPriceResponse;
}

interface TransactionSellAvailabilityState {
  requestKey: string | null;
  response: SellAvailabilityDto | null;
  isLoading: boolean;
  transportError: string;
}

const PRICE_CACHE_TTL_MS = 60_000;
const LOOKUP_DEBOUNCE_MS = 400;

export function useTransactionSubmission({
  initialValue,
  locale = "en",
  contextKey = null,
  noAccountsMessage,
  tickerRequiredMessage,
  successMessage,
  refresh,
}: UseTransactionSubmissionOptions) {
  const capitalCopy = getCapitalReductionCopy(locale);
  const [tradeReview, setTradeReview] = useState<{ inputKey: string; preview: CapitalReductionTradePreviewDto } | null>(null);
  const [draftTransaction, setDraftTransaction] = useState<TransactionInput>(initialValue);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [priceHint, setPriceHint] = useState<TransactionPriceHint | null>(null);
  const [showPriceUnavailableHint, setShowPriceUnavailableHint] = useState(false);
  const [feeEstimate, setFeeEstimate] = useState<TransactionEstimateResponse | null>(null);
  const [sellAvailability, setSellAvailability] = useState<TransactionSellAvailabilityState>({
    requestKey: null,
    response: null,
    isLoading: false,
    transportError: "",
  });

  const tradeInputKey = JSON.stringify([contextKey, draftTransaction]);
  const tradeInputKeyRef = useRef(tradeInputKey);
  tradeInputKeyRef.current = tradeInputKey;
  const capitalReductionPreview = tradeReview?.inputKey === tradeInputKey ? tradeReview.preview : null;
  useEffect(() => { setTradeReview(null); }, [tradeInputKey]);

  const blockedEstimateKeyRef = useRef<string | null>(null);
  const hasUserEditedUnitPriceRef = useRef(false);
  const previousLookupKeyRef = useRef<string | null>(null);
  const priceCacheRef = useRef(new Map<string, CachedPriceLookup>());

  const applyAutoUnitPrice = useCallback((unitPrice: number) => {
    setDraftTransaction((current) => (current.unitPrice === unitPrice ? current : { ...current, unitPrice }));
  }, []);

  useEffect(() => {
    hasUserEditedUnitPriceRef.current = false;
  }, [draftTransaction.ticker, draftTransaction.tradeDate]);

  useEffect(() => {
    if (draftTransaction.type !== "BUY" || draftTransaction.taxAmount === undefined) {
      return;
    }
    setDraftTransaction((current) => ({ ...current, taxAmount: undefined }));
  }, [draftTransaction.taxAmount, draftTransaction.type]);

  useEffect(() => {
    const normalizedTicker = draftTransaction.ticker.trim().toUpperCase();
    // KZO-170: capture `marketCode` here so the downstream `fetchMarketDataPrice`
    // call gets a non-null value through closure narrowing. The truthy check on
    // the right-hand side guarantees `marketCode` is a `MarketCode` (not null)
    // when `lookupMarketCode` is non-null.
    const lookupMarketCode = draftTransaction.marketCode;
    const lookupKey = normalizedTicker && draftTransaction.tradeDate && lookupMarketCode
      ? `${normalizedTicker}|${lookupMarketCode}|${draftTransaction.tradeDate}`
      : null;
    const lookupKeyChanged = lookupKey !== previousLookupKeyRef.current;
    previousLookupKeyRef.current = lookupKey;
    // Never combine a revised gross with a fee from the previous inputs.
    setFeeEstimate(null);

    const controller = new AbortController();
    const timeoutId = window.setTimeout(async () => {
      if (!lookupKey) {
        setPriceHint(null);
        setShowPriceUnavailableHint(false);
        setFeeEstimate(null);
        blockedEstimateKeyRef.current = null;
        return;
      }

      let skipEstimate = false;

      if (lookupKeyChanged && !hasUserEditedUnitPriceRef.current) {
        try {
          const cached = priceCacheRef.current.get(lookupKey);
          const cachedResponse =
            cached && cached.expiresAt > Date.now()
              ? cached.response
              : await fetchMarketDataPrice(
                  normalizedTicker,
                  draftTransaction.tradeDate,
                  // KZO-170: `marketCode` is now a required argument. `lookupMarketCode`
                  // is narrowed to non-null by the `lookupKey` guard above; the early-
                  // return when `!lookupKey` ensures we don't reach this branch
                  // without it. The TS non-null assertion is safe because the runtime
                  // guard fires first.
                  lookupMarketCode!,
                  controller.signal,
                );

          if (controller.signal.aborted) return;

          if (!cached || cached.expiresAt <= Date.now()) {
            priceCacheRef.current.set(lookupKey, {
              expiresAt: Date.now() + PRICE_CACHE_TTL_MS,
              response: cachedResponse,
            });
          }

          setPriceHint({
            date: cachedResponse.date,
            message: cachedResponse.match,
            reason: cachedResponse.reason,
          });
          setShowPriceUnavailableHint(false);
          blockedEstimateKeyRef.current = null;

          if (draftTransaction.unitPrice !== cachedResponse.close) {
            setFeeEstimate(null);
            applyAutoUnitPrice(cachedResponse.close);
            return;
          }
        } catch {
          if (controller.signal.aborted) return;
          setPriceHint(null);
          setShowPriceUnavailableHint(true);
          setFeeEstimate(null);
          blockedEstimateKeyRef.current = lookupKey;
          skipEstimate = true;
        }
      }

      if (skipEstimate) {
        return;
      }

      if (
        blockedEstimateKeyRef.current === lookupKey &&
        !hasUserEditedUnitPriceRef.current
      ) {
        return;
      }

      if (
        draftTransaction.unitPrice <= 0 ||
        draftTransaction.quantity <= 0 ||
        !draftTransaction.accountId ||
        !draftTransaction.marketCode
      ) {
        setFeeEstimate(null);
        return;
      }

      try {
        const estimate = await estimateTransaction(
          {
            ticker: normalizedTicker,
            // KZO-169 (G2): estimate route requires marketCode so the server
            // can derive trade currency from the instrument. We forward the
            // form's currently-committed marketCode; if the user hasn't yet
            // committed an instrument, the form's debounce gate keeps us
            // from getting here (no ticker → early return above).
            marketCode: draftTransaction.marketCode,
            quantity: draftTransaction.quantity,
            unitPrice: draftTransaction.unitPrice,
            brokerGrossAmount: draftTransaction.brokerGrossAmount,
            type: draftTransaction.type,
            isDayTrade: draftTransaction.isDayTrade,
            accountId: draftTransaction.accountId,
          },
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setFeeEstimate(estimate);
      } catch (error) {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
          return;
        }
        setFeeEstimate(null);
      }
    }, LOOKUP_DEBOUNCE_MS);

    return () => {
      controller.abort();
      window.clearTimeout(timeoutId);
    };
  }, [
    applyAutoUnitPrice,
    draftTransaction.accountId,
    draftTransaction.isDayTrade,
    draftTransaction.brokerGrossAmount,
    draftTransaction.marketCode,
    draftTransaction.quantity,
    draftTransaction.ticker,
    draftTransaction.tradeDate,
    draftTransaction.type,
    draftTransaction.unitPrice,
  ]);

  useEffect(() => {
    const normalizedTicker = draftTransaction.ticker.trim().toUpperCase();
    const lookupMarketCode = draftTransaction.marketCode;
    const lookupKey = (
      draftTransaction.type === "SELL"
      && draftTransaction.accountId.length > 0
      && normalizedTicker.length > 0
      && draftTransaction.tradeDate.length > 0
      && lookupMarketCode !== null
    )
      ? `${draftTransaction.accountId}|${normalizedTicker}|${lookupMarketCode}|${draftTransaction.tradeDate}`
      : null;
    const controller = new AbortController();
    setSellAvailability({
      requestKey: lookupKey,
      response: null,
      isLoading: lookupKey !== null,
      transportError: "",
    });
    const timeoutId = window.setTimeout(async () => {
      if (!lookupKey || !lookupMarketCode) {
        return;
      }

      try {
        const response = await fetchSellAvailability({
          accountId: draftTransaction.accountId,
          ticker: normalizedTicker,
          marketCode: lookupMarketCode,
          tradeDate: draftTransaction.tradeDate,
        }, controller.signal);
        if (controller.signal.aborted) return;
        setSellAvailability({
          requestKey: lookupKey,
          response,
          isLoading: false,
          transportError: "",
        });
      } catch (error) {
        if (controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")) {
          return;
        }
        setSellAvailability({
          requestKey: lookupKey,
          response: null,
          isLoading: false,
          transportError: resolveErrorMessage(error),
        });
      }
    }, LOOKUP_DEBOUNCE_MS);

    return () => {
      controller.abort();
      window.clearTimeout(timeoutId);
    };
  }, [
    draftTransaction.accountId,
    draftTransaction.marketCode,
    draftTransaction.ticker,
    draftTransaction.tradeDate,
    draftTransaction.type,
  ]);

  const submit = useCallback(async (): Promise<boolean> => {
    if (!draftTransaction.accountId) {
      setMessage("");
      setErrorMessage(noAccountsMessage);
      return false;
    }

    if (!draftTransaction.ticker.trim()) {
      setMessage("");
      setErrorMessage(tickerRequiredMessage);
      return false;
    }

    setIsSubmitting(true);
    setMessage("");
    setErrorMessage("");

    let reviewed = capitalReductionPreview;
    try {
      if (!reviewed || Date.parse(reviewed.expiresAt) <= Date.now()) {
        const refreshingReviewedPreview = reviewed !== null;
        const nextPreview = await previewTransaction(draftTransaction);
        if (tradeInputKeyRef.current !== tradeInputKey) return false;
        if (draftTransaction.pointsFunding && (
          nextPreview.commissionAmount !== (draftTransaction.commissionAmount ?? feeEstimate?.commissionAmount) ||
          nextPreview.taxAmount !== (draftTransaction.taxAmount ?? feeEstimate?.taxAmount ?? 0)
        )) {
          setTradeReview(null);
          if (nextPreview.commissionAmount != null && nextPreview.taxAmount != null) {
            setFeeEstimate({ commissionAmount: nextPreview.commissionAmount, taxAmount: nextPreview.taxAmount });
          }
          setMessage(capitalCopy.postingPreviewRefreshed);
          return false;
        }
        if (refreshingReviewedPreview || nextPreview.dependentCapitalReductions.length > 0) {
          setTradeReview({ inputKey: tradeInputKey, preview: nextPreview });
          setMessage(refreshingReviewedPreview ? capitalCopy.postingPreviewRefreshed : capitalCopy.dependentPreviewReady);
          return false;
        }
        reviewed = nextPreview;
      }
      const proof: TradeConfirmationProofDto = {
        capitalReductionPreviewId: reviewed.previewId,
        capitalReductionDependencyDigest: reviewed.capitalReductionDependencyDigest,
        capitalReductionConfirmationDigest: reviewed.confirmationDigest,
      };
      await submitTransaction(draftTransaction, proof);
      setTradeReview(null);
      await refresh();
      setMessage(successMessage);
      return true;
    } catch (error) {
      setTradeReview(null);
      setErrorMessage(fundingMessage(locale, error instanceof Error && "code" in error ? error.code : null, resolveErrorMessage(error)));
      if (reviewed?.dependentCapitalReductions.length && tradeInputKeyRef.current === tradeInputKey) {
        try {
          const updated = await previewTransaction(draftTransaction);
          if (tradeInputKeyRef.current === tradeInputKey) {
            setTradeReview({ inputKey: tradeInputKey, preview: updated });
            setMessage(capitalCopy.postingPreviewRefreshed);
          }
        } catch { /* Keep the original rejected write visible; a refresh never posts. */ }
      }
      return false;
    } finally {
      setIsSubmitting(false);
    }
  }, [locale, capitalCopy.dependentPreviewReady, capitalCopy.postingPreviewRefreshed, capitalReductionPreview, draftTransaction, feeEstimate, noAccountsMessage, refresh, successMessage, tickerRequiredMessage, tradeInputKey]);

  const markUnitPriceEdited = useCallback(() => {
    hasUserEditedUnitPriceRef.current = true;
    blockedEstimateKeyRef.current = null;
  }, []);

  return {
    draftTransaction,
    setDraftTransaction,
    markUnitPriceEdited,
    isSubmitting,
    message,
    setMessage,
    errorMessage,
    setErrorMessage,
    submit,
    priceHint,
    showPriceUnavailableHint,
    feeEstimate,
    capitalReductionPreview,
    sellAvailability: sellAvailability.response,
    sellAvailabilityRequestKey: sellAvailability.requestKey,
    isSellAvailabilityLoading: sellAvailability.isLoading,
    sellAvailabilityTransportError: sellAvailability.transportError,
  };
}
