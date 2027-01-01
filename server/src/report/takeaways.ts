/**
 * Rule-based conclusions — turns computed KPIs into takeaways a reader can act on:
 * a verdict per section, what drove the change (volume vs rate), whether a move is
 * broad or limited to one comparison (all three baselines read together), concentration and
 * small-sample caveats, and the action that follows. Every figure quoted here is
 * taken directly from the computed KPIs, so these sentences are always verifiable.
 * The AI layer receives them as a pre-read and must stay consistent with them.
 */
import { fmtVal, fmtChg, onlyTime, type Kpi, type Report, type ReportTable } from './build.js';

export type Tone = 'up' | 'down' | 'mixed' | 'flat';
/** pending: nothing in this area can be judged yet (still settling, or nothing to compare with) */
export interface Verdict { tone: Tone; label: string; why: string; pending?: boolean }
export interface Takeaway { kind: 'driver' | 'trend' | 'risk' | 'opportunity' | 'caveat'; text: string }
export interface RuleRec { title: string; detail: string; owner: string; priority: 'high' | 'medium' | 'low'; kpi?: string }
export interface IntegrityCheck { label: string; a: { label: string; value: number | null }; b: { label: string; value: number | null }; format: string; gap: number | null; ok: boolean; note: string }

/** Below these, a move is noise rather than news. */
const MATERIAL = { pct: 0.03, pp: 0.01 };
const isMaterial = (k: Kpi, c: number | null) => c !== null && Math.abs(c) >= (k.format === 'percent' ? MATERIAL.pp : MATERIAL.pct);
/** +1 good, −1 bad, 0 immaterial / unknown polarity / possibly only time */
const sig = (k: Kpi, c: number | null) => (!isMaterial(k, c) || onlyTime(k, c) || k.higherIsBetter === undefined ? 0 : (c! > 0) === k.higherIsBetter ? 1 : -1);
const lc = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);   // keep acronyms (ATV, LTV)
const pct = (x: number) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;

/** Which KPIs decide each section's verdict (first = most important). */
const PRIMARY: Record<string, string[]> = {
  sales: ['revenue', 'paying_clients', 'atv', 'discount_rate'],
  attendance: ['visits', 'class_show_up_rate', 'visits_per_client', 'late_cancel_rate'],
  funnel: ['new_clients', 'conversion_rate', 'leads', 'lead_conversion_rate', 'second_visit_rate'],
  classes: ['fill_rate', 'class_average', 'empty_class_rate'],
  trainers: ['class_average', 'fill_rate'],
  formats: [],
  members: ['mb_committed', 'mb_kept', 'mb_slowing'],
  churn: ['sheet_renewal_rate', 'churn_rate', 'lapsed_value'],
};
const OWNER: Record<string, string> = { sales: 'Sales lead', attendance: 'Studio manager', funnel: 'Growth & front desk', classes: 'Programming lead', trainers: 'Head trainer', formats: 'Programming lead', churn: 'Client success', members: 'Client success' };

export const PLAYBOOK: Record<string, string> = {
  mb_committed: 'Ask clients who visit about once a week to book a fixed second class before they leave the studio.',
  mb_kept: 'Call every regular who has not visited for 14 days and record the reason.',
  mb_slowing: 'Give each studio a weekly list of regulars whose visits have halved, with one named person to call them.',
  revenue: 'Run a renewal-window upsell push (3-month → 6-month / annual) and review top products by studio.',
  atv: 'Shift mix towards unlimited / longer memberships and tighten discount approvals.',
  discount_rate: 'Audit discount codes by associate and cap ad-hoc discounts.',
  paying_clients: 'Target lapsed and expired clients with a win-back offer and associate call lists.',
  visiting_clients: 'Re-engage inactive members with habit nudges and class recommendations.',
  paying_visiting_clients: 'Convert complimentary / trial visitors to paid with time-boxed intro offers.',
  visits: 'Re-engage members whose visit frequency has dropped; push booking reminders for regulars.',
  visits_per_client: 'Introduce visit-milestone recognition and booking reminders for clients whose frequency drops.',
  class_show_up_rate: 'Send reminders 12 hours before class and follow up no-shows the same day.',
  conversion_rate: 'Book the second class before newcomers leave and follow up within 48 hours of a first visit.',
  second_visit_rate: 'Tighten the newcomer follow-up sequence and allocate strong converters to newcomer-heavy slots.',
  lead_conversion_rate: 'Review speed-to-lead and follow-up cadence by associate; prioritise high-converting sources.',
  lead_to_trial_rate: 'Tighten trial-booking scripts and call new leads within the hour.',
  leads: 'Rebalance marketing spend towards channels with the best cost per member.',
  sheet_renewal_rate: 'Start renewal outreach 14 days before expiry with an associate owner per member.',
  churn_rate: 'Offer freezes / save offers before expiry and prioritise high-value lapses for win-back.',
  lapsed_value: 'Call the highest-value lapsed members first with a personal win-back offer.',
  fill_rate: 'Merge or reschedule chronic under-filling classes and add capacity where classes sell out.',
  class_average: 'Move strong-draw trainers and formats into weak slots; review the schedule by hour and weekday.',
  empty_class_rate: 'Remove or re-time recurring classes that repeatedly run empty.',
  late_cancel_rate: 'Enforce the late-cancel policy consistently and send reminders before the cut-off.',
  new_clients: 'Increase trial supply: referral incentives, partner sign-up links and intro offers in weak studios.',
};

