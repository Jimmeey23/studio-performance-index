/**
 * Executive Performance Review — a live, studio-level performance review built on
 * the same semantic engine as the executive report, recomposed into review
 * sections. Every number is computed; the AI writes commentary section by section
 * and each section's commentary is stored once, so re-opening a review never
 * re-spends tokens unless the reader explicitly asks for a section to be rewritten.
 */
import crypto from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { config } from '../config.js';
import { MODELS, fallbackOrder, type Tier } from '../ai/router.js';
import { isNotFound, markMissing } from '../ai/models.js';
import { verifyNarrative } from '../ai/verify.js';
import { runMetricsQuery } from '../semantic/engine.js';
import { log } from '../util/log.js';
import { sectionTakeaways, integrityChecks, type Verdict, type Takeaway, type RuleRec, type IntegrityCheck, type Measure } from './takeaways.js';
import { warehouse } from '../warehouse/db.js';
import { buildReport, fmtVal, fmtChg, type Kpi, type Report, type ReportChart, type ReportSection, type ReportTable } from './build.js';

export const ReviewRequestSchema = z.object({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  locations: z.array(z.string()).default([]),
  tier: z.enum(['fast', 'balanced', 'deep']).optional(),
});
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export const REVIEW_SECTIONS = [
  { id: 'sales', title: 'Sales', icon: 'IndianRupee', lead: 'Cash collected, pricing, product mix, associates and payment behaviour.' },
  { id: 'attendance', title: 'Attendance, Bookings & Cancellations Index', icon: 'Activity', lead: 'How clients book, show up, visit and cancel — rolled into one attendance health index.' },
  { id: 'funnel', title: 'Funnel Health', icon: 'Filter', lead: 'Leads to trials to paying members — volume, quality, speed and where the funnel leaks.' },
  { id: 'classes', title: 'Class Performance', icon: 'CalendarRange', lead: 'Schedule productivity — fill, class size, empty classes, the best and weakest slots.' },
  { id: 'trainers', title: 'Trainer Performance', icon: 'GraduationCap', lead: 'Draw, fill, consistency, yield and newcomer conversion by trainer.' },
  { id: 'formats', title: 'Format Comparison', icon: 'Shapes', lead: 'Barre vs powerCycle vs Strength Lab — demand, fill, yield and cross-over.' },
  { id: 'churn', title: 'Churn & Lapsed Members', icon: 'UserMinus', lead: 'Recurring memberships ending — renewals, lapses and the value at stake.' },
] as const;
export type ReviewSectionId = typeof REVIEW_SECTIONS[number]['id'];

export interface ReviewList { id: string; title: string; metric: string; format: string; dimension: string; top: { name: string; value: number | null; sub?: string }[]; bottom: { name: string; value: number | null; sub?: string }[] }
export interface ReviewSection {
  id: ReviewSectionId; title: string; icon: string; lead: string; kicker: string;
  kpis: Kpi[]; charts: ReportChart[]; tables: ReportTable[];
  funnels?: { title: string; steps: { label: string; value: number | null }[] }[];
  heatmap?: NonNullable<ReportSection['visuals']>['heatmap'];
  formats?: NonNullable<ReportSection['visuals']>['formats'];
  spotlight?: NonNullable<ReportSection['visuals']>['spotlight'];
  index?: { value: number | null; parts: { label: string; value: number | null; weight: number }[]; note: string };
  /** rule-based notes per chart / table id — always present; AI notes replace them */
  notes: Record<string, string>;
  ruleFindings: string[];
  /** computed conclusions: verdict, drivers, structural vs seasonal, risks, caveats and actions */
  verdict?: Verdict; takeaways?: Takeaway[]; ruleActions?: RuleRec[];
}
export interface ReviewGlance { cards: Kpi[]; tables: ReportTable[]; charts: ReportChart[]; lists: ReviewList[]; notes: Record<string, string> }
export interface Review {
  id: string; generatedAt: string; request: ReviewRequest; period: Report['period']; scope: string;
  cover: { photo: number; headlineKpis: Kpi[] };
  glance: ReviewGlance; sections: ReviewSection[]; scorecard: Kpi[]; studios?: ReportTable;
  /** warehouse data version the numbers were computed on; a mismatch means the review is stale */
  dataVersion?: string;
  /** last date with recorded sales / class check-ins in the scope */
  dataThrough?: { sales: string | null; classes: string | null };
  /** cross-source reconciliation: the same quantity measured from two exports */
  integrity?: IntegrityCheck[];
  /** data-quality warnings that change how the numbers should be read */
  caveats?: string[];
}

/* ── AI commentary (stored per part) ── */
export interface ReviewSectionAI { headline: string; summary: string; takeaways?: string[]; verdict?: Verdict; verification?: { checked: number; unmatched: string[] }; insights: string[]; findings: string[]; recommendations: { title: string; detail: string; owner: string; priority: 'high' | 'medium' | 'low' }[]; notes: Record<string, string>; model?: string; source: 'ai' | 'rules'; at: string }
export interface ReviewGlanceAI { headline: string; tagline: string; summary: string; takeaways?: string[]; verification?: { checked: number; unmatched: string[] }; insights: string[]; highlights: { section: string; text: string }[]; watch: string[]; notes: Record<string, string>; model?: string; source: 'ai' | 'rules'; at: string }
export interface ReviewAI { glance?: ReviewGlanceAI; sections: Record<string, ReviewSectionAI>; verification?: { checked: number; unmatched: string[] } }

