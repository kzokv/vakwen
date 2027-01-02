"use client";

import { useEffect, useId, useState, type FormEvent } from "react";
import type { LocaleCode, PointsContributionsDto, TransactionAccountOptionDto } from "@vakwen/shared-types";
import { tradeCopy } from "../../features/portfolio/tradeCopy";
import { contributionCopy } from "../../features/portfolio/contributionCopy";
import { fetchContributions } from "../../features/portfolio/services/pointsContributions";
import { formatCurrencyAmount } from "../../lib/utils";
import { fieldClassName } from "../ui/fieldStyles";
import { Button } from "../ui/Button";
import { Card } from "../ui/Card";

interface Props {
  accounts: TransactionAccountOptionDto[];
  locale: LocaleCode;
  revision?: number;
}

export function PointsContributions({ accounts, locale, revision }: Props) {
  const [open, setOpen] = useState(false);
  const [filters, setFilters] = useState(() => new URLSearchParams());
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<PointsContributionsDto>();
  const [failed, setFailed] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const panel = useId();
  const copy = contributionCopy(locale);
  const trade = tradeCopy(locale);
  const money = (amount: number, currency: string) => formatCurrencyAmount(amount, currency, locale, 4);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    setFailed(false);
    setData(undefined);
    fetchContributions(filters, offset, request.signal).then(result => {
      if (request.signal.aborted) return;
      if (offset > 0 && offset >= result.total) setOffset(0);
      else setData(result);
    }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [filters, offset, open, revision]);

  function apply(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const query = new URLSearchParams();
    new FormData(event.currentTarget).forEach((value, key) => {
      if (typeof value === "string" && value.trim()) query.set(key, value.trim());
    });
    const from = query.get("fromDate");
    const to = query.get("toDate");
    const reversed = !!from && !!to && from > to;
    setInvalid(reversed);
    if (reversed) return;
    setFilters(query);
    setOffset(0);
  }

  return <Card className="min-w-0">
    <h2><button type="button" data-testid="points-report-toggle" aria-expanded={open} aria-controls={panel}
      className="flex w-full items-center justify-between font-semibold" onClick={() => setOpen(!open)}>
      {copy.title}<span aria-hidden="true">{open ? "−" : "+"}</span>
    </button></h2>
    <div id={panel} hidden={!open} className="mt-4 space-y-4 text-sm">
      <p className="text-muted-foreground">{copy.help}</p>
      <form onSubmit={apply} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <label>{copy.from}<input className={fieldClassName} type="date" name="fromDate" /></label>
        <label>{copy.to}<input className={fieldClassName} type="date" name="toDate" /></label>
        <label>{copy.account}<select className={fieldClassName} name="accountId">
          <option value="">{copy.all}</option>
          {accounts.map(account => <option key={account.id} value={account.id}>{account.name}</option>)}
        </select></label>
        <label>{copy.ticker}<input className={fieldClassName} maxLength={32} name="ticker" /></label>
        <label>{copy.program}<input className={fieldClassName} maxLength={200} name="program" /></label>
        <Button type="submit" data-testid="points-report-apply">{copy.apply}</Button>
      </form>
      {invalid && <p role="alert">{copy.invalid}</p>}
      {failed ? <p role="alert">{copy.error}</p> : !data ? <p role="status">{copy.loading}</p>
        : !data.total ? <p role="status">{copy.empty}</p> : <>
          <div className="grid gap-4 md:grid-cols-2" aria-live="polite">
            {data.totals.map(group => <section key={group.currency} className="rounded-lg border p-4">
              <h3 className="flex justify-between font-semibold">{group.currency} · {copy.total}
                <span>{money(group.amount, group.currency)}</span></h3>
              <dl className="mt-2 grid grid-cols-[1fr_auto] gap-2 tabular-nums">
                {group.programs.map(item => <div className="contents" key={item.program}>
                  <dt className="break-words">{item.program}</dt><dd className="text-right">{money(item.amount, group.currency)}</dd>
                </div>)}
                <dt>{trade.unknown}</dt><dd className="text-right">{money(group.unknownAmount, group.currency)}</dd>
                <dt>{trade.unallocated}</dt><dd className="text-right">{money(group.unallocatedAmount, group.currency)}</dd>
              </dl>
            </section>)}
          </div>
          <div className="overflow-x-auto"><table className="w-full text-left" aria-label={copy.detail}>
            <thead><tr>{[copy.date, copy.account, copy.ticker, copy.program, copy.amount].map((title, index) =>
              <th key={title} className={index === 0 ? "sticky left-0 z-10 bg-card border-r border-border md:static md:bg-transparent md:border-r-0 p-2" : "p-2"} scope="col">{title}</th>)}</tr></thead>
            <tbody>{data.items.map((item, index) => <tr key={data.offset + index} className="border-t">
              <td className="sticky left-0 z-10 bg-card border-r border-border md:static md:bg-transparent md:border-r-0 whitespace-nowrap p-2">{item.tradeDate}</td><td className="p-2">{item.accountName}</td>
              <td className="p-2">{item.ticker} · {item.marketCode}</td>
              <td className="p-2">{item.program ?? (item.category === "UNKNOWN" ? trade.unknown : trade.unallocated)}</td>
              <td className="whitespace-nowrap p-2 tabular-nums">{item.currency} {money(item.amount, item.currency)}</td>
            </tr>)}</tbody>
          </table></div>
          <div className="flex items-center justify-between">
            <Button variant="ghost" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - data.limit))}>{copy.prev}</Button>
            <span>{offset + 1}–{Math.min(offset + data.limit, data.total)} / {data.total}</span>
            <Button variant="ghost" data-testid="points-report-next" disabled={offset + data.limit >= data.total}
              onClick={() => setOffset(offset + data.limit)}>{copy.next}</Button>
          </div>
        </>}
    </div>
  </Card>;
}
