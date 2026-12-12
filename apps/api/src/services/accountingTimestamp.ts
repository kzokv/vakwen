import { routeError } from "../lib/routeError.js";

interface AccountingInstant {
  seconds: bigint;
  fraction: string;
}

/** Legacy accounting TIMESTAMP text is UTC; explicit offsets retain their instant. */
function accountingInstant(value: string): AccountingInstant {
  // Match the existing ISO ingress: optional seconds and arbitrary fractional precision.
  const match = /^((?:\d{4}|[+-]\d{6})-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.(\d+))?)?(Z|[+-]\d{2}(?::?\d{2})?(?::?\d{2})?)?$/i.exec(value);
  if (!match) throw new RangeError("Invalid accounting timestamp");
  const [, date, minute, second = "00", fraction = "", zone] = match;
  const wholeSecond = `${date}T${minute}:${second}.000Z`;
  const wholeMillis = Date.parse(wholeSecond);
  if (!Number.isFinite(wholeMillis) || new Date(wholeMillis).toISOString() !== wholeSecond) {
    throw new RangeError("Invalid accounting timestamp");
  }
  let offsetSeconds = 0;
  if (zone && zone.toUpperCase() !== "Z") {
    const digits = zone.slice(1).replaceAll(":", "");
    const hours = Number(digits.slice(0, 2));
    const minutes = Number(digits.slice(2, 4) || "0");
    const seconds = Number(digits.slice(4, 6) || "0");
    if (hours > 23 || minutes > 59 || seconds > 59) throw new RangeError("Invalid accounting timestamp offset");
    offsetSeconds = (zone[0] === "-" ? -1 : 1) * (hours * 3600 + minutes * 60 + seconds);
  }
  return { seconds: BigInt(wholeMillis) / 1000n - BigInt(offsetSeconds), fraction: fraction.replace(/0+$/, "") };
}

/** Native SQL instants use three or six digits; finer accepted ingress is not rounded before database binding. */
export function normalizeAccountingTimestamp(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const { seconds, fraction } = accountingInstant(value);
  const wholeSecond = new Date(Number(seconds * 1000n)).toISOString().slice(0, -5);
  const width = fraction.length <= 3 ? 3 : fraction.length <= 6 ? 6 : fraction.length <= 9 ? 9 : fraction.length;
  return `${wholeSecond}.${fraction.padEnd(width, "0")}Z`;
}

/** Accounting sources resolve to native microseconds before financial simulation, never at persistence alone. */
export function normalizeExecutableAccountingTimestamp(value: string | Date): string {
  if (value instanceof Date) return value.toISOString();
  const instant = accountingInstant(value);
  let seconds = instant.seconds;
  let micros = BigInt(instant.fraction.padEnd(6, "0").slice(0, 6));
  const tail = instant.fraction.slice(6);
  if (tail && (tail[0] > "5" || tail[0] === "5" && (/[^0]/.test(tail.slice(1)) || micros % 2n === 1n))) micros += 1n;
  if (micros === 1_000_000n) {
    seconds += 1n;
    micros = 0n;
  }
  const wholeSecond = new Date(Number(seconds * 1000n)).toISOString().slice(0, -5);
  const digits = micros % 1000n === 0n ? String(micros / 1000n).padStart(3, "0") : String(micros).padStart(6, "0");
  return `${wholeSecond}.${digits}Z`;
}

/** Generic writes must supply resolved executable facts; raw input/evidence JSON is outside this guard. */
export function assertExecutableAccountingTimestamp(value: string | Date, field?: string): void {
  if (value instanceof Date || accountingInstant(value).fraction.length <= 6) return;
  throw routeError(409, "accounting_timestamp_precision_required", "Resolve accounting source timestamps to native microseconds before replay and publication", { field });
}

/** Missing timestamps keep empty-first order; equal instants leave existing caller tie-breaks intact. */
export function compareAccountingTimestamps(left?: string | null, right?: string | null): number {
  if (!left || !right) return left ? 1 : right ? -1 : 0;
  const leftInstant = accountingInstant(left);
  const rightInstant = accountingInstant(right);
  if (leftInstant.seconds !== rightInstant.seconds) return leftInstant.seconds < rightInstant.seconds ? -1 : 1;
  const width = Math.max(leftInstant.fraction.length, rightInstant.fraction.length);
  const leftFraction = leftInstant.fraction.padEnd(width, "0");
  const rightFraction = rightInstant.fraction.padEnd(width, "0");
  return leftFraction < rightFraction ? -1 : leftFraction > rightFraction ? 1 : 0;
}
