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
import { REVIEW_EFFORT, dropModel, isNotFound, noteThinkingError, reviewModels, thinkParams } from '../ai/models.js';
import { brandContext } from '../ai/brandBrain.js';
import { memberBehaviour, type Investigation } from './memberBehaviour.js';
import { verifyNarrative } from '../ai/verify.js';
import { runMetricsQuery } from '../semantic/engine.js';
import { metricById, modelById } from '../semantic/metrics.js';
import { ROLES, normaliseOwner } from './roles.js';
import { log } from '../util/log.js';
import { attendanceExtras, classExtras, formatComparison, funnelExtras, productList, retentionExtras, trainerScorecard } from './reviewExtras.js';
import { discountAnalysis } from '../analytics/discounts.js';
import { trainerChanges } from '../analytics/trainerChanges.js';
import { buildReport, fmtVal, onlyTime, fmtChg, PLAYBOOK, type Kpi, type Report, type ReportChart, type ReportSection, type ReportTable } from './build.js';
import { sectionTakeaways, judge, integrityChecks, type Verdict, type Takeaway, type RuleRec, type IntegrityCheck, type Measure } from './takeaways.js';
import { warehouse } from '../warehouse/db.js';

export const ReviewRequestSchema = z.object({
  start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  locations: z.array(z.string()).default([]),
  tier: z.enum(['fast', 'balanced', 'deep']).optional(),
});
export type ReviewRequest = z.infer<typeof ReviewRequestSchema>;

export const REVIEW_SECTIONS = [
  { id: 'sales', title: 'Revenue \& Commercial Performance', icon: 'IndianRupee', lead: 'Cash collected, pricing, product mix, associates and payment behaviour.' },
  { id: 'attendance', title: 'Client Engagement \& Attendance', icon: 'Activity', lead: 'How clients book, show up, visit and cancel — rolled into one attendance health index.' },
  { id: 'members', title: 'Member Behaviour', icon: 'Users', lead: 'New, occasional, regular, loyal and returning clients: how each group behaves, where clients move next, and what needs a closer look.' },
  { id: 'funnel', title: 'Client Acquisition \& Conversion', icon: 'Filter', lead: 'Leads to trials to paying members — volume, quality, speed and where the funnel leaks.' },
  { id: 'classes', title: 'Schedule \& Class Utilisation', icon: 'CalendarRange', lead: 'Schedule productivity — fill, class size, empty classes, the best and weakest slots.' },
  { id: 'trainers', title: 'Instructor Performance', icon: 'GraduationCap', lead: 'Draw, fill, consistency, yield and newcomer conversion by trainer.' },
  { id: 'formats', title: 'Format Portfolio \& Economics', icon: 'Shapes', lead: 'Barre vs powerCycle vs Strength Lab — demand, fill, yield and cross-over.' },
  { id: 'churn', title: 'Membership Retention \& Renewals', icon: 'UserMinus', lead: 'Recurring memberships ending — renewals, lapses and the value at stake.' },
] as const;
export type ReviewSectionId = typeof REVIEW_SECTIONS[number]['id'];

export interface ReviewList { id: string; title: string; metric: string; format: string; dimension: string; dimKey?: string; metricKey?: string; top: { name: string; value: number | null; sub?: string }[]; bottom: { name: string; value: number | null; sub?: string }[] }
export interface ReviewSection {
  id: ReviewSectionId; title: string; icon: string; lead: string; kicker: string;
  kpis: Kpi[]; charts: ReportChart[]; tables: ReportTable[];
  funnels?: { title: string; steps: { label: string; value: number | null }[] }[];
  heatmap?: NonNullable<ReportSection['visuals']>['heatmap'];
  formats?: NonNullable<ReportSection['visuals']>['formats'];
  spotlight?: NonNullable<ReportSection['visuals']>['spotlight'];
  discounts?: { verdict: string; kpis: { label: string; value: number | null; compare?: number | null; format: string }[] };
  index?: { value: number | null; parts: { label: string; value: number | null; weight: number }[]; note: string };
  /** rule-based notes per chart / table id — always present; AI notes replace them */
  notes: Record<string, string>;
  ruleFindings: string[];
  /** computed conclusions: verdict, drivers, trend across the baselines, risks, caveats and actions */
  verdict?: Verdict; takeaways?: Takeaway[]; ruleActions?: RuleRec[];
  /** unusual patterns the data cannot explain, each with what to check */
  investigate?: Investigation[];
}
export interface ReviewGlance { cards: Kpi[]; tables: ReportTable[]; charts: ReportChart[]; lists: ReviewList[]; notes: Record<string, string> }
export interface Review {
  id: string; generatedAt: string; request: ReviewRequest; period: Report['period']; scope: string;
  cover: { photo: number; headlineKpis: Kpi[] };
  glance: ReviewGlance; sections: ReviewSection[]; scorecard: Kpi[]; studios?: ReportTable;
  /** data-backed verdict for the executive brief: a conclusion per area and the decisions that follow from it */
  brief?: ReviewBrief;
  /** warehouse data version the numbers were computed on; a mismatch means the review is stale */
  dataVersion?: string;
  /** last date with recorded sales / class check-ins in the scope */
  dataThrough?: { sales: string | null; classes: string | null };
  /** cross-source reconciliation: the same quantity measured from two exports */
  integrity?: IntegrityCheck[];
  /** data-quality warnings that change how the numbers should be read */
  caveats?: string[];
}
export interface BriefConclusion { section: ReviewSectionId; area: string; status: 'on' | 'watch' | 'off'; text: string }
export interface BriefDecision { section: ReviewSectionId; area: string; priority: 'high' | 'medium'; decision: string; because: string; target: string; metric: string }
export interface ReviewBrief { conclusions: BriefConclusion[]; decisions: BriefDecision[] }

