// Amounts and dates as people and tools write them in a file. One value can be read two ways, so a
// whole column is looked at first, and what it settles goes for all of it (B270).

// No amount or date is longer. Reading one that is could take minutes.
const LONGEST = 100;

const marks = (v: string) =>
  (v.length > LONGEST ? "" : v).replace(/[^\d.,]/g, "").replace(/^[.,]+(?=\d+[.,])|[.,]+$/g, "");
// The decimal mark one amount shows by itself. 1,200 could be either, 12.50 and 1.200,50 can't.
function markOf(v: string): "." | "," | undefined {
  const s = marks(v);
  const last = Math.max(s.lastIndexOf("."), s.lastIndexOf(","));
  if (last < 0) return undefined;
  const mark = s[last] as "." | ",";
  const other = mark === "." ? "," : ".";
  if (s.includes(other)) return mark;
  const [whole = "", ...rest] = s.split(mark);
  if (rest.length > 1) return other; // 1,200,000 only groups thousands
  return rest[0]!.length !== 3 || whole.length > 3 || /^0?$/.test(whole) ? mark : undefined;
}
// What the column's own amounts agree on, else a point.
export function decimalOf(values: string[]): "." | "," {
  const seen = new Set(values.map(markOf));
  return seen.has(",") && !seen.has(".") ? "," : ".";
}
// $1,200.50, 1.200,50 EUR, (12.00) or 1200. Undefined when it is no amount.
export function amountOf(v: string, decimal: "." | "," = "."): number | undefined {
  const s = marks(v);
  if (!/\d/.test(s) || /\d[^\d.,\s'\u00a0\u202f]+\d/.test(v)) return undefined;
  const mark = markOf(v) ?? decimal;
  const n = Number(s.replaceAll(mark === "." ? "," : ".", "").replace(mark, "."));
  if (!Number.isFinite(n)) return undefined;
  return /^\s*\(.*\)\s*$/.test(v) || /^[^\d]*[-\u2212]/.test(v) ? -n : n;
}

export type DayOrder = "dmy" | "mdy";
const SLASHED =
  /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*([ap]m)?)?$/i;
// Which comes first in dates such as 03/04/2026. A date no column settles is given back to ask about.
export function dayOrderOf(values: string[]): { order?: DayOrder; ask?: string } {
  const seen = new Set<DayOrder>();
  let unsure: string | undefined;
  for (const v of values) {
    const m = SLASHED.exec(v.trim());
    if (!m) continue;
    const [a, b] = [Number(m[1]), Number(m[3])];
    // Dates with dots start with the day wherever they are used.
    if (m[2] === "." || (a > 12 && b <= 12)) seen.add("dmy");
    else if (b > 12 && a <= 12) seen.add("mdy");
    else if (a !== b) unsure ??= v.trim();
  }
  if (seen.size === 1) return { order: [...seen][0]! };
  return unsure ? { ask: unsure } : {};
}
// A moment, or undefined. One that names no time zone is in UTC, wherever this runs.
export function momentOf(v: string, order: DayOrder = "mdy"): Date | undefined {
  const s = v.trim();
  if (s.length > LONGEST) return undefined;
  const m = SLASHED.exec(s);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[3])];
    const dayFirst = m[2] === "." || a > 12 || (order === "dmy" && b <= 12);
    const [day, month] = dayFirst ? [a, b] : [b, a];
    const year = Number(m[4]!.length === 2 ? `20${m[4]}` : m[4]);
    const half = m[8]?.toLowerCase();
    const hour = half ? (Number(m[5]) % 12) + (half === "pm" ? 12 : 0) : Number(m[5] ?? 0);
    const at = new Date(Date.UTC(year, month - 1, day, hour, Number(m[6] ?? 0), Number(m[7] ?? 0)));
    return at.getUTCDate() === day && at.getUTCMonth() === month - 1 ? at : undefined;
  }
  // A bare number is no date, though JavaScript takes 12 as one.
  if (!/\d/.test(s) || /^\d{1,7}$/.test(s)) return undefined;
  const zoned = /(z|gmt|utc|\d:\d{2}.*[+-]\d{2}:?\d{2})(\s*\(.*\))?$/i.test(s);
  const iso = /^\d{4}-\d{2}-\d{2}/.test(s);
  const at = Date.parse(zoned ? s : /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : iso ? `${s.replace(" ", "T")}Z` : `${s} UTC`);
  return Number.isNaN(at) ? undefined : new Date(at);
}