const cache = new Map<string, { review: Review; report: Report }>();
export const getReview = (id: string) => cache.get(id);

const pickK = (ks: Kpi[], ids: string[]) => ids.map((id) => ks.find((k) => k.id === id)).filter((k): k is Kpi => !!k);
const sec = (r: Report, id: string) => r.sections.find((s) => s.id === id);
const tbl = (s: ReportSection | undefined, re: RegExp) => s?.tables.find((t) => re.test(t.title));

/* ── rule-based notes: every chart and table carries a sentence of reading ── */
function chartNote(c: ReportChart): string {
  const r = c.result;
  const m = r.columns.find((x) => x.kind === 'metric' && (!c.y?.length || c.y.includes(x.key)));
  const dim = r.columns.find((x) => x.kind === 'period') ?? r.columns.find((x) => x.kind === 'dimension' && x.key !== c.seriesBy);
  if (!m || !dim || !r.rows.length) return '';
  const by = new Map<string, number>();
  for (const row of r.rows) { const v = Number(row[m.key]); if (!isFinite(v)) continue; const k = String(row[dim.key] ?? '—'); by.set(k, (c.seriesBy && m.format !== 'percent' ? by.get(k) ?? 0 : 0) + v); }
  const pts = [...by.entries()]; if (pts.length < 2) return '';
  const f = m.format ?? 'number';
  const hi = pts.reduce((a, b) => (b[1] > a[1] ? b : a)), lo = pts.reduce((a, b) => (b[1] < a[1] ? b : a));
  if (dim.kind === 'period') {
    const last = pts[pts.length - 1], first = pts[0];
    const ch = first[1] ? (last[1] - first[1]) / Math.abs(first[1]) : null;
    return `${m.label} ended the window at ${fmtVal(last[1], f)}${ch !== null && f !== 'percent' ? ` (${ch >= 0 ? '+' : ''}${(ch * 100).toFixed(0)}% over ${pts.length} months)` : ''}; peak ${fmtVal(hi[1], f)} in ${hi[0].slice(0, 7)}, low ${fmtVal(lo[1], f)} in ${lo[0].slice(0, 7)}.`;
  }
  const tot = pts.reduce((a, b) => a + b[1], 0);
  return `${hi[0]} leads ${m.label.toLowerCase()} at ${fmtVal(hi[1], f)}${f !== 'percent' && tot ? ` (${((hi[1] / tot) * 100).toFixed(0)}% of the total)` : ''}; ${lo[0]} is lowest at ${fmtVal(lo[1], f)}.`;
}
function tableNote(t: ReportTable): string {
  const r = t.result as ReportTable['result'] & { columns: { key: string; label: string; kind: string; format?: string }[]; rows: Record<string, unknown>[] };
  const dim = r.columns?.find((x) => x.kind === 'dimension');
  const m = r.columns?.find((x) => x.kind === 'metric');
  if (!dim || !m || !r.rows?.length) return '';
  const rows = r.rows.filter((x) => isFinite(Number(x[m.key])));
  if (!rows.length) return '';
  const top = rows[0], bot = rows[rows.length - 1];
  const chg = r.columns.find((x) => x.kind === 'change' && x.key.startsWith(m.key));
  const mover = chg ? [...rows].filter((x) => x[chg.key] !== null && x[chg.key] !== undefined).sort((a, b) => Math.abs(Number(b[chg.key])) - Math.abs(Number(a[chg.key])))[0] : undefined;
  return `${String(top[dim.key])} tops ${m.label.toLowerCase()} at ${fmtVal(Number(top[m.key]), m.format ?? 'number')}${rows.length > 2 ? `, ${String(bot[dim.key])} trails at ${fmtVal(Number(bot[m.key]), m.format ?? 'number')}` : ''}.${mover ? ` Biggest mover: ${String(mover[dim.key])} (${(Number(mover[chg!.key]) * 100).toFixed(1)}${/pp/.test(chg!.label) ? 'pp' : '%'} vs previous period).` : ''}`;
}
const notesFor = (charts: ReportChart[], tables: ReportTable[]) => Object.fromEntries([...charts.map((c) => [c.id, chartNote(c)]), ...tables.map((t) => [t.id, tableNote(t)])].filter(([, v]) => v));
function kpiFindings(ks: Kpi[], P: Report['period']) {
  return [...ks].filter((k) => k.chg !== null && k.higherIsBetter !== undefined).sort((a, b) => Math.abs(b.chg!) - Math.abs(a.chg!)).slice(0, 4)
    .map((k) => `${k.label} ${fmtVal(k.value, k.format)} — ${fmtChg(k)} vs ${P.prevLabel}, ${fmtChg(k, 'chgLy')} vs ${P.lyLabel}${(k.chg! > 0) === k.higherIsBetter ? '' : ' (needs attention)'}.`);
}
function listFrom(t: ReportTable | undefined, title: string, sub?: string): ReviewList | null {
  if (!t) return null;
  const r = t.result as unknown as { columns: { key: string; label: string; kind: string; format?: string }[]; rows: Record<string, unknown>[] };
  const dim = r.columns.find((x) => x.kind === 'dimension'); const m = r.columns.find((x) => x.kind === 'metric');
  if (!dim || !m) return null;
  const s = r.columns.find((x) => x.key === sub);
  const rows = r.rows.filter((x) => isFinite(Number(x[m.key]))).map((x) => ({ name: String(x[dim.key]), value: Number(x[m.key]), sub: s ? `${s.label} ${fmtVal(Number(x[s.key]), s.format ?? 'number')}` : undefined }));
  if (rows.length < 2) return null;
  const sorted = [...rows].sort((a, b) => b.value - a.value);
  return { id: t.id, title, metric: m.label, format: m.format ?? 'number', dimension: dim.label, top: sorted.slice(0, 5), bottom: sorted.slice(-5).reverse() };
}

