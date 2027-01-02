"use client";

import { useState } from "react";
import Link from "next/link";
import type { PointsFunding } from "@vakwen/domain";
import type { LocaleCode, PostedTransactionMutationPreviewDto, PostedTransactionMutationRunDto, TransactionHistoryItemDto } from "@vakwen/shared-types";
import { CapitalReductionDependentChanges } from "../../features/capital-reduction/CapitalReductionDependentChanges";
import { confirmPostedTransactionMutation, previewPostedTransactionUpdateBatch } from "../../features/portfolio/services/transactionMutationService";
import { editableFunding, fundingUpdate, mutationProof } from "../../features/portfolio/fundingAmendmentMapper";
import { fundingMessage, tradeCopy } from "../../features/portfolio/tradeCopy";
import { formatCurrencyAmount, resolveErrorMessage } from "../../lib/utils";
import { newRedemption, RedemptionFields } from "../portfolio/RedemptionFields";
import { Button } from "../ui/Button";
import { fieldClassName } from "../ui/fieldStyles";
import { ReviewedPayment } from "./TradeContext";

export function FundingAmendment({ item, locale, feeLabel, onPosted }: {
  item: TransactionHistoryItemDto;
  locale: LocaleCode;
  feeLabel: string;
  onPosted: () => void;
}) {
  const copy = tradeCopy(locale);
  const [funding, setFunding] = useState<PointsFunding | null>(() => editableFunding(item.pointsFunding));
  const [reason, setReason] = useState("");
  const [commission, setCommission] = useState(String(item.commissionAmount));
  const [preview, setPreview] = useState<PostedTransactionMutationPreviewDto>();
  const [run, setRun] = useState<PostedTransactionMutationRunDto>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  function showError(cause: unknown) {
    const code = cause && typeof cause === "object" && "code" in cause ? cause.code : undefined;
    setError(cause instanceof RangeError ? copy.pointsError : fundingMessage(locale, code, resolveErrorMessage(cause)));
  }

  async function review() {
    setBusy(true);
    setError("");
    try {
      const next = await previewPostedTransactionUpdateBatch(reason.trim(), [fundingUpdate(item, funding, Number(commission))]);
      setPreview(next);
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }

  async function approve() {
    if (!preview || preview.status !== "ready") return;
    setBusy(true);
    setError("");
    try {
      const result = await confirmPostedTransactionMutation(preview.previewId, mutationProof(preview));
      setRun(result);
      onPosted();
    } catch (cause) {
      showError(cause);
    } finally {
      setBusy(false);
    }
  }

  if (run) return <p role="status" data-testid="amendment-complete">
    {copy.done} · {(run.rebuildStatus === "partially_failed" || run.rebuildStatus === "failed") && copy.incomplete}  {run.deepLinks.runPath && <Link className="underline" href={run.deepLinks.runPath}>{copy.progress}</Link>}
  </p>;
  const row = preview?.page.items[0];
  const money = (value: number | null) => value === null ? "—" : formatCurrencyAmount(value, item.priceCurrency, locale, 4);
  return <div className="mt-4 space-y-3 border-t pt-4 text-sm">
    <h3 className="font-semibold">{copy.amend} · {item.accountName}</h3>
    {preview ? <>
      <p>{copy.reason} · {preview.reason}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(["before", "after"] as const).map(side => {
          const facts = row?.[side];
          return facts && <section className="rounded-lg border p-3" key={side} data-testid={`amend-${side}`}>
            <h4 className="font-medium">{copy[side]}</h4>
            <p>{facts.accountName} · {facts.ticker} · {facts.tradeDate} · {facts.quantity} × {money(facts.unitPrice)}</p>
            <p>{feeLabel} · {money(facts.commissionAmount)}</p>
            <ReviewedPayment facts={facts} locale={locale} />
          </section>;
        })}
      </div>
      <p>{copy.positionChange} · {preview.summary.quantityDelta} · {copy.costChange} · {money(preview.summary.costBasisDelta)}</p>
      <p>{copy.change} · {money(preview.summary.cashDelta)} · {copy.gain} · {money(preview.summary.realizedPnlDelta)}</p>
      <p>{copy.dividends} · {preview.summary.reopenedDividendCount} / {preview.summary.deletedDividendCount}</p>
      <p>{copy.replay} · {preview.scopes[0]?.earliestReplayDate}</p>
      <CapitalReductionDependentChanges changes={preview.dependentCapitalReductions} locale={locale} />
      {preview.blockers.map(message => <p role="alert" key={message}>
        {fundingMessage(locale, preview.errors.find(error => error.message === message)?.code, message)}
      </p>)}
      {preview.warnings.map(message => <p role="alert" key={message}>{fundingMessage(locale, "dividend_reentry", message)}</p>)}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" data-testid="edit-amendment" disabled={busy}
          onClick={() => { setPreview(undefined); setError(""); }}>{copy.edit}</Button>
        <Button data-testid="confirm-amendment" disabled={busy || preview.status !== "ready" || !row?.before || !row.after}
          onClick={() => void approve()}>{copy.approve}</Button>
      </div>
    </> : <form onSubmit={event => { event.preventDefault(); void review(); }}>
      <fieldset className="max-w-lg space-y-3" disabled={busy}>
        <label className="block">{feeLabel}
          <input type="number" className={fieldClassName} min="0" step="0.0001" value={commission} required
            onChange={event => setCommission(event.target.value)} />
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" data-testid="amend-points" checked={!!funding}
            onChange={event => setFunding(event.target.checked
              ? { evidence: "USER_INSTRUCTION", currency: item.priceCurrency, redemptions: [newRedemption()] } : null)} />
          {copy.usePoints}
        </label>
        {funding && <>
          <label className="block">{copy.evidence}
            <select className={fieldClassName} value={funding.evidence}
              onChange={event => setFunding({ ...funding, evidence: event.target.value === "BROKER_STATEMENT" ? "BROKER_STATEMENT" : "USER_INSTRUCTION" })}>
              <option value="USER_INSTRUCTION">{copy.instruction}</option>
              <option value="BROKER_STATEMENT">{copy.statement}</option>
            </select>
          </label>
          <RedemptionFields points={funding} locale={locale} onChange={setFunding} />
        </>}
        <label className="block">{copy.reason}
          <input className={fieldClassName} data-testid="amend-reason" maxLength={500} required
            value={reason} onChange={event => setReason(event.target.value)} />
        </label>
        <Button type="submit" data-testid="preview-amendment" disabled={!reason.trim() || (!funding && !item.pointsFunding)}>{copy.preview}</Button>
      </fieldset>
    </form>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