/* ── executive brief: states each area's verdict (takeaways.ts › judge) with its numbers, and what follows from it ── */
const kMove = (k: Kpi, P: Report['period']) => `${k.label} ${fmtVal(k.value, k.format)} (${fmtChg(k)} vs ${P.prevLabel}${k.chgLy !== null ? `, ${fmtChg(k, 'chgLy')} vs ${P.lyLabel}` : ''})`;
const worse = (k: Kpi, c: number | null) => c !== null && c !== 0 && k.higherIsBetter !== undefined && (c > 0) !== k.higherIsBetter && !onlyTime(k, c);
export function briefVerdict(sections: ReviewSection[], P: Report['period'], all?: Map<string, Kpi>): ReviewBrief {
  const index = all ?? new Map(sections.flatMap((s) => s.kpis).map((k) => [k.id, k]));
  const conclusions: BriefConclusion[] = []; const decisions: BriefDecision[] = [];
  for (const s of sections) {
    const { verdict: v, good, bad } = judge(s.id, s.kpis, index, P);
    const status: BriefConclusion['status'] = v.pending || v.tone === 'mixed' ? 'watch' : v.tone === 'down' ? 'off' : 'on';
    const list = (ks: Kpi[]) => ks.slice(0, 2).map((k) => kMove(k, P)).join('; ');
    const text = v.pending || v.tone === 'flat' ? `${v.label} — ${v.why}`
      : v.tone === 'down' ? `${v.label} — ${list(bad)}.${good.length ? ` Partly offset by ${list(good.slice(0, 1))}.` : ''}`
        : v.tone === 'mixed' ? `${v.label} — weaker: ${list(bad)}; stronger: ${list(good)}.`
          : `${v.label} — ${list(good)}.${bad.length ? ` Weak spot: ${list(bad.slice(0, 1))}.` : ''}`;
    conclusions.push({ section: s.id, area: s.title, status, text });
    for (const k of bad) {
      if (decisions.some((d) => d.metric === k.id)) continue;
      const play = PLAYBOOK[k.id] ?? (/late.?cancel/.test(k.id) ? PLAYBOOK.late_cancel_rate : /retention|renewal/.test(k.id) ? PLAYBOOK.second_visit_rate
        : `Name an owner for ${k.label.toLowerCase()} in ${s.title}: diagnose the driver in the full report and agree a recovery plan this week.`);
      const both = worse(k, k.chg) && worse(k, k.chgLy);
      const goal = worse(k, k.chg) ? k.prev : k.ly;
      decisions.push({ section: s.id, area: s.title, priority: v.tone === 'down' || both ? 'high' : 'medium', decision: play,
        because: `${kMove(k, P)}${both ? ' — worse on both comparisons' : ''}.`,
        target: goal !== null ? `${k.label} back to ${k.higherIsBetter ? '≥' : '≤'} ${fmtVal(goal, k.format)} next period` : `${k.label} moving the right way next period`, metric: k.id });
    }
  }
  decisions.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'high' ? -1 : 1));
  return { conclusions, decisions: decisions.slice(0, 8) };
}

/* ── AI commentary (stored per part) ── */
export interface ReviewSectionAI { title?: string; lead?: string; headline: string; summary: string; takeaways?: string[]; verdict?: Verdict; verification?: { checked: number; unmatched: string[] }; insights: string[]; findings: string[]; recommendations: { title: string; detail: string; owner: string; priority: 'high' | 'medium' | 'low'; timeline?: string; kpi?: string; impact?: string }[]; notes: Record<string, string>; model?: string; source: 'ai' | 'rules'; at: string;
  /** ids of the one or two visuals that carry the argument */
  show?: string[];
  investigate?: string[]; layout?: ReviewLayout; edited?: boolean }
export interface ReviewGlanceAI { headline: string; tagline: string; summary: string; takeaways?: string[]; verification?: { checked: number; unmatched: string[] }; insights: string[]; highlights: { section: string; text: string }[]; watch: string[]; notes: Record<string, string>; model?: string; source: 'ai' | 'rules'; at: string; layout?: ReviewLayout; edited?: boolean }
/** What an admin changed by hand in one part. Keys: `kpi:<id>`, `panel:<id>`, `area:<section>`, or a block name such as `summary`. */
export interface ReviewLayout { hidden?: string[]; panels?: string[]; kpis?: string[]; labels?: Record<string, string>; blocks?: Record<string, unknown>[] }
/** What an admin changed about the document as a whole. */
export interface ReviewDocEdits { photo?: number; labels?: Record<string, string>; hidden?: string[]; order?: string[]; custom?: { id: string; title: string }[]; edited?: boolean; at?: string }
export interface ReviewAI { doc?: ReviewDocEdits; glance?: ReviewGlanceAI; sections: Record<string, ReviewSectionAI>; extras?: { pins?: unknown[]; notes?: unknown[]; speaker?: Record<string, string>; ink?: unknown[] }; verification?: { checked: number; unmatched: string[] } }

const cache = new Map<string, { review: Review; report: Report }>();
export const getReview = (id: string) => cache.get(id);

/** Cost per CRM lead = paid ad spend ÷ the CRM leads shown beside it (the platform-reported CPL uses the ad
 *  platforms' own lead counts, which do not match the CRM, so it read as a contradiction next to 'Leads'). */
function crmCpl(ks: Kpi[]): Kpi[] {
  const sp = ks.find((k) => k.id === 'ad_spend'), ld = ks.find((k) => k.id === 'leads'); if (!sp || !ld) return [];
  const div = (a: number | null, b: number | null) => (!a || b === null || !b ? null : a / b); // no spend on record means no ad data, not a free lead
  const rel = (a: number | null, b: number | null) => (a === null || b === null || !b ? null : a / b - 1);
  const value = div(sp.value, ld.value), prev = div(sp.prev, ld.prev), ly = div(sp.ly, ld.ly);
  const ytd: number | null = null; // ad data starts part-way through the year, so a year-to-date ratio would mix unequal periods
  return [{ id: 'cost_per_crm_lead', label: 'Cost per lead (CRM)', format: 'currency', higherIsBetter: false, additive: false,
    description: 'Paid ad spend (Meta + Google, incl. a lead-share of city-wide campaigns) ÷ CRM leads in the period.',
    value, prev, chg: rel(value, prev), ly, chgLy: rel(value, ly), ytd, chgYtd: rel(value, ytd),
    series: sp.series.map((s, i) => div(s, ld.series[i] ?? null)) }];
}
const pickK = (ks: Kpi[], ids: string[]) => ids.map((id) => ks.find((k) => k.id === id)).filter((k): k is Kpi => !!k);
const sec = (r: Report, id: string) => r.sections.find((s) => s.id === id);
const tbl = (s: ReportSection | undefined, re: RegExp) => s?.tables.find((t) => re.test(t.title));