async function trainerCharts(req: ReviewRequest): Promise<ReportChart[]> {
  const f = req.locations.length ? [{ dimension: 'location', op: 'in' as const, values: req.locations }] : [];
  const out: ReportChart[] = [];
  try {
    const a = await runMetricsQuery({ metrics: ['class_checkins'], dimensions: ['teacher'], start: req.start, end: req.end, filters: [...f, { dimension: 'teacher', op: 'not_in', values: ['(blank)'] }], sort: { by: 'class_checkins', dir: 'desc' }, limit: 12 });
    a.title = 'Check-ins by trainer'; out.push({ id: `rc${crypto.randomUUID().slice(0, 6)}`, title: a.title, chart: 'horizontal_bar', result: a });
    const b = await runMetricsQuery({ metrics: ['class_average', 'fill_rate'], dimensions: ['teacher'], start: req.start, end: req.end, filters: [...f, { dimension: 'teacher', op: 'not_in', values: ['(blank)'] }], sort: { by: 'class_average', dir: 'desc' }, limit: 12 });
    b.title = 'Class average by trainer'; out.push({ id: `rc${crypto.randomUUID().slice(0, 6)}`, title: b.title, chart: 'bar', y: ['class_average'], result: b });
  } catch (e) { log.warn({ err: (e as Error).message }, 'review trainer charts failed'); }
  return out;
}

/** Reconciles measures that exist in two exports and checks the data actually covers the period. */
async function integrityFor(req: ReviewRequest, P: Report['period']): Promise<{ integrity: IntegrityCheck[]; dataThrough: Review['dataThrough']; caveats: string[] }> {
  const f = req.locations.length ? [{ dimension: 'location', op: 'in' as const, values: req.locations }] : [];
  const m: Record<string, Measure> = {};
  const caveats: string[] = [];
  const grab = async (metrics: string[]) => {
    try {
      const r = await runMetricsQuery({ metrics, start: req.start, end: req.end, filters: f });
      for (const c of r.columns) if (c.kind === 'metric') m[c.key] = { label: c.label, format: c.format ?? 'number', value: r.rows[0]?.[c.key] == null ? null : Number(r.rows[0][c.key]) };
    } catch (e) { log.warn({ err: (e as Error).message }, 'review integrity query failed'); }
  };
  await grab(['visits', 'show_up_rate', 'late_cancel_rate']);
  await grab(['class_checkins', 'class_show_up_rate', 'class_late_cancel_rate']);
  const integrity = integrityChecks(m);
  let dataThrough: Review['dataThrough'] = { sales: null, classes: null };
  try {
    const db = await warehouse();
    const loc = req.locations.length ? ` and location in (${req.locations.map(() => '?').join(', ')})` : '';
    const a = await db.one<{ d: string | null }>(`select max(payment_ts)::date::varchar d from fct_sales where payment_ts::date between ?::date and ?::date${loc}`, [req.start, req.end, ...req.locations]);
    const b = await db.one<{ d: string | null }>(`select max(session_ts)::date::varchar d from fct_sessions where checked_in > 0 and session_ts::date between ?::date and ?::date${loc}`, [req.start, req.end, ...req.locations]);
    dataThrough = { sales: a?.d ?? null, classes: b?.d ?? null };
  } catch (e) { log.warn({ err: (e as Error).message }, 'review data-through query failed'); }
  const lag = (d: string | null) => (d ? Math.round((new Date(req.end + 'T00:00:00Z').getTime() - new Date(d + 'T00:00:00Z').getTime()) / 864e5) : null);
  for (const [what, d] of [['Sales', dataThrough.sales], ['Class attendance', dataThrough.classes]] as const) {
    const g = lag(d);
    if (d === null) caveats.push(`${what}: no records found for ${P.label} in this scope — figures for it are missing, not zero.`);
    else if (g !== null && g > 3) caveats.push(`${what} data runs only to ${d}, ${g} days before the period ends — this period is incomplete, so volumes are understated against full comparison periods.`);
  }
  for (const c of integrity.filter((x) => !x.ok)) caveats.push(`${c.label} differs between sources: ${c.a.label} ${fmtVal(c.a.value, c.format)} vs ${c.b.label} ${fmtVal(c.b.value, c.format)}. ${c.note}`);
  return { integrity, dataThrough, caveats };
}

