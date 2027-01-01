import { normalizePointsFunding, type IndividualRedemption, type PointsFunding, type Redemption } from "@vakwen/domain";
import type { LocaleCode } from "@vakwen/shared-types";
import { tradeCopy } from "../../features/portfolio/tradeCopy";
import { fieldClassName } from "../ui/fieldStyles";

export function newRedemption(): IndividualRedemption {
  return { id: crypto.randomUUID(), kind: "INDIVIDUAL" };
}

type Props = {
  points: PointsFunding;
  locale: LocaleCode;
  onChange: (next: PointsFunding) => void;
};

const buttonClass = "rounded-lg border border-border px-3 py-2 hover:bg-muted";
const parseOptionalNumber = (raw: string) => raw === "" ? undefined : Number(raw);

export function RedemptionFields({ points, locale, onChange }: Props) {
  const copy = tradeCopy(locale);
  const { redemptions: lines, ...base } = normalizePointsFunding(points);
  const combined = lines[0]?.kind === "AGGREGATE" ? lines[0] : undefined;
  const save = (next: Redemption[]) => onChange({ ...base, redemptions: next });
  const replace = (next: Redemption) => save(lines.map(line => line.id === next.id ? next : line));
  const programs = combined?.programs ?? lines.flatMap(line => line.kind === "INDIVIDUAL" ? [line] : []);
  const fromBroker = (source?: Redemption["source"]) => source ? source === "BROKER" : base.evidence === "BROKER_STATEMENT";

  function toggleMode() {
    if (combined) {
      save(combined.programs.map(detail => ({ ...newRedemption(), ...detail, program: detail.program || undefined })));
    } else {
      const evidence = programs.map(detail => ({ program: detail.program, count: detail.count }));
      if (evidence.length === 1) evidence.push({ program: undefined, count: undefined });
      save([{ id: crypto.randomUUID(), kind: "AGGREGATE", programs: evidence }]);
    }
  }

  function amountInput(line?: Redemption, suffix = "") {
    const amount = line ? line.amount : points.cashAmount;
    const source = line ? line.source : points.cashSource;
    const label = line ? (line.kind === "AGGREGATE" ? copy.combined : copy.amount) : copy.cashInput;
    function update(value: number | undefined, origin?: Redemption["source"]) {
      if (line) replace({ ...line, amount: value, source: origin });
      else onChange({ ...points, cashAmount: value, cashSource: origin });
    }
    return <>
      <label className="block">{label} ({points.currency})
        <input type="number" min={line ? "0.0001" : "0"} step="0.0001" className={fieldClassName}
          data-testid={line ? `points-value${suffix}` : "points-cash"}
          value={amount ?? ""} onChange={event => {
            const value = parseOptionalNumber(event.target.value);
            update(value, value === undefined ? undefined : source);
          }} />
      </label>
      {amount !== undefined && <label className="flex items-center gap-2">
        <input type="checkbox" data-testid={line ? `redemption-broker${suffix}` : "cash-broker"} checked={fromBroker(source)}
          onChange={event => update(amount, event.target.checked ? "BROKER" : "MANUAL")} />
        {line ? copy.brokerRedemption : copy.brokerCash}
      </label>}
    </>;
  }

  return <>
    {amountInput()}
    <label className="flex items-center gap-2">
      <input type="checkbox" data-testid="aggregate-redemption" checked={!!combined} onChange={toggleMode} />
      {copy.aggregate}
    </label>
    <p className="text-xs text-muted-foreground">{copy.modeNotice}</p>
    {combined && amountInput(combined, "")}
    {programs.map((detail, index) => {
      const suffix = index ? `-${index + 1}` : "";
      const line = lines[index];
      const title = `${combined ? copy.requiredProgram : copy.redemption} ${index + 1}`;
      function edit(change: { program?: string; count?: number }) {
        if (combined) {
          replace({ ...combined, programs: combined.programs.map((item, i) => i === index ? { ...item, ...change } : item) });
        } else if (line.kind === "INDIVIDUAL") replace({ ...line, ...change });
      }
      return <fieldset key={combined ? index : line.id} className="space-y-2 rounded-lg border border-border p-3">
        <legend className="px-1 font-medium">{title}</legend>
        <label className="block">{copy.program}
          <input className={fieldClassName} data-testid={`points-program${suffix}`} maxLength={200}
            value={detail.program ?? ""} onChange={event => edit({ program: event.target.value || undefined })} />
        </label>
        <label className="block">{copy.count}
          <input className={fieldClassName} data-testid={`points-count${suffix}`} type="number" step="any" min="0"
            value={detail.count ?? ""} onChange={event => edit({ count: parseOptionalNumber(event.target.value) })} />
        </label>
        {!combined && amountInput(line, suffix)}
        {programs.length > (combined ? 0 : 1) && <button type="button" className={buttonClass}
          data-testid={`remove-redemption-${index + 1}`} aria-label={`${copy.remove} ${title}`}
          onClick={() => combined
            ? replace({ ...combined, programs: combined.programs.filter((_, i) => i !== index) })
            : save(lines.filter(item => item.id !== line.id))}>{copy.remove}</button>}
      </fieldset>;
    })}
    <button type="button" className={buttonClass} data-testid="add-redemption" onClick={() => combined
      ? replace({ ...combined, programs: [...combined.programs, {}] })
      : save([...lines, newRedemption()])}>{combined ? copy.addProgram : copy.addRedemption}</button>
  </>;
}