/* ── rule-based notes: every chart and table carries a sentence of reading ── */
function chartNote(c: ReportChart): string {
  if (c.seriesBy === 'period') return '';   // two periods side by side must not be added up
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
    .map((k) => `${k.label} ${fmtVal(k.value, k.format)} — ${fmtChg(k)} vs ${P.prevLabel}, ${fmtChg(k, 'chgLy')} vs ${P.lyLabel}${onlyTime(k, k.chg) ? ' (still settling)' : (k.chg! > 0) === k.higherIsBetter ? '' : ' (needs attention)'}.`);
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
  return { id: t.id, title, metric: m.label, format: m.format ?? 'number', dimension: dim.label, dimKey: dim.key, metricKey: m.key, top: sorted.slice(0, 5), bottom: sorted.slice(-5).reverse() };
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
  const [attX, funX, clsX, trSc, fmX, prods, disc, trCh, retX, mbX] = await Promise.all([attendanceExtras(req), funnelExtras(req), classExtras(req), trainerScorecard(req), formatComparison(req), productList(req),
    discountAnalysis(req).catch((e) => { log.warn({ err: (e as Error).message }, 'discount analysis failed'); return null; }),
    trainerChanges(req).catch((e) => { log.warn({ err: (e as Error).message }, 'trainer changes failed'); return null; }), retentionExtras(req),
    memberBehaviour(req, P).catch((e) => { log.warn({ err: (e as Error).message }, 'member behaviour failed'); return null; })]);
  const S = { sales: sec(report, 'sales'), nc: sec(report, 'new_clients'), leads: sec(report, 'leads'), tr: sec(report, 'trainers'), cl: sec(report, 'classes'), fm: sec(report, 'formats'), ch: sec(report, 'churn'), late: sec(report, 'late'), st: sec(report, 'studios') };
  const sections: ReviewSection[] = [];
  const SC = { kpis: report.scorecard };
  const POOL: Partial<Record<ReviewSectionId, ({ kpis: Kpi[] } | undefined)[]>> = {
    sales: [S.sales, SC], attendance: [S.cl, S.late, S.sales], funnel: [S.leads, S.nc], classes: [S.cl, S.late],
    trainers: [S.tr, S.cl], formats: [S.fm, S.cl], churn: [S.ch, S.nc],
  };
  let n = 0;
  // every KPI computed anywhere in the report, so drivers can draw on measures outside the section
  const kpiIndex = new Map<string, Kpi>();
  for (const k of [...report.scorecard, ...report.headline, ...report.sections.flatMap((x) => x.kpis)]) if (!kpiIndex.has(k.id)) kpiIndex.set(k.id, k);
  const push = (id: ReviewSectionId, x0: Omit<ReviewSection, 'id' | 'title' | 'icon' | 'lead' | 'kicker' | 'notes' | 'ruleFindings'>, extraFind: string[] = []) => {
    let x = x0;
    const meta = REVIEW_SECTIONS.find((m) => m.id === id)!;
    // related metrics from the same areas of the report: the page shows a few, an admin can add the rest
    const seen = new Set(x.kpis.map((k) => k.id));
    const extra = (POOL[id] ?? []).flatMap((p) => p?.kpis ?? []).filter((k) => k.value !== null && !seen.has(k.id) && seen.add(k.id));
    x = { ...x, kpis: [...x.kpis, ...extra].slice(0, Math.max(10, x.kpis.length)) };
    const t = sectionTakeaways(id, x.kpis, kpiIndex, x.tables, P);
    sections.push({ ...meta, kicker: `Section ${String(++n).padStart(2, '0')}`, ...x, notes: notesFor(x.charts, x.tables), ruleFindings: [...kpiFindings(x.kpis, P), ...extraFind].slice(0, 6), verdict: t.verdict, takeaways: t.takeaways, ruleActions: t.actions });
  };

  if (S.sales) push('sales', { kpis: S.sales.kpis, charts: S.sales.charts, tables: [...(disc?.tables ?? []) as unknown as ReportTable[], ...S.sales.tables], ...(disc ? { discounts: { verdict: disc.verdict, kpis: disc.kpis } } : {}) }, [...S.sales.insights, ...(disc ? [`Discounts: ${disc.verdict}.`] : [])]);

  // attendance index: show-up, booking fill and (1 − late-cancel rate), weighted
  const attK = [...(S.cl?.kpis ?? []), ...(S.late?.kpis ?? [])];
  const kv = (id: string) => attK.find((k) => k.id === id)?.value ?? null;
  const parts = [{ label: 'Show-up rate', value: kv('class_show_up_rate'), weight: 0.4 }, { label: 'Booking fill', value: kv('booking_fill_rate'), weight: 0.3 }, { label: 'Kept bookings (1 − late cancels)', value: kv('late_cancel_rate') === null ? null : 1 - kv('late_cancel_rate')!, weight: 0.3 }];
  const okParts = parts.filter((p) => p.value !== null);
  const idx = okParts.length ? (okParts.reduce((a, p) => a + p.value! * p.weight, 0) / okParts.reduce((a, p) => a + p.weight, 0)) * 100 : null;
  push('attendance', {
    kpis: pickK([...attK, ...(S.sales?.kpis ?? []), ...report.scorecard], ['visits', 'visiting_clients', 'visits_per_client', 'paying_visiting_clients', 'bookings', 'late_cancellations', 'late_cancel_rate', 'class_show_up_rate', 'classes', 'class_average', 'fill_rate', 'empty_classes']),
    charts: [...attX.charts, ...(S.late?.charts.slice(0, 1) ?? [])].slice(0, 3),
    tables: [...attX.tables, ...(S.late?.tables.slice(0, 1) ?? [])],
    index: { value: idx, parts, note: 'Attendance index = 40% show-up rate + 30% booking fill + 30% bookings kept (not late-cancelled), on a 0–100 scale.' },
  });

  if (mbX?.kpis.length) push('members', { kpis: mbX.kpis, charts: mbX.charts, tables: mbX.tables, investigate: mbX.investigate }, mbX.investigate.map((x) => x.finding));

  push('funnel', {
    kpis: [...pickK(S.leads?.kpis ?? [], ['leads', 'lead_to_trial_rate', 'lead_conversion_rate']), ...crmCpl(S.leads?.kpis ?? []), ...pickK(S.nc?.kpis ?? [], ['new_clients', 'second_visit_rate', 'conversion_rate', 'retention_rate', 'avg_days_to_convert', 'new_client_avg_ltv'])],
    charts: [S.leads?.charts[0], S.nc?.charts[0]].filter(Boolean).slice(0, 2) as ReportChart[],
    tables: funX.tables.length ? funX.tables : [...(S.leads?.tables.slice(0, 2) ?? []), ...(S.nc?.tables.slice(0, 2) ?? [])],
    funnels: [S.leads?.visuals?.funnel && { title: 'Lead funnel', steps: S.leads.visuals.funnel }, S.nc?.visuals?.funnel && { title: 'Newcomer journey', steps: S.nc.visuals.funnel }].filter(Boolean) as ReviewSection['funnels'],
  }, [...(S.leads?.insights ?? []), ...(S.nc?.insights ?? [])]);

  if (S.cl) push('classes', { kpis: pickK([...S.cl.kpis, ...report.scorecard], ['classes', 'class_average', 'fill_rate', 'empty_classes', 'empty_class_rate', 'sold_out_rate', 'booking_fill_rate', 'revenue_per_class']), charts: S.cl.charts.slice(0, 1), tables: [...(trCh ? [trCh as unknown as ReportTable] : []), ...(clsX.tables.length ? clsX.tables : S.cl.tables.filter((t) => !/Weekday vs weekend/.test(t.title)))], heatmap: S.cl.visuals?.heatmap }, S.cl.insights);
  if (S.tr) { const tc = await trainerCharts(req); push('trainers', { kpis: S.tr.kpis, charts: tc, tables: [...(trSc ? [trSc] : []), ...S.tr.tables.filter((t) => !trSc || !/leaderboard|scorecard/i.test(t.title))], spotlight: S.tr.visuals?.spotlight }, S.tr.insights); }
  if (S.fm) push('formats', { kpis: S.fm.kpis, charts: [...S.fm.charts.slice(0, 1), ...fmX.charts].slice(0, 2), tables: [...fmX.tables, ...S.fm.tables.slice(0, 2)], formats: S.fm.visuals?.formats }, S.fm.insights);
  if (S.ch) push('churn', { kpis: S.ch.kpis, charts: [...S.ch.charts, ...retX.charts].slice(0, 3), tables: [...retX.tables, ...S.ch.tables] }, S.ch.insights);

  // at a glance: 8 cards, 4 tables, top / bottom lists, 3 charts
  const glTables = [S.st?.tables[0] ?? tbl(S.sales, /Product families/), tbl(S.leads, /Lead sources/), tbl(S.cl, /Strongest recurring/), tbl(S.tr, /leaderboard/)].filter(Boolean) as ReportTable[];
  const glCharts = [S.sales?.charts[0], S.nc?.charts[0], S.fm?.charts[0]].filter(Boolean) as ReportChart[];
  const lists = [
    listFrom(tbl(S.tr, /leaderboard/), 'Trainers', 'class_average'), listFrom(S.cl ? { ...tbl(S.cl, /Strongest recurring/)!, result: { ...tbl(S.cl, /Strongest recurring/)!.result, rows: [...(tbl(S.cl, /Strongest recurring/)?.result.rows ?? []), ...(tbl(S.cl, /Weakest recurring/)?.result.rows ?? [])] } } as ReportTable : undefined, 'Classes', 'class_average'),
    listFrom(prods ? { id: 'products', title: 'Products', result: prods as unknown as ReportTable['result'] } : tbl(S.sales, /Top products/), 'Products', 'units_sold'), listFrom(tbl(S.leads, /Lead sources/), 'Lead sources', 'lead_conversion_rate'),
    listFrom(tbl(S.ch, /By membership/), 'Memberships at risk', 'churn_rate'),
  ].filter(Boolean) as ReviewList[];
  // de-duplicate class rows merged from strongest + weakest
  for (const l of lists) { const seen = new Set<string>(); l.top = l.top.filter((x) => !seen.has(x.name) && seen.add(x.name)); const s2 = new Set<string>(); l.bottom = l.bottom.filter((x) => !s2.has(x.name) && s2.add(x.name)); }
  const glance: ReviewGlance = { cards: report.headline.slice(0, 8), tables: glTables, charts: glCharts, lists, notes: notesFor(glCharts, glTables) };

  const { integrity, dataThrough, caveats } = await integrityFor(req, P);
  const id = `rv_${crypto.randomUUID().slice(0, 10)}`;
  // one metric can be weak in several areas; its action is listed once, where it appears first
  const given = new Set<string>();
  for (const x of sections) { const fresh = x.ruleActions?.filter((r) => !given.has(r.title)); if (fresh?.length) x.ruleActions = fresh; x.ruleActions?.forEach((r) => given.add(r.title)); }
  const review: Review = { id, generatedAt: new Date().toISOString(), dataVersion: report.dataVersion, dataThrough, integrity, caveats, request: req, period: P, scope: report.scope, cover: { photo: 0, headlineKpis: report.headline.slice(0, 4) }, glance, sections, scorecard: report.scorecard, studios: report.studios ?? S.st?.tables[0], brief: briefVerdict(sections, P, kpiIndex) };
  cache.set(id, { review, report });
  if (cache.size > 30) cache.delete(cache.keys().next().value!);
  return review;
}