export async function buildReview(raw: unknown): Promise<Review> {
  const req = ReviewRequestSchema.parse(raw);
  const multi = req.locations.length !== 1;
  const report = await buildReport({ start: req.start, end: req.end, locations: req.locations, kind: 'custom', depth: 'detailed', audience: 'leadership', title: 'Executive Performance Review',
    topics: ['sales', 'new_clients', 'leads', 'trainers', 'classes', 'formats', 'churn', 'late', ...(multi ? ['studios'] : [])] });
  const P = report.period;
  const S = { sales: sec(report, 'sales'), nc: sec(report, 'new_clients'), leads: sec(report, 'leads'), tr: sec(report, 'trainers'), cl: sec(report, 'classes'), fm: sec(report, 'formats'), ch: sec(report, 'churn'), late: sec(report, 'late'), st: sec(report, 'studios') };
  const sections: ReviewSection[] = [];
  let n = 0;
  // every KPI computed anywhere in the report, so drivers can draw on measures outside the section
  const allK = new Map<string, Kpi>();
  for (const k of [...report.scorecard, ...report.headline, ...report.sections.flatMap((x) => [...x.kpis, ...(x.visuals?.formats ? [] : [])])]) if (!allK.has(k.id)) allK.set(k.id, k);
  const push = (id: ReviewSectionId, x: Omit<ReviewSection, 'id' | 'title' | 'icon' | 'lead' | 'kicker' | 'notes' | 'ruleFindings'>, extraFind: string[] = []) => {
    const meta = REVIEW_SECTIONS.find((m) => m.id === id)!;
    const t = sectionTakeaways(id, x.kpis, allK, x.tables, P);
    sections.push({ ...meta, kicker: `Section ${String(++n).padStart(2, '0')}`, ...x, notes: notesFor(x.charts, x.tables), ruleFindings: [...kpiFindings(x.kpis, P), ...extraFind].slice(0, 6), verdict: t.verdict, takeaways: t.takeaways, ruleActions: t.actions });
  };

  if (S.sales) push('sales', { kpis: S.sales.kpis, charts: S.sales.charts, tables: S.sales.tables }, S.sales.insights);

  // attendance index: show-up, booking fill and (1 − late-cancel rate), weighted
  const attK = [...(S.cl?.kpis ?? []), ...(S.late?.kpis ?? [])];
  const kv = (id: string) => attK.find((k) => k.id === id)?.value ?? null;
  const parts = [{ label: 'Show-up rate', value: kv('class_show_up_rate'), weight: 0.4 }, { label: 'Booking fill', value: kv('booking_fill_rate'), weight: 0.3 }, { label: 'Kept bookings (1 − late cancels)', value: kv('late_cancel_rate') === null ? null : 1 - kv('late_cancel_rate')!, weight: 0.3 }];
  const okParts = parts.filter((p) => p.value !== null);
  const idx = okParts.length ? (okParts.reduce((a, p) => a + p.value! * p.weight, 0) / okParts.reduce((a, p) => a + p.weight, 0)) * 100 : null;
  push('attendance', {
    kpis: pickK(attK, ['visits', 'visits_per_client', 'class_checkins', 'paying_visiting_clients', 'bookings', 'class_show_up_rate', 'booking_fill_rate', 'late_cancellations', 'late_cancel_rate', 'late_cancel_clients', 'avg_notice_hours', 'late_cancel_penalties']),
    charts: [...(S.cl?.charts.slice(1, 2) ?? []), ...(S.late?.charts ?? [])],
    tables: [...(S.cl ? [tbl(S.cl, /Weekday vs weekend/)].filter(Boolean) as ReportTable[] : []), ...(S.late?.tables ?? [])],
    index: { value: idx, parts, note: 'Attendance index = 40% show-up rate + 30% booking fill + 30% bookings kept (not late-cancelled), on a 0–100 scale.' },
  });

  push('funnel', {
    kpis: [...pickK(S.leads?.kpis ?? [], ['leads', 'lead_to_trial_rate', 'lead_conversion_rate', 'cost_per_lead']), ...pickK(S.nc?.kpis ?? [], ['new_clients', 'second_visit_rate', 'conversion_rate', 'retention_rate', 'avg_days_to_convert', 'new_client_avg_ltv'])],
    charts: [...(S.leads?.charts ?? []), ...(S.nc?.charts ?? [])],
    tables: [...(S.leads?.tables.slice(0, 2) ?? []), ...(S.nc?.tables.slice(0, 2) ?? [])],
    funnels: [S.leads?.visuals?.funnel && { title: 'Lead funnel', steps: S.leads.visuals.funnel }, S.nc?.visuals?.funnel && { title: 'Newcomer journey', steps: S.nc.visuals.funnel }].filter(Boolean) as ReviewSection['funnels'],
  }, [...(S.leads?.insights ?? []), ...(S.nc?.insights ?? [])]);

  if (S.cl) push('classes', { kpis: pickK(S.cl.kpis, ['classes', 'fill_rate', 'class_average', 'sold_out_rate', 'empty_class_rate', 'visiting_clients']), charts: S.cl.charts.slice(0, 1), tables: S.cl.tables.filter((t) => !/Weekday vs weekend/.test(t.title)), heatmap: S.cl.visuals?.heatmap }, S.cl.insights);
  if (S.tr) { const tc = await trainerCharts(req); push('trainers', { kpis: S.tr.kpis, charts: tc, tables: S.tr.tables, spotlight: S.tr.visuals?.spotlight }, S.tr.insights); }
  if (S.fm) push('formats', { kpis: S.fm.kpis, charts: S.fm.charts, tables: S.fm.tables, formats: S.fm.visuals?.formats }, S.fm.insights);
  if (S.ch) push('churn', { kpis: S.ch.kpis, charts: S.ch.charts, tables: S.ch.tables }, S.ch.insights);

  // at a glance: 8 cards, 4 tables, top / bottom lists, 3 charts
  const glTables = [S.st?.tables[0] ?? tbl(S.sales, /Product families/), tbl(S.leads, /Lead sources/), tbl(S.cl, /Strongest recurring/), tbl(S.tr, /leaderboard/)].filter(Boolean) as ReportTable[];
  const glCharts = [S.sales?.charts[0], S.nc?.charts[0], S.fm?.charts[0]].filter(Boolean) as ReportChart[];
  const lists = [
    listFrom(tbl(S.tr, /leaderboard/), 'Trainers', 'class_average'), listFrom(S.cl ? { ...tbl(S.cl, /Strongest recurring/)!, result: { ...tbl(S.cl, /Strongest recurring/)!.result, rows: [...(tbl(S.cl, /Strongest recurring/)?.result.rows ?? []), ...(tbl(S.cl, /Weakest recurring/)?.result.rows ?? [])] } } as ReportTable : undefined, 'Classes', 'class_average'),
    listFrom(tbl(S.sales, /Top products/), 'Products', 'units_sold'), listFrom(tbl(S.leads, /Lead sources/), 'Lead sources', 'lead_conversion_rate'),
    listFrom(tbl(S.ch, /By membership/), 'Memberships at risk', 'churn_rate'),
  ].filter(Boolean) as ReviewList[];
  // de-duplicate class rows merged from strongest + weakest
  for (const l of lists) { const seen = new Set<string>(); l.top = l.top.filter((x) => !seen.has(x.name) && seen.add(x.name)); const s2 = new Set<string>(); l.bottom = l.bottom.filter((x) => !s2.has(x.name) && s2.add(x.name)); }
  const glance: ReviewGlance = { cards: report.headline.slice(0, 8), tables: glTables, charts: glCharts, lists, notes: notesFor(glCharts, glTables) };

  const { integrity, dataThrough, caveats } = await integrityFor(req, P);
  const id = `rv_${crypto.randomUUID().slice(0, 10)}`;
  const review: Review = { id, generatedAt: new Date().toISOString(), dataVersion: report.dataVersion, dataThrough, integrity, caveats, request: req, period: P, scope: report.scope, cover: { photo: Math.floor(Math.random() * 9), headlineKpis: report.headline.slice(0, 4) }, glance, sections, scorecard: report.scorecard, studios: report.studios ?? S.st?.tables[0] };
  cache.set(id, { review, report });
  if (cache.size > 30) cache.delete(cache.keys().next().value!);
  return review;
}