/** The same weak metric calls for a different move depending on the area it is read in. */
const AREA_MOVE: Record<string, string> = {
  'trainers:class_average': 'Have each trainer below the studio average shadow a strong-draw trainer in the same format, then compare their next four weeks.',
  'trainers:fill_rate': 'Give the slots with the lowest fill to trainers who fill the same format elsewhere.',
  'trainers:empty_class_rate': 'Review the empty classes trainer by trainer and agree which slots to hand over or drop.',
  'formats:class_average': 'Cut the weakest weekly slot of each format that is below its own usual class average.',
  'formats:fill_rate': 'Move capacity from the format with the lowest fill to the one that sells out most often.',
  'formats:empty_class_rate': 'Stop scheduling formats in the slots where they repeatedly run empty.',
  'attendance:class_average': 'Invite clients who visit less than once a week to a named class with open spots.',
};
const moveFor = (section: string, metric: string) => AREA_MOVE[`${section}:${metric}`] ?? PLAYBOOK[metric];
/** When nothing is clearly weak or strong, the area still gets one step, tied to a figure it shows. */
const NEXT_STEP: Record<string, [metric: string, move: string]> = {
  sales: ['paying_clients', 'Call clients whose membership ends in the next 30 days with a renewal offer'],
  attendance: ['class_show_up_rate', 'Follow up every no-show the same day and rebook them'],
  members: ['mb_committed', 'Ask clients who visit about once a week to fix a second weekly class'],
  funnel: ['second_visit_rate', 'Book the second class before newcomers leave the studio'],
  classes: ['fill_rate', 'Review the ten lowest-filling weekly slots and decide to keep, move or drop each'],
  trainers: ['class_average', 'Compare each trainer with others in the same format and slot before the next roster'],
  formats: ['fill_rate', 'Compare formats slot by slot and swap the weakest slot of each'],
  churn: ['grace_members', 'Call every member still inside the 60-day renewal window, highest value first'],
};

/** Reads the three baselines together. One year-on-year comparison cannot prove a cause, so the wording stays at what it shows. */
function trendRead(k: Kpi, P: Report['period']): Takeaway | null {
  const p = sig(k, k.chg), y = sig(k, k.chgYtd), l = sig(k, k.chgLy);
  const v = fmtVal(k.value, k.format);
  if (p === 0 && y === 0 && l === 0) return null;
  if (p !== 0 && p === y && y === l)
    return { kind: 'trend', text: `${k.label} (${v}) is ${p > 0 ? 'better' : 'worse'} than the previous period, the year-to-date average and last year alike (${fmtChg(k)}, ${fmtChg(k, 'chgYtd')}, ${fmtChg(k, 'chgLy')}) — ${p > 0 ? 'a broad improvement' : 'which the time of year alone does not explain'}.` };
  if (p < 0 && l > 0)
    return { kind: 'trend', text: `${k.label} slipped vs ${P.prevLabel} (${fmtChg(k)}) but is still ahead of ${P.lyLabel} (${fmtChg(k, 'chgLy')}) — this may be the time of year or timing; watch next month before acting.` };
  if (p > 0 && l < 0)
    return { kind: 'trend', text: `${k.label} recovered vs ${P.prevLabel} (${fmtChg(k)}) but remains behind ${P.lyLabel} (${fmtChg(k, 'chgLy')}) — the month helped, the year-on-year gap is not yet closed.` };
  if (p !== 0 && y === -p)
    return { kind: 'trend', text: `${k.label} moved ${fmtChg(k)} vs ${P.prevLabel}, yet sits ${fmtChg(k, 'chgYtd')} against the year-to-date average — the previous period was the outlier, not this one.` };
  if (p !== 0)
    return { kind: 'trend', text: `${k.label} ${p > 0 ? 'improved' : 'weakened'} to ${v} (${fmtChg(k)} vs ${P.prevLabel}).` };
  return null;
}

