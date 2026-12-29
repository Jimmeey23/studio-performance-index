/**
 * Narrative number verification: every figure the assistant writes must be
 * traceable to a computed result. Unmatched figures are reported to the UI so
 * nothing unverified is presented as fact.
 *
 * A figure matches when a computed value rounds to exactly what was written
 * ("16.2%" accepts 16.15–16.25%, not 16.3%); percentages are only compared with
 * percentages, amounts only with amounts, and an explicit + or − must have the
 * same sign. "~", "about", "nearly"… allow rounding to the last non-zero digit.
 */
import type { AnyResult } from '../analytics/analyses.js';

export interface Verification { checked: number; unmatched: string[] }
interface Token { raw: string; value: number; pct: boolean; step: number; sign: -1 | 0 | 1 }

const SCALE: Record<string, number> = { l: 1e5, lakh: 1e5, lakhs: 1e5, cr: 1e7, crore: 1e7, crores: 1e7, k: 1e3, m: 1e6, mn: 1e6, million: 1e6 };
const MONTH = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const FIGURE = /(₹\s?|rs\.?\s?)?(\d{1,3}(?:,\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)(?:\s?(%|percentage points?|per ?cent\b|pp\b|points?\b|lakhs?\b|crores?\b|cr\b|million\b|mn\b|[lkm]\b))?/gi;

/** The checkable figures in a text. Years, dates, times, durations of a rule ("60 days") and small counts (≤ 31) are not figures. */
export function figures(text: string): Token[] {
  const clean = text.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`[^`]*`/g, '').replace(/\d{4}-\d{2}(-\d{2})?/g, ' ').replace(/\d{1,2}:\d{2}/g, ' ').replace(/[−‒]/g, '-');
  const out: Token[] = [];
  for (const m of clean.matchAll(FIGURE)) {
    const unit = (m[3] ?? '').toLowerCase(), num = Number(m[2].replace(/,/g, '')), int = !m[2].includes('.');
    const before = clean.slice(Math.max(0, m.index - 16), m.index), after = clean.slice(m.index + m[0].length, m.index + m[0].length + 12);
    const pct = /^(%|p|per)/.test(unit);
    if (/[A-Za-z_]$/.test(before) || /^[A-Za-z_]/.test(after)) continue;                              // M1, r_12ab
    if (!m[1] && !unit && int) {
      if (num <= 31 || (num >= 1990 && num <= 2100 && !m[2].includes(','))) continue;
      if (/^[\s-]*(day|week|month|hour|minute|min)s?\b/i.test(after) && [45, 60, 90, 180, 365].includes(num)) continue;
      if (num === 57 && /(physique|barre)\s$/i.test(before)) continue;
      if (new RegExp(`^\\s(${MONTH})`, 'i').test(after)) continue;
    }
    if (pct && (num === 0 || num === 100)) continue;
    const scale = SCALE[unit] ?? 1;
    const dec = m[2].split('.')[1]?.length ?? 0;
    let step = scale * 10 ** -dec;
    if (/(~|about|around|nearly|almost|roughly|approx\.?|approximately|over|more than|under|just|some)\s*[₹+-]?\s*$/i.test(before + (m[1] ?? '')) && int) step = scale * 10 ** (m[2].replace(/,/g, '').match(/0*$/)![0].length);
    // "-" is a minus only when it does not join two figures or words (10-15%, week-12)
    const s = before.match(/(^|[^\w%])([+-])\s?$/)?.[2];
    out.push({ raw: `${s ?? ''}${m[0].trim()}`, value: num * scale, pct, step, sign: s === '+' ? 1 : s === '-' ? -1 : 0 });
  }
  return out;
}

const CHANGE_KEY = /(^|_)(chg|chgLy|chgYtd)$|^share_|_share$/;
const PCT_KEY = /pct|percent|rate|share/i;

/** Every number in the computed data, split into percentages (in points) and plain values. */
function pools(data: unknown[]) {
  const pct = new Set<number>(), num = new Set<number>();
  const add = (v: number, percent: boolean) => { if (isFinite(v)) (percent ? pct : num).add(percent ? v * 100 : v); };
  const visit = (v: unknown, key: string, formats: Map<string, string>, fmt?: string) => {
    if (typeof v === 'bigint') v = Number(v);
    if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)) v = Number(v);
    if (typeof v === 'number') {
      if (CHANGE_KEY.test(key)) return add(v, true);
      const f = fmt ?? formats.get(key) ?? formats.get(key.replace(/__(prev|ly|total)$/, ''));
      if (f && f !== 'text') return add(v, f === 'percent');
      add(v, false);                                        // format unknown: could be either
      if (Math.abs(v) <= 1.5) add(v, true); else if (PCT_KEY.test(key)) pct.add(v);
    } else if (typeof v === 'string') for (const t of figures(v)) (t.pct ? pct : num).add(t.sign ? t.sign * t.value : t.value);
    else if (Array.isArray(v)) for (const x of v) visit(x, key, formats, fmt);
    else if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      let fm = formats;
      if (Array.isArray(o.columns)) fm = new Map((o.columns as { key?: string; format?: string; kind?: string }[]).filter((c) => c?.key && c.format && c.kind !== 'change').map((c) => [c.key!, c.format!]));
      const own = typeof o.format === 'string' ? o.format : undefined;                 // a KPI card: its format covers its own figures
      for (const [k, x] of Object.entries(o)) {
        if (k === 'sql' || k === 'id' || k === 'spec' || k === 'checks') continue;
        visit(x, k, fm, own && ['value', 'prev', 'ytd', 'ly', 'series', 'compare', 'target', 'lo', 'hi', 'gap'].includes(k) ? own : undefined);
      }
      // the plain difference between a value and its comparison is stated as often as the % change
      for (const k of Object.keys(o)) if (k.endsWith('__prev')) {
        const base = k.slice(0, -6), a = Number(o[base]), b = Number(o[k]);
        if (o[base] !== null && o[k] !== null && isFinite(a) && isFinite(b)) add(a - b, fm.get(base) === 'percent');
      }
      if (own && typeof o.value === 'number') for (const k of ['prev', 'ly', 'ytd', 'compare']) if (typeof o[k] === 'number') add(o.value - (o[k] as number), own === 'percent');
    }
  };
  for (const d of data) visit(d, '', new Map());
  const sorted = (s: Set<number>) => Float64Array.from(s).sort();
  return { pct: sorted(pct), num: sorted(num) };
}
/** Is there a value within ±tol of x? */
function near(a: Float64Array, x: number, tol: number) {
  let lo = 0, hi = a.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (a[mid] < x - tol) lo = mid + 1; else hi = mid; }
  return lo < a.length && a[lo] <= x + tol;
}

/** @param given text whose figures may be repeated, e.g. a target in the user's own question */
export function verifyNarrative(text: string, results: (AnyResult | unknown)[], given = ''): Verification {
  const P = pools([...results, given]);
  const unmatched = new Set<string>();
  const toks = figures(text);
  for (const t of toks) {
    const pool = t.pct ? P.pct : P.num, tol = t.step * 0.5 + Math.max(1e-9, t.step * 0.01);
    const ok = (t.sign >= 0 && near(pool, t.value, tol)) || (t.sign <= 0 && near(pool, -t.value, tol));
    if (!ok) unmatched.add(t.raw);
  }
  return { checked: toks.length, unmatched: [...unmatched] };
}
