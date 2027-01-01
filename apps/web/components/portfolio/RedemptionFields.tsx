import type { IndividualRedemption, PointsFunding, Redemption } from "@vakwen/domain";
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
const optional = (raw: string) => raw === "" ? undefined : Number(raw);

export function RedemptionFields({ points, locale, onChange }: Props) {
  const copy = tradeCopy(locale);
  const { amount, count, program, redemptionSource, redemptions, ...base } = points;
  const lines: Redemption[] = redemptions ?? [
    { id: "legacy", kind: "INDIVIDUAL", amount, count, program, source: redemptionSource },
  ];
  const combined = lines[0]?.kind === "AGGREGATE" ? lines[0] : undefined;
  const save = (next: Redemption[]) => onChange({ ...base, redemptions: next });
  const replace = (next: Redemption) => save(lines.map(line => line.id === next.id ? next : line));
  const programs = combined?.programs ?? lines.flatMap(line => line.kind === "INDIVIDUAL" ? [line] : []);
  const fromBroker = (source?: string) => source ? source === "BROKER" : base.evidence === "BROKER_STATEMENT";

  function toggleMode() {
    if (combined) {
      save(combined.programs.map(detail => ({ ...newRedemption(), ...detail, program: detail.program || undefined })));
    } else {
      const evidence = programs.map(detail => ({ program: detail.program ?? "", count: detail.count }));
      if (evidence.length === 1) evidence.push({ program: "", count: undefined });
      save([{ id: crypto.randomUUID(), kind: "AGGREGATE", programs: evidence }]);
    }
  }

  function valueField(line: Redemption, suffix: string) {
    return <>
      <label className="block">{line.kind === "AGGREGATE" ? copy.combined : copy.amount} ({points.currency})
        <input type="number" min="0.0001" step="0.0001" className={fieldClassName} data-testid={`points-value${suffix}`}
          value={line.amount ?? ""} onChange={event => {
            const value = optional(event.target.value);
            replace({ ...line, amount: value, source: value === undefined ? undefined : line.source });
          }} />
      </label>
      {line.amount !== undefined && <label className="flex items-center gap-2">
        <input type="checkbox" data-testid={`redemption-broker${suffix}`} checked={fromBroker(line.source)}
          onChange={event => replace({ ...line, source: event.target.checked ? "BROKER" : "MANUAL" })} />
        {copy.brokerRedemption}
      </label>}
    </>;
  }

  return <>
    <label className="block">{copy.cashInput} ({points.currency})
      <input className={fieldClassName} data-testid="points-cash" type="number" step="0.0001" min="0"
        value={points.cashAmount ?? ""} onChange={event => {
          const cashAmount = optional(event.target.value);
          onChange({ ...points, cashAmount, cashSource: cashAmount === undefined ? undefined : points.cashSource });
        }} />
    </label>
    {points.cashAmount !== undefined && <label className="flex items-center gap-2">
      <input type="checkbox" data-testid="cash-broker" checked={fromBroker(points.cashSource)}
        onChange={event => onChange({ ...points, cashSource: event.target.checked ? "BROKER" : "MANUAL" })} />
      {copy.brokerCash}
    </label>}
    <label className="flex items-center gap-2">
      <input type="checkbox" data-testid="aggregate-redemption" checked={!!combined} onChange={toggleMode} />
      {copy.aggregate}
    </label>
    <p className="text-xs text-muted-foreground">{copy.modeNotice}</p>
    {combined && valueField(combined, "")}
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
        <label className="block">{combined ? copy.requiredProgram : copy.program}
          <input className={fieldClassName} data-testid={`points-program${suffix}`} maxLength={200}
            value={detail.program ?? ""} onChange={event => edit({ program: event.target.value || (combined ? "" : undefined) })} />
        </label>
        <label className="block">{copy.count}
          <input className={fieldClassName} data-testid={`points-count${suffix}`} type="number" step="any" min="0"
            value={detail.count ?? ""} onChange={event => edit({ count: optional(event.target.value) })} />
        </label>
        {!combined && valueField(line, suffix)}
        {programs.length > (combined ? 2 : 1) && <button type="button" className={buttonClass}
          data-testid={`remove-redemption-${index + 1}`} aria-label={`${copy.remove} ${title}`}
          onClick={() => combined
            ? replace({ ...combined, programs: combined.programs.filter((_, i) => i !== index) })
            : save(lines.filter(item => item.id !== line.id))}>{copy.remove}</button>}
      </fieldset>;
    })}
    <button type="button" className={buttonClass} data-testid="add-redemption" onClick={() => combined
      ? replace({ ...combined, programs: [...combined.programs, { program: "" }] })
      : save([...lines, newRedemption()])}>{combined ? copy.addProgram : copy.addRedemption}</button>
  </>;
}