/** Volume vs rate decomposition: total = a × b, so ln(1+gT) = ln(1+gA) + ln(1+gB). */
function decompose(T: Kpi | undefined, A: Kpi | undefined, B: Kpi | undefined, aWord: string, bWord: string, P: Report['period'], lever: [string, string]): Takeaway | null {
  if (!T || !A || !B || T.chg === null || A.chg === null || B.chg === null || !isMaterial(T, T.chg)) return null;
  const lt = Math.log1p(T.chg), la = Math.log1p(A.chg), lb = Math.log1p(B.chg);
  if (!isFinite(lt) || !isFinite(la) || !isFinite(lb) || Math.abs(lt) < 1e-6) return null;
  const sa = la / lt, sb = lb / lt;
  const main = Math.abs(la) >= Math.abs(lb) ? { w: aWord, g: A.chg, s: sa } : { w: bWord, g: B.chg, s: sb };
  const other = main.w === aWord ? { w: bWord, g: B.chg } : { w: aWord, g: A.chg };
  const offset = Math.sign(la) !== Math.sign(lb) && Math.abs(Math.min(Math.abs(la), Math.abs(lb))) > 0.01;
  return { kind: 'driver', text: `${T.label} ${T.chg > 0 ? 'rose' : 'fell'} ${(Math.abs(T.chg) * 100).toFixed(1)}% vs ${P.prevLabel}, driven mainly by ${main.w} (${pct(main.g)})${offset ? `, partly offset by ${other.w} (${pct(other.g)})` : `, with ${other.w} at ${pct(other.g)}`}. ${main.w === aWord ? lever[0] : lever[1]}` };
}

function concentration(t: ReportTable | undefined, what: string): Takeaway | null {
  const r = t?.result as unknown as { columns: { key: string; label: string; kind: string; format?: string }[]; rows: Record<string, unknown>[] } | undefined;
  const m = r?.columns?.find((c) => c.kind === 'metric' && c.format !== 'percent' && c.format !== 'decimal'); const dm = r?.columns?.find((c) => c.kind === 'dimension');
  if (!r || !m || !dm || r.rows.length < 3) return null;
  const vals = r.rows.map((x) => Number(x[m.key])).filter((x) => isFinite(x) && x > 0);
  const tot = vals.reduce((a, b) => a + b, 0); if (!tot) return null;
  const share = Number(r.rows[0][m.key]) / tot;
  if (share < 0.4) return null;
  return { kind: 'risk', text: `Concentration risk: ${String(r.rows[0][dm.key])} alone accounts for ${(share * 100).toFixed(0)}% of ${lc(m.label)} among the listed ${what} — performance depends heavily on one ${what.replace(/s$/, '')}.` };
}

/**
 * The one verdict on an area. The section page, the executive brief and the AI pre-read all use it, so they cannot disagree.
 */
