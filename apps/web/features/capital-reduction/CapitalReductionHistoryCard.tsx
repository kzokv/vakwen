"use client";

import { useEffect, useId, useState } from "react";
import type { CapitalReductionHistoryDto, LocaleCode } from "@vakwen/shared-types";
import { Card } from "../../components/ui/Card";
import { getRouteDtoContextScope } from "../../lib/routeDtoCache";
import { formatCurrencyAmount, formatDateLabel, formatNumber } from "../../lib/utils";
import { getCapitalReductionHistoryCopy } from "./i18n";
import { CAPITAL_REDUCTION_CHANGED_EVENT, fetchCapitalReductionHistory } from "./service";

interface CapitalReductionHistoryCardProps {
  ticker: string;
  locale: LocaleCode;
  sessionUserId?: string | null;
  portfolioScope: string;
  contextRefreshSignal: number;
  refreshSignal: number;
}

export function CapitalReductionHistoryCard({
  ticker,
  locale,
  sessionUserId,
  portfolioScope,
  contextRefreshSignal,
  refreshSignal,
}: CapitalReductionHistoryCardProps) {
  const headingId = useId();
  const [history, setHistory] = useState<{
    ticker: string;
    portfolioScope: string;
    events: CapitalReductionHistoryDto["events"];
  } | null>(null);

  useEffect(() => {
    let request: AbortController | undefined;
    const load = () => {
      if (getRouteDtoContextScope(sessionUserId) !== portfolioScope) return;
      request?.abort();
      const controller = new AbortController();
      request = controller;
      void fetchCapitalReductionHistory(ticker, controller.signal).then(({ events }) => {
        if (!controller.signal.aborted && getRouteDtoContextScope(sessionUserId) === portfolioScope) {
          setHistory({ ticker, portfolioScope, events });
        }
      }).catch(() => {
        // Keep history in place during a failed refresh of the same portfolio.
      });
    };
    load();
    window.addEventListener(CAPITAL_REDUCTION_CHANGED_EVENT, load);
    return () => {
      request?.abort();
      window.removeEventListener(CAPITAL_REDUCTION_CHANGED_EVENT, load);
    };
  }, [contextRefreshSignal, portfolioScope, refreshSignal, sessionUserId, ticker]);

  if (!history?.events.length || history.ticker !== ticker || history.portfolioScope !== portfolioScope) return null;

  const copy = getCapitalReductionHistoryCopy(locale);
  return (
    <Card aria-labelledby={headingId} className="rounded-[28px] border-slate-200 bg-white/94 p-5 shadow-[0_18px_34px_rgba(148,163,184,0.12)]" data-testid="capital-reduction-history">
      <h2 id={headingId} className="text-xl font-semibold text-slate-950">{copy.title}</h2>
      <ol role="list" className="mt-4 grid gap-3">
        {history.events.map(({ eventId, conversionDate, preConversionShares, oldShareClose }) => (
          <li key={eventId} className="min-w-0 rounded-2xl bg-slate-50 px-4 py-3" data-testid="capital-reduction-history-row">
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-slate-500">{copy.conversionDate}</dt>
                <dd className="mt-1 font-medium text-slate-950">
                  <time dateTime={conversionDate} data-testid="capital-reduction-history-conversion-date">{formatDateLabel(conversionDate, locale)}</time>
                </dd>
              </div>
              <div>
                <dt className="text-slate-500">{copy.preConversionShares}</dt>
                <dd className="mt-1 font-medium tabular-nums text-slate-950" data-testid="capital-reduction-history-shares">{formatNumber(preConversionShares, locale)}</dd>
              </div>
              <div>
                <dt className="text-slate-500">{copy.oldShareClose}</dt>
                <dd className="mt-1 font-medium tabular-nums text-slate-950" data-testid="capital-reduction-history-close">
                  {oldShareClose ? formatCurrencyAmount(oldShareClose.price, "TWD", locale) : copy.closeUnavailable}
                </dd>
              </div>
              {oldShareClose ? (
                <div>
                  <dt className="text-slate-500">{copy.tradingDate}</dt>
                  <dd className="mt-1 font-medium text-slate-950">
                    <time dateTime={oldShareClose.tradingDate} data-testid="capital-reduction-history-trading-date">{formatDateLabel(oldShareClose.tradingDate, locale)}</time>
                  </dd>
                </div>
              ) : null}
            </dl>
          </li>
        ))}
      </ol>
    </Card>
  );
}