/* ── AI ── */
function kLine(k: Kpi, P: Report['period']) {
  return `${k.label} [${k.id}]: ${fmtVal(k.value, k.format)} | ${P.prevLabel} ${fmtVal(k.prev, k.format)} (${fmtChg(k)}) | ${P.ytdLabel} ${fmtVal(k.ytd, k.format)} (${fmtChg(k, 'chgYtd')}) | ${P.lyLabel} ${fmtVal(k.ly, k.format)} (${fmtChg(k, 'chgLy')})${k.higherIsBetter === false ? ' [lower is better]' : ''}`;
}
function tLines(t: ReportTable) {
  const r = t.result as unknown as { columns: { key: string; label: string; kind: string; format?: string }[]; rows: Record<string, unknown>[] };
  const cols = r.columns.filter((c) => ['dimension', 'metric', 'change'].includes(c.kind));
  return r.rows.slice(0, 12).map((row) => cols.map((c) => c.kind === 'dimension' ? String(row[c.key] ?? '(blank)') : c.kind === 'change' ? `${c.label} ${row[c.key] == null ? 'n/a' : (Number(row[c.key]) * 100).toFixed(1) + (/pp/.test(c.label) ? 'pp' : '%')}` : `${c.label} ${fmtVal(Number(row[c.key]), c.format ?? 'number')}`).join(', ')).join(' || ');
}
function cLines(c: ReportChart) {
  const r = c.result; const m = r.columns.filter((x) => x.kind === 'metric'); const dims = r.columns.filter((x) => x.kind === 'period' || x.kind === 'dimension');
  return r.rows.slice(0, 40).map((row) => `${dims.map((d) => String(row[d.key]).slice(0, 24)).join('/')}: ${m.map((x) => `${x.label} ${fmtVal(Number(row[x.key]), x.format ?? 'number')}`).join(', ')}`).join('; ');
}
function sectionDigest(rv: Review, s: ReviewSection) {
  const P = rv.period; const L: string[] = [`STUDIO REVIEW: ${rv.scope} — ${P.label} (${P.start} to ${P.end}). Baselines: ${P.prevLabel}; ${P.ytdLabel}; ${P.lyLabel}.`, `SECTION ${s.id} — ${s.title}`];
  s.kpis.forEach((k) => L.push('- ' + kLine(k, P)));
  if (s.index) L.push(`ATTENDANCE INDEX ${s.index.value === null ? 'n/a' : s.index.value.toFixed(1)} / 100 (${s.index.note}) — parts: ${s.index.parts.map((p) => `${p.label} ${fmtVal(p.value, 'percent')}`).join(', ')}`);
  s.funnels?.forEach((f) => L.push(`FUNNEL ${f.title}: ${f.steps.map((x) => `${x.label} ${x.value ?? 'n/a'}`).join(' → ')}`));
  s.spotlight?.forEach((t) => L.push(`TOP DRAW: ${t.name} avg ${fmtVal(t.avg, 'decimal')} over ${t.classes} classes, fill ${fmtVal(t.fill, 'percent')}`));
  s.formats?.forEach((f) => L.push(`FORMAT ${f.format}: ${f.kpis.map((k) => `${k.label} ${fmtVal(k.value, k.format)} (${fmtChg(k)})`).join('; ')}`));
  if (s.heatmap) { const cells = Object.entries(s.heatmap.cells).filter(([, c]) => c.classes >= 3 && c.fill !== null).sort((a, b) => (b[1].fill ?? 0) - (a[1].fill ?? 0)); L.push('BEST SLOTS: ' + cells.slice(0, 5).map(([k, c]) => `${k.replace('|', ' ')} ${fmtVal(c.fill, 'percent')}`).join('; ')); L.push('WEAKEST SLOTS: ' + cells.slice(-5).map(([k, c]) => `${k.replace('|', ' ')} ${fmtVal(c.fill, 'percent')}`).join('; ')); }
  s.charts.forEach((c) => L.push(`CHART ${c.id} "${c.title}": ${cLines(c)}`));
  s.tables.forEach((t) => L.push(`TABLE ${t.id} "${t.title}": ${tLines(t)}`));
  if (s.verdict) L.push(`\nANALYST PRE-READ (computed — your verdict must agree unless the data above clearly says otherwise): VERDICT ${s.verdict.label}. ${s.verdict.why}`);
  s.takeaways?.forEach((t) => L.push(`- [${t.kind}] ${t.text}`));
  rv.caveats?.forEach((c) => L.push(`DATA CAVEAT: ${c}`));
  return L.join('\n');
}
function glanceDigest(rv: Review) {
  const P = rv.period; const L: string[] = [`STUDIO REVIEW: ${rv.scope} — ${P.label}. Baselines: ${P.prevLabel}; ${P.ytdLabel}; ${P.lyLabel}.`, 'SCORECARD'];
  rv.scorecard.forEach((k) => L.push('- ' + kLine(k, P)));
  for (const s of rv.sections) {
    L.push(`\nSECTION ${s.id} — ${s.title}${s.verdict ? ` — VERDICT ${s.verdict.label}: ${s.verdict.why}` : ''}`);
    s.kpis.slice(0, 6).forEach((k) => L.push('- ' + kLine(k, P)));
    (s.takeaways ?? []).slice(0, 3).forEach((t) => L.push(`  TAKEAWAY [${t.kind}] ${t.text}`));
  }
  rv.caveats?.forEach((c) => L.push(`DATA CAVEAT: ${c}`));
  rv.glance.tables.forEach((t) => L.push(`TABLE ${t.id} "${t.title}": ${tLines(t)}`));
  rv.glance.charts.forEach((c) => L.push(`CHART ${c.id} "${c.title}": ${cLines(c)}`));
  if (rv.studios) L.push(`STUDIOS: ${tLines(rv.studios)}`);
  return L.join('\n');
}
const notesSchema = (ids: string[]) => ({ type: 'object', description: 'One insightful note (30–55 words) per chart/table id: what it shows, why it matters, what to do.', properties: Object.fromEntries(ids.map((id) => [id, { type: 'string' }])), required: ids });
const recSchema = { type: 'array', description: '3–5 recommendations, each naming who should act.', items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' }, owner: { type: 'string' }, priority: { type: 'string', enum: ['high', 'medium', 'low'] } }, required: ['title', 'detail', 'owner', 'priority'] } };
const SYSTEM = `You are the Chief Analytics Officer of Physique 57 India (premium barre, powerCycle and Strength Lab studios), writing a senior-management Executive Performance Review for a studio.
Your job is JUDGEMENT, not reporting. The reader can already see every number on the page; restating a number with its % change is worthless. Every sentence you write must answer "so what?": what it means for the business, why it happened, and what should be done.
Data integrity is paramount and outranks style:
- Use ONLY figures that appear in the digest, copied exactly as formatted. Never invent, round differently, add up or derive a new number unless you label it "~… (estimate)".
- If the digest has DATA CAVEATs (incomplete period, sources disagreeing, small samples), state them where they affect a conclusion and soften the conclusion accordingly. Never present a caveated number as solid.
- The ANALYST PRE-READ is computed from the data. Your verdict must agree with it; if you think it is wrong, explain why using digest figures.
- Read the three baselines together (previous period, current-year monthly average, same period last year): down vs last month but up vs last year = seasonal/timing, down on all three = structural.
- Separate volume from rate (e.g. revenue = transactions × ticket; check-ins = classes × attendance per class). Mind polarity ([lower is better]).
- If the evidence is too thin to conclude, say so plainly rather than guessing.
Name specific products, trainers, classes, slots, sources and memberships. Elegant, decisive British/Indian English for a CEO; no markdown, no emojis. Call the tool exactly once.`;

async function callTool<T>(tool: Anthropic.Tool, content: string, tier: Tier): Promise<{ out: T; model: string } | null> {
  if (!config.anthropicKey) return null;
  const client = new Anthropic({ apiKey: config.anthropicKey });
  let order = fallbackOrder(tier);
  while (order.length) {
    const model = MODELS[order[0]];
    try {
      const msg = await client.messages.stream({ model: model.id, max_tokens: 8000, system: SYSTEM, tools: [tool], tool_choice: { type: 'tool', name: tool.name }, messages: [{ role: 'user', content }] } as Anthropic.MessageStreamParams).finalMessage();
      const tu = msg.content.find((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use');
      if (!tu) throw new Error('no tool output');
      return { out: tu.input as T, model: model.label };
    } catch (e) {
      const m = (e as Error).message; log.warn({ model: model.id, err: m.slice(0, 200) }, 'review AI failed');
      if (isNotFound(m)) { if (markMissing(model.id, order[0])) continue; }
      order = order.slice(1);
    }
  }
  return null;
}
const strs = (x: unknown) => (Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : typeof x === 'string' ? x.split(/\n+/).filter(Boolean) : []);
const now = () => new Date().toISOString();

export function rulesSection(s: ReviewSection, caveats: string[] = []): ReviewSectionAI {
  const tk = (s.takeaways ?? []).map((t) => t.text);
  const lead = tk.find((_, i) => (s.takeaways ?? [])[i].kind !== 'caveat');
  const headline = s.verdict ? `${s.verdict.label}: ${lead ?? s.verdict.why}` : (s.ruleFindings[0] ?? s.lead);
  return { headline, summary: [s.verdict?.why, ...tk.slice(0, 3)].filter(Boolean).join(' '), takeaways: tk, verdict: s.verdict,
    insights: tk.length ? tk.slice(0, 4) : s.ruleFindings.slice(0, 3), findings: [...s.ruleFindings, ...caveats.slice(0, 1)], recommendations: s.ruleActions ?? [], notes: s.notes, source: 'rules', at: now() };
}
export function rulesGlance(rv: Review): ReviewGlanceAI {
  const P = rv.period; const rev = rv.scorecard.find((k) => k.id === 'revenue');
  const up = rv.sections.filter((s) => s.verdict?.tone === 'up').map((s) => s.title), down = rv.sections.filter((s) => s.verdict?.tone === 'down').map((s) => s.title);
  const first = (s: ReviewSection) => (s.takeaways ?? []).find((t) => t.kind !== 'caveat')?.text;
  return { headline: rev ? `${rv.scope}: ${fmtVal(rev.value, 'currency')} revenue in ${P.label}, ${fmtChg(rev)} vs ${P.prevLabel}${down.length ? ` — pressure in ${down.slice(0, 2).join(' and ').toLowerCase()}` : up.length ? ` — strength in ${up.slice(0, 2).join(' and ').toLowerCase()}` : ''}.` : `${rv.scope} — ${P.label}`, tagline: 'Executive Performance Review',
    summary: [up.length ? `Improving: ${up.join(', ')}.` : '', down.length ? `Under pressure: ${down.join(', ')}.` : '', ...rv.sections.map(first).filter(Boolean).slice(0, 3)].filter(Boolean).join(' '),
    takeaways: rv.sections.map((s) => s.verdict ? `${s.title} — ${s.verdict.label}. ${s.verdict.why}` : '').filter(Boolean),
    insights: rv.sections.flatMap((s) => (s.takeaways ?? []).filter((t) => t.kind === 'driver' || t.kind === 'trend').slice(0, 1).map((t) => t.text)),
    highlights: rv.sections.map((s) => ({ section: s.id, text: first(s) ?? s.verdict?.why ?? s.lead })),
    watch: [...(rv.caveats ?? []), ...rv.sections.flatMap((s) => (s.takeaways ?? []).filter((t) => t.kind === 'risk').map((t) => t.text))].slice(0, 5), notes: rv.glance.notes, source: 'rules', at: now() };
}

export async function writeSection(rv: Review, sid: string, tier: Tier = 'balanced'): Promise<ReviewSectionAI> {
  const s = rv.sections.find((x) => x.id === sid);
  if (!s) throw new Error('Unknown section');
  const ids = [...s.charts.map((c) => c.id), ...s.tables.map((t) => t.id)];
  const tool: Anthropic.Tool = { name: 'write_section', description: 'Write the commentary for one review section.', input_schema: { type: 'object', properties: {
    headline: { type: 'string', description: 'The CONCLUSION in one decisive sentence — a judgement (e.g. "Revenue growth is price-led and fragile: …"), not a restated metric.' },
    verdict: { type: 'string', enum: ['Improving', 'Under pressure', 'Mixed', 'Holding steady'], description: 'Overall verdict for this area; should match the pre-read.' },
    takeaways: { type: 'array', items: { type: 'string' }, description: '3 takeaways, each: the conclusion → the evidence (digest figures) → the implication. These are what a CEO remembers.' },
    summary: { type: 'string', description: '90–140 words: what happened, WHY (drivers: volume vs rate, mix, seasonality), whether it is structural or temporary, and what it means. Mention data caveats that weaken any conclusion.' },
    insights: { type: 'array', items: { type: 'string' }, description: '3–4 non-obvious insights: connections, outliers, inflections, concentration — each ending in its implication.' },
    findings: { type: 'array', items: { type: 'string' }, description: '4–6 evidence findings with numbers and named entities.' },
    recommendations: recSchema, notes: notesSchema(ids),
  }, required: ['headline', 'verdict', 'takeaways', 'summary', 'insights', 'findings', 'recommendations', 'notes'] } as Anthropic.Tool['input_schema'] };
  const res = await callTool<Partial<Omit<ReviewSectionAI, 'verdict'>> & { verdict?: string }>(tool, sectionDigest(rv, s), tier);
  const fb = rulesSection(s, rv.caveats);
  if (!res) return fb;
  const o = res.out;
  const notes = typeof o.notes === 'object' && o.notes ? Object.fromEntries(Object.entries(o.notes).filter(([k, v]) => ids.includes(k) && typeof v === 'string')) : {};
  const recs = (Array.isArray(o.recommendations) ? o.recommendations : []).filter((r) => r && r.title);
  const out: ReviewSectionAI = { headline: o.headline || fb.headline, summary: o.summary || fb.summary, takeaways: strs(o.takeaways).length ? strs(o.takeaways) : fb.takeaways,
    // the verdict tone stays computed; the AI may only re-word it within the same four labels
    verdict: s.verdict ? { ...s.verdict, label: typeof o.verdict === 'string' && o.verdict ? o.verdict : s.verdict.label } : undefined,
    insights: strs(o.insights), findings: strs(o.findings).length ? strs(o.findings) : fb.findings,
    recommendations: recs.length ? recs : fb.recommendations, notes: { ...s.notes, ...notes }, model: res.model, source: 'ai', at: now() };
  out.verification = verifyAgainst(s, [out.headline, out.summary, ...(out.takeaways ?? []), ...out.insights, ...out.findings, ...out.recommendations.map((r) => r.detail), ...Object.values(notes)].join('\n'));
  return out;
}
export async function writeGlance(rv: Review, tier: Tier = 'balanced'): Promise<ReviewGlanceAI> {
  const ids = [...rv.glance.charts.map((c) => c.id), ...rv.glance.tables.map((t) => t.id)];
  const secIds = rv.sections.map((s) => s.id);
  const tool: Anthropic.Tool = { name: 'write_glance', description: 'Write the cover headline and the At a glance page.', input_schema: { type: 'object', properties: {
    headline: { type: 'string', description: 'The review\'s main headline: one sentence, the single most important story with its number.' },
    tagline: { type: 'string', description: '4–8 words capturing the period\'s mood.' },
    takeaways: { type: 'array', items: { type: 'string' }, description: 'The 3–5 conclusions leadership must leave with — each a judgement plus its evidence and implication, prioritised by business impact. No bare numbers.' },
    summary: { type: 'string', description: '160–220 words in 2 short paragraphs (blank line between): the whole studio story across sales, attendance, funnel, classes, trainers, formats and churn.' },
    insights: { type: 'array', items: { type: 'string' }, description: '5–7 very useful, non-obvious insights connecting areas.' },
    highlights: { type: 'array', description: 'One key finding per section, in order.', items: { type: 'object', properties: { section: { type: 'string', enum: secIds }, text: { type: 'string' } }, required: ['section', 'text'] } },
    watch: { type: 'array', items: { type: 'string' }, description: '3–4 watch-outs.' }, notes: notesSchema(ids),
  }, required: ['headline', 'tagline', 'takeaways', 'summary', 'insights', 'highlights', 'watch', 'notes'] } as Anthropic.Tool['input_schema'] };
  const res = await callTool<Partial<ReviewGlanceAI>>(tool, glanceDigest(rv), tier);
  const fb = rulesGlance(rv);
  if (!res) return fb;
  const o = res.out;
  const out: ReviewGlanceAI = { headline: o.headline || fb.headline, tagline: o.tagline || fb.tagline, summary: o.summary || fb.summary, takeaways: strs(o.takeaways).length ? strs(o.takeaways) : fb.takeaways, insights: strs(o.insights).length ? strs(o.insights) : fb.insights,
    highlights: (Array.isArray(o.highlights) ? o.highlights : []).filter((h) => h && secIds.includes(h.section as ReviewSectionId)), watch: [...new Set([...(rv.caveats ?? []), ...strs(o.watch)])],
    notes: { ...rv.glance.notes, ...(typeof o.notes === 'object' && o.notes ? Object.fromEntries(Object.entries(o.notes).filter(([k, v]) => ids.includes(k) && typeof v === 'string')) : {}) }, model: res.model, source: 'ai', at: now() };
  out.verification = verifyAgainst(rv, [out.headline, out.summary, ...(out.takeaways ?? []), ...out.insights, ...out.highlights.map((h) => h.text), ...out.watch].join('\n'));
  return out;
}
/** Every figure in AI text must exist somewhere in the computed review data (KPIs, baselines, tables, charts). */
function verifyAgainst(data: unknown, text: string) {
  return verifyNarrative(text, [{ rows: [data] } as unknown as Report['results'][number]]);
}
export function verify(rv: Review, ai: ReviewAI) {
  const entry = cache.get(rv.id); if (!entry) return undefined;
  const text = [ai.glance?.headline, ai.glance?.summary, ...(ai.glance?.insights ?? []), ...Object.values(ai.sections).flatMap((s) => [s.headline, s.summary, ...s.findings])].filter(Boolean).join('\n');
  return verifyNarrative(text, entry.report.results);
}
export function remember(rv: Review) { if (!cache.has(rv.id)) cache.set(rv.id, { review: rv, report: { results: [] } as unknown as Report }); }