export function judge(id: string, kpis: Kpi[], all: Map<string, Kpi>, P: Report['period']): { verdict: Verdict; good: Kpi[]; bad: Kpi[]; prim: Kpi[]; pool: Kpi[] } {
  const K = (x: string) => kpis.find((k) => k.id === x) ?? all.get(x);
  const key = (PRIMARY[id] ?? []).map(K).filter((k): k is Kpi => !!k);
  const prim = key.filter((k) => k.value !== null);
  // an area whose key measures exist but are still empty has no verdict; lesser measures must not stand in for them
  const pool = key.length ? prim : kpis.filter((k) => k.higherIsBetter !== undefined && k.value !== null);
  // verdict: primary KPIs weighted by position; each judged on prev and last year together
  let score = 0, wsum = 0; const good: Kpi[] = [], bad: Kpi[] = [];
  pool.forEach((k, i) => { const w = 1 / (i + 1); const s = (sig(k, k.chg) + sig(k, k.chgLy)) / 2; score += w * s; wsum += w; if (s > 0) good.push(k); if (s < 0) bad.push(k); });
  const usable = pool.some((k) => [k.chg, k.chgLy].some((c) => c !== null && !onlyTime(k, c)));
  const avg = wsum ? score / wsum : 0;
  // mixed only when the signals genuinely conflict; a clear weighted lean wins otherwise
  const tone: Tone = !good.length && !bad.length ? 'flat' : !bad.length ? 'up' : !good.length ? 'down' : avg > 0.4 ? 'up' : avg < -0.4 ? 'down' : 'mixed';
  const names = (ks: Kpi[]) => ks.slice(0, 3).map((k) => lc(k.label)).join(', ');
  const verdict: Verdict = !usable ? { tone: 'flat', pending: true, label: 'Too early to judge', why: key.some((k) => k.unsettled) ? `The key measures for ${P.label} are still settling: clients can still buy or renew.` : `No comparable data vs ${P.prevLabel} or ${P.lyLabel}.` } : {
    tone,
    label: tone === 'up' ? 'Improving' : tone === 'down' ? 'Under pressure' : tone === 'mixed' ? 'Mixed' : 'Holding steady',
    why: tone === 'flat' ? `No material change (≥3% or ≥1pp) vs ${P.prevLabel} or ${P.lyLabel} on the key measures.`
      : [good.length ? `stronger on ${names(good)}` : '', bad.length ? `weaker on ${names(bad)}` : ''].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()) + ` (vs ${P.prevLabel} and ${P.lyLabel}).`,
  };
  return { verdict, good, bad, prim, pool };
}