/* ── AI ── */
function kLine(k: Kpi, P: Report['period']) {
  return `${k.label} [${k.id}]: ${fmtVal(k.value, k.format)} | ${P.prevLabel} ${fmtVal(k.prev, k.format)} (${fmtChg(k)}) | ${P.ytdLabel} ${fmtVal(k.ytd, k.format)} (${fmtChg(k, 'chgYtd')}) | ${P.lyLabel} ${fmtVal(k.ly, k.format)} (${fmtChg(k, 'chgLy')})${k.higherIsBetter === false ? ' [lower is better]' : ''}${onlyTime(k, k.chg) || onlyTime(k, k.chgLy) || onlyTime(k, k.chgYtd) ? ' [still settling — the gap to older periods may be only time; do not call it a decline]' : ''}`;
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
const FOCUS: Record<string, string> = {
  members: 'Focus: behaviour, not totals. Compare the groups (new, back after a break, occasional, regular, loyal): what each does, what it is worth, how clients move between groups, how soon new clients return, and habits that differ. Say what separates clients who become regulars from those who do not, as an association. Then use the PATTERNS TO INVESTIGATE: explain which matter most and why. Never describe a group as a failing of its members.',
  sales: 'Focus: revenue vs net, paying clients, ATV, product-family mix, top and bottom products, self-serve vs staff sales; explain whether growth is volume- or price-led. DISCOUNTS (mandatory): compare discounted vs full-price sales (revenue, ATV, depth, new-client share, 90-day repeat rate), name the best and worst codes from the discount-code table, quantify the revenue boost and discount cost, and state plainly whether discounting is profitable using the DISCOUNT VERDICT — then recommend which codes to keep, cap or retire.',
  attendance: 'Focus: total visits and growth, unique visiting members and visits per member, free vs paid visits, bookings, show-up and late cancels, sessions, class average, fill / capacity use, empty sessions; weekday vs weekend, morning vs evening, best and worst days and slots.',
  funnel: 'Focus: leads by source and their quality, lead→trial→paid rates, speed to convert, second-visit rate, newcomer journeys by first-visit type, first classes visited, hosted-class performance, follow-up by associate, where the funnel leaks and what each leak is worth.',
  classes: 'Focus: recurring-slot performance (fill, class average, empty rate, revenue per class), strongest vs weakest recurring classes, slots that changed trainer and the effect, best and worst class × trainer pairings, best start times; schedule pruning or adding opportunities.',
  trainers: 'Focus: each trainer\'s draw (class average), fill, consistency, revenue per class, newcomer conversion and retention; who carries the schedule, who is under-used, coaching or rostering moves.',
  formats: 'Focus: Barre vs powerCycle vs Strength Lab on demand, fill, class average, revenue per class/attendee, newcomer conversion, retention and LTV; cross-over and where each format should grow or shrink. Use the format-economics tables to say the business each format brings: new clients acquired through it (first format), their conversion, retention, LTV and visit frequency, how many cross to a second format and how fast, renewals credited to it and its renewal rate, and revenue credited by visit share — always noting that credit is behavioural, not a recorded reason.',
  churn: 'Focus: go deep. Use every retention table: churn by usage band (classes used), by how long before expiry the client last visited, by term length, by product family, by membership, by studio and by seller, plus the 12-month trend. Identify the leading indicators of churn (e.g. low usage, going quiet N days before expiry), size each at-risk group in members and ₹ value at stake, contrast the best- and worst-retaining memberships and sellers, and separate structural churn (newcomer offers ending) from true loss. Recommendations must be specific save plays with a trigger (e.g. no visit in 21 days before expiry), an owner, a target group size and expected ₹ saved; give at least 5 insights and 4 recommendations.',
};
function sectionDigest(rv: Review, s: ReviewSection) {
  const P = rv.period; const L: string[] = [`STUDIO REVIEW: ${rv.scope} — ${P.label} (${P.start} to ${P.end}). Baselines: ${P.prevLabel}; ${P.ytdLabel}; ${P.lyLabel}.`, `SECTION ${s.id} — ${s.title}`, FOCUS[s.id] ?? ''];
  L.push('STUDIO CONTEXT (headline scorecard, for cross-chapter links): ' + rv.scorecard.slice(0, 12).map((k) => `${k.label} ${fmtVal(k.value, k.format)} (${fmtChg(k)})`).join('; '));
  s.kpis.forEach((k) => L.push('- ' + kLine(k, P)));
  if (s.discounts) L.push(`DISCOUNT VERDICT: ${s.discounts.verdict}. ` + s.discounts.kpis.map((k) => `${k.label} ${fmtVal(k.value, k.format)}${k.compare !== undefined ? ` vs ${fmtVal(k.compare ?? null, k.format)}` : ''}`).join('; '));
  if (s.index) L.push(`ATTENDANCE INDEX ${s.index.value === null ? 'n/a' : s.index.value.toFixed(1)} / 100 (${s.index.note}) — parts: ${s.index.parts.map((p) => `${p.label} ${fmtVal(p.value, 'percent')}`).join(', ')}`);
  s.funnels?.forEach((f) => L.push(`FUNNEL ${f.title}: ${f.steps.map((x) => `${x.label} ${x.value ?? 'n/a'}`).join(' → ')}`));
  s.spotlight?.forEach((t) => L.push(`TOP DRAW: ${t.name} avg ${fmtVal(t.avg, 'decimal')} over ${t.classes} classes, fill ${fmtVal(t.fill, 'percent')}`));
  s.formats?.forEach((f) => L.push(`FORMAT ${f.format}: ${f.kpis.map((k) => `${k.label} ${fmtVal(k.value, k.format)} (${fmtChg(k)})`).join('; ')}`));
  if (s.heatmap) { const cells = Object.entries(s.heatmap.cells).filter(([, c]) => c.classes >= 3 && c.fill !== null).sort((a, b) => (b[1].fill ?? 0) - (a[1].fill ?? 0)); L.push('BEST SLOTS: ' + cells.slice(0, 5).map(([k, c]) => `${k.replace('|', ' ')} ${fmtVal(c.fill, 'percent')}`).join('; ')); L.push('WEAKEST SLOTS: ' + cells.slice(-5).map(([k, c]) => `${k.replace('|', ' ')} ${fmtVal(c.fill, 'percent')}`).join('; ')); }
  s.investigate?.forEach((x) => L.push(`PATTERN TO INVESTIGATE: ${x.title}. ${x.finding} Check: ${x.check}`));
  panelsOf(s).forEach(([id, t]) => L.push(`PANEL ${id} "${t}" (figures above)`));
  s.charts.forEach((c) => L.push(`CHART ${c.id} "${c.title}": ${cLines(c)}`));
  s.tables.forEach((t) => L.push(`TABLE ${t.id} "${t.title}": ${tLines(t)}`));
  if (s.verdict) L.push(`\nANALYST PRE-READ (computed — this verdict is final and is printed next to your text): VERDICT ${s.verdict.label}. ${s.verdict.why}`);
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
/** A review part is read in about a minute, so every field has a tight length. */
const visualsSchema = (max: number) => ({ type: 'array', description: `The ${max === 1 ? 'one visual' : `one or two visuals (never more than ${max})`} that best prove this part's argument. Choose from the CHART, TABLE and PANEL ids in the digest. Leave the rest out.`, items: { type: 'object', properties: {
  id: { type: 'string', description: 'The id exactly as given in the digest.' },
  reading: { type: 'string', description: 'One or two sentences (at most 40 words): the conclusion the reader should draw from it, then the figure that shows it. Not a description of the chart.' },
}, required: ['id', 'reading'] } });
const recSchema = { type: 'array', description: 'Two or three actions, ranked by impact. Each follows from a takeaway above and is specific enough to start tomorrow. Two strong actions beat three weak ones.', items: { type: 'object', properties: {
  title: { type: 'string', description: 'Imperative, specific action (≤ 12 words), e.g. "Move Tue 7:15 powerCycle to 6:30 and swap to Kajol".' },
  detail: { type: 'string', description: '25–45 words: what exactly to do, where or with whom, and the evidence that makes it worth doing.' },
  owner: { type: 'string', enum: [...ROLES], description: 'The single accountable role — exactly one of the listed roles, never anything else.' },
  priority: { type: 'string', enum: ['high', 'medium', 'low'] },
  timeline: { type: 'string', description: 'When, e.g. "Next 2 weeks", "By end of month", "This quarter".' },
  kpi: { type: 'string', description: 'The metric that proves it worked, with a target, e.g. "Fill rate 39% → 45% by next review".' },
  impact: { type: 'string', description: 'Estimated stake with "~" if derived, e.g. "~₹1.2L a month" or "~40 more visits a week".' },
}, required: ['title', 'detail', 'owner', 'priority', 'timeline', 'kpi'] } };
import { BACKEND_NOTE } from './backendAccounts.js';
/** Name pairs management has confirmed are different people, so the commentary stops flagging them as possible duplicates. */
const CONFIRMED_DISTINCT: [string, string][] = [['Karan Bhatia', 'Karanvir Bhatia']];
const SYSTEM = `${BACKEND_NOTE}
Write as the report author, Jimmeey G. Never mention AI, language models, agents, assistants or how the text was produced.
You are the Chief Analytics Officer of Physique 57 India — premium boutique studios in Mumbai and Bengaluru running Barre, powerCycle and Strength Lab classes, sold as memberships (unlimited / time-based), class packs, single classes and newcomer offers, with trials, hosted (partner / corporate / influencer) classes, late-cancel penalties and trainer-led schedules. You are writing a senior-management Executive Performance Review that the MD, COO and studio leadership will act on.
Your job is JUDGEMENT, not reporting. The reader can already see every number on the page; restating a number with its % change is worthless. Every sentence must answer "so what?": what it means for the business, why it happened, and what should be done.
DATA INTEGRITY (outranks style)
- If the digest has DATA CAVEATs (incomplete period, sources disagreeing, small samples), state them where they affect a conclusion and soften the conclusion accordingly. Never present a caveated number as solid.
- The ANALYST PRE-READ verdict is computed and printed next to your text. Write in line with it; add nuance with digest figures, never a different verdict.
- Read the three baselines together: down vs last month but up vs last year may be seasonal or timing; down on all three is a broad decline. One year-on-year comparison never proves a cause: do not write "structural" or "seasonal" as a fact.
- Measures marked [still settling] are not final. Give the figure as "so far" and never call the gap to older periods a decline.
- If the evidence is too thin to conclude, say so plainly rather than guessing.

HOW TO ANALYSE
1. Decompose every movement into its drivers before explaining it:
   - Revenue = paying clients × purchase frequency × ATV (watch discount rate and product mix: memberships vs packs vs singles vs newcomer offers).
   - Attendance = sessions × class average; class average = capacity × fill; separate free/complimentary/trial visits from paid.
   - Funnel = leads × lead→trial × trial→paid × retention; new-client value = conversion × LTV; speed (days to convert) and second-visit rate are leading indicators.
   - Classes/trainers: separate slot effects (day, time, format) from trainer effects; a slot that changed trainer is a natural experiment.
2. Read all three baselines together (previous period, current-year monthly average, same period last year) and describe each move: broad (all three agree), recovery, or one-off. Offer seasonality only as a possibility.
3. Separate signal from noise: flag small samples (fewer than ~30 clients, ~10 sessions, or a single month) and mix shifts that flatter or hide a rate.
4. Connect chapters: e.g. a discounting change that lifts conversion but lowers ATV; fill falling because sessions grew faster than demand; lead decline feeding into fewer new clients next month.
5. Quantify the stake wherever the digest allows (₹, visits, clients, seats): "worth ~₹X a month", "~N empty seats a week". Label any derived figure with "~" and show the arithmetic basis briefly.

HOW TO WRITE
- This is a concise report for people with little time. Keep every field within its stated length. Say each point once, in the place it matters most; never restate a card, a table or another field.
- Explain before you recommend: the reader must understand what the figures mean from your words alone, without studying a table.
- Use short plain sentences. Spell out what a measure means the first time it is not obvious. Avoid jargon, metaphors and dashes used as punctuation.
- An action without a name, a place, a number or a date is not an action. Say which class, studio, source, trainer or client group, what to change, and how you will know it worked.
- Use ONLY figures present in the digest, copied exactly as formatted; never invent numbers, names or dates.
- Be specific: name the products, trainers, classes, slots, days, sources, associates, memberships and studios involved.
- Lead with the conclusion, then the evidence, then the implication ("so what").
- Recommendations must be concrete and testable: what exactly to change, who owns it — exactly one of these roles and no other: ${ROLES.join(', ')} (name a specific trainer or associate inside the action text when the data names them, but the owner field is always one of these roles), by when, the KPI to watch and a target. Never write generic advice ("improve marketing", "engage clients").
- Mind polarity: metrics marked [lower is better] improve when they fall.

CONSISTENCY (the report is audited line by line — a figure that disagrees with another page is an error)
- One number per metric: quote each KPI exactly as the digest gives it, including its % change. Never recompute a change, rate or average yourself when the digest already states it, and never quote the same metric with two different values.
- Keep populations apart and name them: the lead funnel (CRM leads by lead date: leads → trials → lead conversions, lead trial→member rate) is not the newcomer cohort (new clients by first visit: second visit → newcomer conversion → retention). Never mix their counts or rates in one calculation; always say which one a figure belongs to.
- Filtered figures are not studio-wide: a KPI labelled "core formats", a channel, a format or a trainer must be named as such and never presented as the studio total.
- Name every benchmark explicitly: "vs <previous period label>", "vs the <current-year monthly average label>", "vs <same period last year label>". Never write an unqualified "monthly average" or "N-month average".
- Revenue: say gross (incl. GST) or net (excl. GST) every time; never mix them in one calculation or share.
- Class average excludes empty classes; when you set it against classes held, say so and use the non-empty class count if the digest gives it.
- Memberships ending = Renewed + Lapsed + Grace Period + other status; the renewal and churn rates count only memberships whose 60-day renewal window has closed. Unrenewed for up to 60 days after the end is Grace Period, after that Lapsed — always state both counts. "Renewed so far" is provisional: never compare it with closed months. Do not imply the two populations are the same.
- Paid ads: platform cost per lead uses the ad platforms' own lead counts; cost per lead (CRM) uses CRM leads. Never present spend ÷ all conversions as an acquisition cost unless you call it a blended upper bound.
- Separate observation from inference: causes the data does not measure directly (e.g. cannibalisation, why clients chose something, advertising effect) must be worded as "suggests" / "apparent" / "likely".
- Opportunity sizes are scenarios: write them as "if <assumption>, ~₹X" and state the assumption and base population.
- Attendance has three different counts: "Visits (attended)" (booking records), "Class check-ins" (class roster totals) and core-format check-ins. Name the one you use, never present two of them as the same figure, and quote each one's own % change.
- Zero denominators: when nothing is in scope (e.g. no memberships ended, no leads from a channel), the rate is not applicable. Write "not measurable this period", never 0%, "clean" or an implied improvement.
- Cohort maturity: second-visit, newcomer conversion and retention for the latest first-visit cohort are still maturing. Say so whenever you compare them with older cohorts. New client conversion has no day limit by definition, so part of any recent fall is only time.
- Scheduling: fill rate is the primary utilisation measure; class average (non-empty classes) and booking fill support it. Recommend slot changes as time-boxed tests with a stated sample and success KPI, never as blanket moves on small samples.
- Unsold-seat opportunity is an upper bound for the report period at the current class revenue per attendee; say so when you quote it, and never present it as recoverable revenue.
- Class revenue (and class revenue per attendee / per class) is the visit value attributed to classes, not total sales; never divide total revenue by attendance and call it the same metric.
- People and sources: if two names look like the same trainer or associate, or a lead source looks re-tagged, flag it as a data check before ranking or comparing them.
- Confirmed distinct people (verified by management — do not flag or merge them): ${CONFIRMED_DISTINCT.map((p) => p.join(' and ')).join('; ')}.
- Every recommendation names its success KPI and the population it is measured on (lead funnel, newcomer cohort, studio-wide, a format, a slot) and a date or window that falls AFTER today (given at the top of the digest).
- Elegant, decisive British/Indian English for the MD; plain sentences, no markdown, no emojis, no bold. Call the tool exactly once.`;

const todayIST = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
/** House knowledge changes rarely and every part of a review is sent the same copy, so it sits in the cached system prompt. */
async function systemBlocks(): Promise<Anthropic.TextBlockParam[]> {
  const brand = await brandContext().catch(() => '');
  return [{ type: 'text', text: `${SYSTEM}${brand ? `\n\nBACKGROUND ON THE BUSINESS (use it to interpret the figures; figures come only from the digest)\n${brand.slice(0, 40000)}` : ''}`, cache_control: { type: 'ephemeral' } }];
}
/** `shared` is the same for every section of a review (cached); `own` is this part's digest. */
async function callTool<T>(tool: Anthropic.Tool, shared: string, own: string, ok: (x: Partial<T>) => boolean): Promise<{ out: T; model: string } | null> {
  if (!config.anthropicKey) return null;
  const client = new Anthropic({ apiKey: config.anthropicKey });
  const system = await systemBlocks();
  const content: Anthropic.TextBlockParam[] = [
    { type: 'text', text: `TODAY: ${todayIST()} (the report is written and read from today; every deadline must fall after this date).\n\n${shared}`, cache_control: { type: 'ephemeral' } },
    { type: 'text', text: `${own}\n\nRespond only by calling the ${tool.name} tool, exactly once.` }];
  for (const id of reviewModels().slice(0, 4)) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const think = thinkParams(id, 'deep', 12000);
        // the current models do not accept a forced tool, so the instruction above names it
        const msg = await client.messages.stream({ model: id, ...think, ...(think.output_config ? { output_config: { effort: REVIEW_EFFORT } } : {}), system, tools: [tool], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content }] } as Anthropic.MessageStreamParams).finalMessage();
        const out = msg.content.find((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use')?.input as Partial<T> | undefined;
        if (msg.stop_reason !== 'tool_use' || !out || !ok(out)) {
          log.warn({ model: id, stop: msg.stop_reason }, 'review AI returned no usable text');
          if (msg.stop_reason === 'refusal') break;
          continue;
        }
        log.info({ model: id, tool: tool.name, in: msg.usage.input_tokens, cached: msg.usage.cache_read_input_tokens, out: msg.usage.output_tokens }, 'review part written');
        return { out: out as T, model: id };
      } catch (e) {
        const m = (e as Error).message; log.warn({ model: id, err: m.slice(0, 200) }, 'review AI failed');
        if (isNotFound(m)) { dropModel(id); break; }
        if (noteThinkingError(id, m)) continue;
        break;
      }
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
    insights: tk.length ? tk.slice(0, 4) : s.ruleFindings.slice(0, 3), findings: [...s.ruleFindings, ...caveats.slice(0, 1)], recommendations: s.ruleActions ?? [], investigate: (s.investigate ?? []).map((x) => `${x.finding} ${x.check}`), notes: s.notes, source: 'rules', at: now() };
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

/** A deadline already in the past when the report is written is replaced by a window from today, by priority. */
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function futureTimeline(t: string | undefined, priority: string | undefined, today = todayIST()): string | undefined {
  if (!t) return t;
  const y0 = Number(today.slice(0, 4));
  const m = t.match(/(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3,9})\.?(?:,?\s+(\d{4}))?/) ?? t.match(/([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/);
  if (!m) return t;
  const [a, b, yr] = [m[1], m[2], m[3]]; const dayFirst = /^\d/.test(a);
  const mon = MONTHS.indexOf((dayFirst ? b : a).slice(0, 3).toLowerCase()); const day = Number(dayFirst ? a : b);
  if (mon < 0 || !day) return t;
  const iso = `${yr ?? y0}-${String(mon + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  if (iso > today) return t;
  const days = priority === 'high' ? 14 : priority === 'medium' ? 30 : 60;
  const due = new Date(Date.parse(today) + days * 86400_000);
  return `By ${due.getUTCDate()} ${due.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${due.getUTCFullYear()}`;
}
/** Panels that are not plain charts or tables. The ids match the ones the page uses. */
const panelsOf = (s: ReviewSection): [string, string][] => [...(s.funnels?.length ? [['fn', 'Funnels'] as [string, string]] : []), ...(s.heatmap?.rows.length ? [['hm', 'Fill rate by weekday and hour'] as [string, string]] : []), ...(s.formats?.length ? [['fm', 'Format by format'] as [string, string]] : []), ...(s.discounts ? [['dc', 'Discount economics'] as [string, string]] : [])];
const visualsOut = (v: unknown, ids: string[], max: number) => {
  const ok = (Array.isArray(v) ? v : []).filter((x): x is { id: string; reading: string } => !!x && ids.includes(x.id) && typeof x.reading === 'string').filter((x, i, a) => a.findIndex((y) => y.id === x.id) === i).slice(0, max);
  return { show: ok.map((x) => x.id), notes: Object.fromEntries(ok.map((x) => [x.id, x.reading])) };
};
/** What the writer of any section needs to know about the rest of the review. */
export interface WriteContext { glance?: ReviewGlanceAI; previous?: { label: string; actions: string[] } }
function sharedContext(rv: Review, cx: WriteContext) {
  return [`THE WHOLE REVIEW (context: use it to connect this part to the others)\n${glanceDigest(rv)}`,
    cx.previous?.actions.length ? `ACTIONS AGREED IN THE PREVIOUS REVIEW (${cx.previous.label}). Where a figure shows whether one worked, say so; do not repeat an action without saying why it is still open.\n${cx.previous.actions.map((x) => `- ${x}`).join('\n')}` : '',
    cx.glance?.source === 'ai' ? `EXECUTIVE SUMMARY ALREADY WRITTEN (stay consistent with it, do not repeat its sentences)\n${cx.glance.headline}\n${cx.glance.summary}\n${(cx.glance.takeaways ?? []).map((t) => `- ${t}`).join('\n')}` : ''].filter(Boolean).join('\n\n');
}
const SECTION_TOOL: Anthropic.Tool = { name: 'write_section', description: 'Write one section of the review.', input_schema: { type: 'object', properties: {
  headline: { type: 'string', description: 'One sentence, at most 25 words: what this section concludes, with its key number.' },
  summary: { type: 'string', description: 'What the data says: 60–90 words in one paragraph. Explain what happened, the most likely reason and what it means for the business. Use three or four figures at most.' },
  takeaways: { type: 'array', items: { type: 'string' }, description: 'Exactly 3 takeaways, at most 35 words each. First sentence: the conclusion. Second sentence: the evidence. Each must add something the summary does not say, such as a link between measures, a shift in mix, an outlier or a contradiction.' },
  recommendations: recSchema, visuals: visualsSchema(2),
  investigate: { type: 'array', items: { type: 'string' }, description: 'Up to 2 open questions the data raises but cannot answer (for member behaviour, up to 5). Each: the odd pattern with its figure, then what to check. Leave empty when nothing is genuinely odd.' },
}, required: ['headline', 'summary', 'takeaways', 'recommendations', 'visuals', 'investigate'] } as Anthropic.Tool['input_schema'] };
export async function writeSection(rv: Review, sid: string, cx: WriteContext = {}): Promise<ReviewSectionAI> {
  const s = rv.sections.find((x) => x.id === sid);
  if (!s) throw new Error('Unknown section');
  const ids = [...s.charts.map((c) => c.id), ...s.tables.map((t) => t.id), ...panelsOf(s).map(([id]) => id)];
  type Out = Omit<ReviewSectionAI, 'verdict'> & { visuals?: unknown };
  const res = await callTool<Out>(SECTION_TOOL, sharedContext(rv, cx), sectionDigest(rv, s), (o) => !!o.headline && !!o.summary && strs(o.takeaways).length > 0);
  const fb = rulesSection(s, rv.caveats);
  if (!res) return fb;
  const o = res.out;
  const vis = visualsOut(o.visuals, ids, 2);
  const recs = (Array.isArray(o.recommendations) ? o.recommendations : []).filter((r) => r && r.title).slice(0, 3).map((r) => ({ ...r, owner: normaliseOwner(r.owner), timeline: futureTimeline(r.timeline, r.priority) }));
  const out: ReviewSectionAI = { headline: o.headline, summary: o.summary, takeaways: strs(o.takeaways).slice(0, 3),
    verdict: s.verdict,   // computed, never the writer's
    insights: [], findings: [], investigate: strs(o.investigate).slice(0, sid === 'members' ? 5 : 2), ...(vis.show.length ? { show: vis.show } : {}),
    recommendations: recs.length ? recs : fb.recommendations, notes: { ...s.notes, ...vis.notes }, model: res.model, source: 'ai', at: now() };
  out.verification = verifyAgainst([s, rv.caveats, rv.scorecard, rv.sections.map((x) => x.kpis)], [out.headline, out.summary, ...(out.takeaways ?? []), ...(out.investigate ?? []), ...out.recommendations.map((r) => r.detail), ...Object.values(vis.notes)].join('\n'));
  return out;
}
export async function writeGlance(rv: Review, cx: WriteContext = {}): Promise<ReviewGlanceAI> {
  const ids = rv.glance.charts.map((c) => c.id);
  const secIds = rv.sections.map((s) => s.id);
  const tool: Anthropic.Tool = { name: 'write_glance', description: 'Write the cover headline and the executive summary.', input_schema: { type: 'object', properties: {
    headline: { type: 'string', description: 'The main headline: one sentence, at most 28 words, that states a conclusion (is the business on course, and why) with its number.' },
    tagline: { type: 'string', description: 'One short sentence under the headline: the decision the period calls for.' },
    summary: { type: 'string', description: '90–130 words in two short paragraphs (blank line between). First: the verdict on the period and the chain of causes across areas. Second: what leadership must decide now and what is at stake.' },
    takeaways: { type: 'array', items: { type: 'string' }, description: 'Exactly 4 conclusions, at most 35 words each, ranked by business impact. First sentence: the conclusion. Second: the evidence. Prefer ones that connect two areas.' },
    insights: { type: 'array', items: { type: 'string' }, description: '3 less obvious links between areas (e.g. schedule and fill, leads and new clients), at most 35 words each, not already in the takeaways.' },
    highlights: { type: 'array', description: 'One line per section, in order, at most 22 words: what happened there and why it matters.', items: { type: 'object', properties: { section: { type: 'string', enum: secIds }, text: { type: 'string' } }, required: ['section', 'text'] } },
    watch: { type: 'array', items: { type: 'string' }, description: '3 early-warning signals for next period, at most 25 words each, with the metric and the level that should trigger action.' }, visuals: visualsSchema(2),
  }, required: ['headline', 'tagline', 'summary', 'takeaways', 'insights', 'highlights', 'watch', 'visuals'] } as Anthropic.Tool['input_schema'] };
  const res = await callTool<ReviewGlanceAI & { visuals?: unknown }>(tool, sharedContext(rv, { previous: cx.previous }), 'Write the cover headline and the executive summary of this review.', (o) => !!o.headline && !!o.summary);
  const fb = rulesGlance(rv);
  if (!res) return fb;
  const o = res.out; const vis = visualsOut(o.visuals, ids, 2);
  const out: ReviewGlanceAI = { headline: o.headline, tagline: o.tagline || fb.tagline, summary: o.summary, takeaways: strs(o.takeaways).length ? strs(o.takeaways).slice(0, 5) : fb.takeaways, insights: strs(o.insights).slice(0, 4),
    highlights: (Array.isArray(o.highlights) ? o.highlights : []).filter((h) => h && secIds.includes(h.section as ReviewSectionId)), watch: [...new Set([...(rv.caveats ?? []), ...strs(o.watch)])],
    notes: { ...rv.glance.notes, ...vis.notes }, model: res.model, source: 'ai', at: now() };
  out.verification = verifyAgainst([rv.scorecard, rv.glance, rv.studios, rv.caveats, rv.sections.map((s) => [s.kpis, s.takeaways, s.verdict, s.investigate])], [out.headline, out.summary, ...(out.takeaways ?? []), ...out.insights, ...out.highlights.map((h) => h.text), ...out.watch].join('\n'));
  return out;
}
/** Every figure in AI text must exist in the computed data the writer was given (KPIs, baselines, tables, charts). */
function verifyAgainst(data: unknown[], text: string) { return verifyNarrative(text, data); }
export function remember(rv: Review) { if (!cache.has(rv.id)) cache.set(rv.id, { review: rv, report: { results: [] } as unknown as Report }); }

/** Compact digest of a saved review (numbers + written commentary) for the chat assistant on the report page. */
export function reviewContext(rv: Review, ai: ReviewAI): string {
  const L: string[] = [glanceDigest(rv)];
  for (const s of rv.sections) {
    const a = ai.sections?.[s.id];
    L.push(`\nCHAPTER ${s.id} — ${a?.title ?? s.title}`);
    s.kpis.forEach((k) => L.push('- ' + kLine(k, rv.period)));
    s.investigate?.forEach((x) => L.push(`TO INVESTIGATE: ${x.finding} ${x.check}`));
    s.tables.slice(0, 4).forEach((t) => L.push(`TABLE "${t.title}": ${tLines(t)}`));
    if (a) { L.push(`HEADLINE: ${a.headline}`, `SUMMARY: ${a.summary}`, ...(a.takeaways ?? []).map((f) => `TAKEAWAY: ${f}`), ...(a.findings ?? []).map((f) => `FINDING: ${f}`), ...(a.recommendations ?? []).map((r) => `ACTION (${r.priority}, ${r.owner}): ${r.title} — ${r.detail}`)); }
  }
  if (ai.glance) L.push(`\nEXECUTIVE SUMMARY: ${ai.glance.summary}`);
  const t = L.join('\n');
  return t.length > 30000 ? t.slice(0, 30000) + '\n…(truncated)' : t;
}

/** Definitions of every metric that appears anywhere in the review: what it means, how it is calculated, its source and rules. */
export function reviewDefinitions(rv: Review) {
  const ids = new Set<string>();
  const addK = (ks: Kpi[] = []) => ks.forEach((k) => ids.add(k.id));
  const addR = (r?: { columns?: { key: string; kind: string }[]; spec?: unknown }) => {
    for (const c of r?.columns ?? []) if (c.kind === 'metric') ids.add(c.key.replace(/__(prev|chg)$/, ''));
    for (const m of ((r?.spec as { metrics?: string[] } | undefined)?.metrics ?? [])) ids.add(m);
  };
  addK(rv.scorecard); addK(rv.cover.headlineKpis); addK(rv.glance.cards);
  rv.glance.tables.forEach((t) => addR(t.result as never)); rv.glance.charts.forEach((c) => addR(c.result as never));
  if (rv.studios) addR(rv.studios.result as never);
  for (const s of rv.sections) { addK(s.kpis); s.formats?.forEach((f) => addK(f.kpis)); s.tables.forEach((t) => addR(t.result as never)); s.charts.forEach((c) => addR(c.result as never)); }
  return [...ids].map((id) => metricById.get(id)).filter(Boolean).map((m) => {
    const mod = modelById.get(m!.model);
    return { id: m!.id, label: m!.label, description: m!.description, formula: (m as unknown as { sql?: string }).sql ?? '', format: m!.format, dataset: mod?.label ?? m!.model,
      source: mod ? `${mod.table} · dated by ${mod.timeLabel}` : '', rule: mod?.defaultRuleLabel ?? '', caveat: m!.caveat ?? '', direction: m!.higherIsBetter === true ? 'Higher is better' : m!.higherIsBetter === false ? 'Lower is better' : 'Neutral' };
  }).sort((a, b) => a.dataset.localeCompare(b.dataset) || a.label.localeCompare(b.label));
}
