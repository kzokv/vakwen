"use client";

import type { CapitalReductionDependentChangeDto, CapitalReductionProjectionSnapshotDto, LocaleCode } from "@vakwen/shared-types";
import { formatCurrencyAmount, formatDateLabel, formatNumber } from "../../lib/utils";
import { getCapitalReductionCopy, type CapitalReductionCopy } from "./i18n";

function projectionRows(value: CapitalReductionProjectionSnapshotDto, copy: CapitalReductionCopy, locale: LocaleCode): Array<[string, string]> {
  const { calculation, reconciliation } = value;
  const money = (amount: number | null) => amount === null ? copy.incomplete : formatCurrencyAmount(amount, "TWD", locale);
  return [
    [copy.theoretical, calculation.theoreticalQuantity],
    [copy.expected, formatNumber(calculation.wholeQuantity, locale)],
    [copy.fractionalQuantityLabel, calculation.fractionalQuantity],
    [copy.repayment, money(calculation.grossRepaymentAmount)],
    [copy.remainingCost, money(calculation.remainingCostAmount)],
    [copy.wholeCost, money(calculation.wholeCostAmount)],
    [copy.fractionCost, money(calculation.fractionalCostAmount)],
    [copy.outstanding, money(reconciliation.outstandingRepaymentAmount)],
    [copy.fractionResult, reconciliation.fractionalStatus === "PENDING" ? copy.unsettled : money(reconciliation.fractionalRealizedAmount)],
    [copy.cash, money(reconciliation.cashAmount)],
    [copy.fees, money(reconciliation.feeAmount)],
    [copy.outstandingFee, money(reconciliation.outstandingFractionFeeAmount)],
    [copy.outstandingProceeds, money(reconciliation.outstandingFractionProceedsAmount)],
    [copy.estimatedFraction, reconciliation.fractionalStatus === "PENDING" ? money(calculation.estimatedFractionAmount) : reconciliation.fractionalStatus === "NONE" ? copy.noFraction : copy.settled],
  ];
}

/** The server's frozen financial comparison is shared by every confirmation surface. */
export function CapitalReductionDependentChanges({ changes, locale }: { changes?: readonly CapitalReductionDependentChangeDto[]; locale: LocaleCode }) {
  if (!changes?.length) return null;
  const copy = getCapitalReductionCopy(locale);
  const money = (amount: number) => formatCurrencyAmount(amount, "TWD", locale);
  return <section className="mt-4 space-y-4 rounded-lg border border-border bg-muted/10 p-3 sm:p-4" data-testid="capital-reduction-dependent-changes">
    <div><h3 className="text-sm font-semibold text-foreground">{copy.dependentChangesTitle}</h3><p className="mt-1 text-sm text-muted-foreground">{copy.dependentChangesHelp}</p></div>
    {changes.map(change => {
      const before = projectionRows(change.before, copy, locale);
      const after = projectionRows(change.after, copy, locale);
      return <article key={`${change.actionId}:${change.afterDerivationRevision}`} className="min-w-0 space-y-3 rounded-lg border border-border bg-background p-3" data-testid="capital-reduction-dependent-change">
        <div className="min-w-0 space-y-1">
          <h4 className="break-words font-semibold text-foreground">{change.ticker} · {change.officialReference ?? change.eventId}</h4>
          <p className="break-words text-sm">{copy.account}: <strong>{change.accountName ?? change.accountId}</strong> <span className="text-xs text-muted-foreground">({change.accountId})</span></p>
          {change.conversionDate ? <p className="text-xs text-muted-foreground">{copy.conversionDate}: {formatDateLabel(change.conversionDate, locale)}</p> : null}
          <p className="text-xs text-muted-foreground">{copy.sourceVersion}: {change.announcementVersion} · {copy.dependentSourceRevision}: {change.sourceRevision}</p>
          <p className="text-xs text-muted-foreground">{copy.fromDate}: {formatDateLabel(change.snapshotFromDate, locale)}</p>
        </div>
        <div className="overflow-x-auto"><table className="w-full table-fixed text-sm">
          <thead><tr className="border-b border-border"><th scope="col" className="w-[46%] p-2 text-left font-medium text-muted-foreground">{copy.dependentComponent}</th><th scope="col" className="p-2 text-right font-semibold">{copy.beforeChange}</th><th scope="col" className="p-2 text-right font-semibold">{copy.afterChange}</th></tr></thead>
          <tbody>{before.map(([label, amount], index) => <tr key={label} className="border-b border-border/50 last:border-b-0"><th scope="row" className="break-words px-2 py-2 text-left text-xs font-normal text-muted-foreground">{label}</th><td className="break-words px-2 py-2 text-right tabular-nums">{amount}</td><td className="break-words px-2 py-2 text-right font-medium tabular-nums">{after[index]?.[1] ?? copy.incomplete}</td></tr>)}</tbody>
        </table></div>
        <dl className="grid gap-2 text-sm sm:grid-cols-2"><div><dt className="text-xs text-muted-foreground">{copy.cashDifference}</dt><dd className="font-medium tabular-nums">{money(change.cashDeltaAmount)}</dd></div><div><dt className="text-xs text-muted-foreground">{copy.feeDifference}</dt><dd className="font-medium tabular-nums">{money(change.feeDeltaAmount)}</dd></div></dl>
        <details className="text-xs text-muted-foreground"><summary className="cursor-pointer font-medium">{copy.linkedEvidence}</summary><dl className="mt-2 grid gap-2"><div><dt>{copy.dependentEvent}</dt><dd className="break-all">{change.eventId}</dd></div><div><dt>{copy.dependentAction}</dt><dd className="break-all">{change.actionId}</dd></div><div><dt>{copy.dependentCalculationRevision}</dt><dd>{change.beforeDerivationRevision} → {change.afterDerivationRevision}</dd></div><div><dt>{copy.evidence}</dt><dd className="break-words">{change.evidenceReferences.join(", ") || copy.noItems}</dd></div><div><dt>{copy.linkedReceipts}</dt><dd className="break-words">{change.receiptIds.join(", ") || copy.noItems}</dd></div></dl></details>
      </article>;
    })}
  </section>;
}