export function sectionTakeaways(id: string, kpis: Kpi[], all: Map<string, Kpi>, tables: ReportTable[], P: Report['period']): { verdict: Verdict; takeaways: Takeaway[]; actions: RuleRec[] } {
  const K = (x: string) => kpis.find((k) => k.id === x) ?? all.get(x);
  const { verdict, prim, pool } = judge(id, kpis, all, P);

  const out: Takeaway[] = [];
  // drivers
  if (id === 'sales') { const d = decompose(K('revenue'), K('transactions'), K('atv'), 'transaction volume', 'average ticket', P, ['The lever is the number of purchases (reach, renewals, win-back), not pricing.', 'The lever is pricing and mix (ticket size), not the number of buyers.']); if (d) out.push(d); }
  if (id === 'attendance') { const d = decompose(K('visits'), K('visiting_clients'), K('visits_per_client'), 'the number of visiting clients', 'visit frequency', P, ['The lever is the size of the active base (acquisition and reactivation).', 'The lever is habit: how often existing clients come.']); if (d) out.push(d); }
  if (id === 'classes' || id === 'trainers') { const d = decompose(K('class_checkins'), K('classes'), K('class_average_all'), 'classes scheduled', 'attendance per class', P, ['Attendance followed supply — the schedule, not demand per class, moved the total.', 'Demand per class moved — the schedule was not the cause.']); if (d) out.push(d); }
  if (id === 'funnel') {
    const d = K('conversion_rate') && onlyTime(K('conversion_rate')!, K('conversion_rate')!.chg) ? null : decompose(K('converted_clients'), K('new_clients'), K('conversion_rate'), 'newcomer volume', 'conversion rate', P, ['The lever is top-of-funnel volume, not the sales follow-up.', 'The lever is newcomer follow-up and conversion, not lead volume.']); if (d) out.push(d);
    const nc = K('new_clients'), cr = K('conversion_rate');
    if (nc?.value && cr?.value !== null && cr?.value !== undefined && cr.chg !== null && isMaterial(cr, cr.chg) && !onlyTime(cr, cr.chg))
      out.push({ kind: cr.chg > 0 ? 'opportunity' : 'risk', text: `At ${fmtVal(nc.value, 'number')} new clients, every 1pp of new client conversion is ~${Math.max(1, Math.round(nc.value * 0.01))} paying members (estimate); conversion moved ${fmtChg(cr)} this period.` });
  }
  const early = pool.filter((k) => onlyTime(k, k.chg) || onlyTime(k, k.chgLy));
  if (early.length) out.push({ kind: 'caveat', text: `Not judged yet: ${early.map((k) => `${lc(k.label)} (${fmtVal(k.value, k.format)} so far)`).join(', ')}. Clients can still act, so these figures keep moving and a gap to older periods may be only time.` });
  // the key measures against all three baselines
  for (const k of pool.slice(0, 4)) { const t = trendRead(k, P); if (t) out.push(t); }
  // concentration
  const c = concentration(tables[0], id === 'sales' ? 'products' : id === 'trainers' ? 'trainers' : 'items'); if (c) out.push(c);
  // caveats: small samples make rates swing
  const vol = kpis.find((k) => k.additive && k.format === 'number' && k.value !== null && k.value < 30 && k.value > 0);
  if (vol) out.push({ kind: 'caveat', text: `Small sample: ${lc(vol.label)} is only ${fmtVal(vol.value, 'number')} this period, so rates in this section can swing several points on a handful of people — read direction, not decimals.` });
  if (P.days < 28) out.push({ kind: 'caveat', text: `The period covers ${P.days} days; volume comparisons against full months are understated.` });

  // actions: anything weak on two or more baselines gets its playbook move
  const actions: RuleRec[] = [];
  const weak = [...pool, ...kpis].filter((k, i, a) => a.findIndex((x) => x.id === k.id) === i)
    .filter((k) => [sig(k, k.chg), sig(k, k.chgYtd), sig(k, k.chgLy)].filter((s) => s < 0).length >= 2 && moveFor(id, k.id));
  for (const k of weak.slice(0, 3)) actions.push({ title: moveFor(id, k.id).replace(/\.$/, ''), ...(k.prev !== null ? { kpi: `${k.label} back to ${fmtVal(k.prev, k.format)}` } : {}), detail: `${k.label} is ${fmtVal(k.value, k.format)} (${fmtChg(k)} vs ${P.prevLabel}, ${fmtChg(k, 'chgLy')} vs ${P.lyLabel}).`, owner: OWNER[id] ?? 'Studio manager', priority: prim.includes(k) ? 'high' : 'medium' });
  const owner = OWNER[id] ?? 'Studio manager';
  const strong = pool.find((k) => sig(k, k.chg) > 0 && sig(k, k.chgLy) > 0);
  if (strong && actions.length < 3) actions.push({ title: strong.higherIsBetter === false ? `Find out what lowered "${lc(strong.label)}" and keep doing it` : `Find out what improved ${lc(strong.label)} and make it standard`, detail: `${strong.label} is better than both ${P.prevLabel} (${fmtChg(strong)}) and ${P.lyLabel} (${fmtChg(strong, 'chgLy')}). Check which people, slots or offers changed.`, owner, priority: 'low', kpi: `${strong.label} holds at ${fmtVal(strong.value, strong.format)} or better` });
  const next = NEXT_STEP[id], nk = next && kpis.find((k) => k.id === next[0] && k.value !== null);
  if (!actions.length && nk) actions.push({ title: next[1], detail: `${nk.label}: ${fmtVal(nk.value, nk.format)} in ${P.label}.`, owner, priority: 'medium' });

  return { verdict, takeaways: out.slice(0, 6), actions };
}

/** Two measures of the same thing from different source tables — shown side by side so a gap is explained, not hidden. */
export type Measure = { label: string; format: string; value: number | null };
export function integrityChecks(m: Record<string, Measure>): IntegrityCheck[] {
  const pairs: [string, string, string, string][] = [
    ['visits', 'class_checkins', 'Attendance', 'Visits come from booking records; check-ins from the class register. They should agree within a few percent.'],
    ['show_up_rate', 'class_show_up_rate', 'Show-up rate', 'Booking-level vs class-level show-up. A large gap usually means bookings with no matching class (or vice-versa) in the exports.'],
    ['late_cancel_rate', 'class_late_cancel_rate', 'Late-cancel rate', 'Booking-level vs class-level late-cancel rate.'],
  ];
  const out: IntegrityCheck[] = [];
  for (const [a, b, label, note] of pairs) {
    const A = m[a], B = m[b];
    if (!A || !B || A.value === null || B.value === null) continue;
    const gap = A.format === 'percent' ? A.value - B.value : B.value ? (A.value - B.value) / Math.abs(B.value) : null;
    const ok = gap !== null && Math.abs(gap) <= (A.format === 'percent' ? 0.02 : 0.03);
    out.push({ label, a: { label: A.label, value: A.value }, b: { label: B.label, value: B.value }, format: A.format, gap, ok, note });
  }
  return out;
}
