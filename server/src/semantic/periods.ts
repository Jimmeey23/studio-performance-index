/**
 * Calendar rules for comparisons. All dates are inclusive ISO days (YYYY-MM-DD); no timezone maths beyond UTC parsing.
 *
 *  - A range that starts on the 1st moves by whole months (Sep–Oct → Jul–Aug, 1–29 Dec → 1–29 Nov); any other range
 *    is compared with the same number of days immediately before it.
 *  - A month end maps to a month end, so February is always compared with a complete February.
 *  - When a range runs past today only the elapsed days are compared.
 *  - In a trend, every bucket is compared with the bucket before it (or the same bucket last year), never with the whole
 *    preceding block. Weeks move by 52 weeks year on year so Mondays line up.
 */
export type Grain = 'day' | 'week' | 'month' | 'quarter' | 'year';
export type CompareMode = 'previous_period' | 'previous_year';
export interface Span { start: string; end: string }
/** `current` is the bucket's start date; `key` is the start date of the bucket it is compared with. */
export interface Bucket extends Span { current: string; key: string }

const parse = (s: string) => new Date(s.slice(0, 10) + 'T00:00:00Z');
const iso = (d: Date) => d.toISOString().slice(0, 10);
const minDay = (a: string, b: string) => (a < b ? a : b);
export const addDays = (s: string, n: number) => { const d = parse(s); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const daysBetween = (a: string, b: string) => Math.round((parse(b).getTime() - parse(a).getTime()) / 864e5);
const isMonthStart = (s: string) => s.slice(8, 10) === '01';
const isMonthEnd = (s: string) => isMonthStart(addDays(s, 1));
/** Same day n months away, limited to the last day of the target month. */
export function addMonths(s: string, n: number): string {
  const d = parse(s);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n + 1, 0));
  return iso(new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth(), Math.min(d.getUTCDate(), last.getUTCDate()))));
}
const monthEnd = (s: string) => addDays(addMonths(s.slice(0, 8) + '01', 1), -1);

const MONTHS: Partial<Record<Grain, number>> = { month: 1, quarter: 3, year: 12 };

export function bucketStart(s: string, grain: Grain): string {
  const d = parse(s);
  if (grain === 'day') return iso(d);
  if (grain === 'week') return addDays(s, -((d.getUTCDay() + 6) % 7)); // Monday, as in date_trunc('week')
  if (grain === 'month') return s.slice(0, 8) + '01';
  if (grain === 'quarter') return iso(new Date(Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / 3) * 3, 1)));
  return s.slice(0, 5) + '01-01';
}
export function bucketEnd(start: string, grain: Grain): string {
  if (grain === 'day') return start;
  if (grain === 'week') return addDays(start, 6);
  return addDays(addMonths(start, MONTHS[grain]!), -1);
}

/** Comparison span for a whole range, or null when nothing of the range has elapsed yet. */
export function comparisonSpan(start: string, end: string, mode: CompareMode, today?: string): Span | null {
  const to = today ? minDay(end, today) : end;
  if (to < start) return null;
  const aligned = isMonthStart(start);
  let back = 12;
  if (mode === 'previous_period') {
    if (!aligned) return { start: addDays(start, -(daysBetween(start, to) + 1)), end: addDays(start, -1) };
    back = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7)) + 1;
  }
  const e = addMonths(to, -back);
  return { start: addMonths(start, -back), end: aligned && isMonthEnd(to) ? monthEnd(e) : e };
}

/** Comparison span of every bucket in a trend. */
export function comparisonBuckets(start: string, end: string, grain: Grain, mode: CompareMode, today?: string): Bucket[] {
  const to = today ? minDay(end, today) : end;
  const out: Bucket[] = [];
  const months = MONTHS[grain];
  const move = (s: string) => {
    if (mode === 'previous_year' && grain !== 'week') return addMonths(s, -12);
    if (months) return addMonths(s, -months);
    return addDays(s, mode === 'previous_year' ? -364 : grain === 'week' ? -7 : -1);
  };
  for (let b = bucketStart(start, grain); b <= to; b = addDays(bucketEnd(b, grain), 1)) {
    if (grain === 'day' && mode === 'previous_year' && b.slice(5) === '02-29') continue; // no such day last year
    const be = bucketEnd(b, grain), key = move(b), keyEnd = bucketEnd(key, grain);
    const from = b < start ? start : b, until = minDay(be, to);
    // a day the shorter month does not have clamps to its last day, so a partial bucket never spills over
    out.push({ current: b, key, start: from === b ? key : minDay(move(from), keyEnd), end: until === be ? keyEnd : minDay(move(until), keyEnd) });
  }
  return out;
}

/** Joins adjacent or overlapping spans so the SQL filter stays short. */
export function mergeSpans(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const s of [...spans].sort((a, b) => a.start.localeCompare(b.start))) {
    const last = out[out.length - 1];
    if (last && s.start <= addDays(last.end, 1)) { if (s.end > last.end) last.end = s.end; }
    else out.push({ start: s.start, end: s.end });
  }
  return out;
}
