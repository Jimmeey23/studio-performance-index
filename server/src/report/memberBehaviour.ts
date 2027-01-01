/**
 * Member behaviour for the performance review: who visits, how often, how they move between groups, and what
 * looks unusual enough to check. Everything is a count, a share or a rate; no client is named, because review
 * links are public.
 *
 * Groups (each client is in exactly one):
 *   New            first visit in the period, the same people as New clients in the Acquisition chapter
 *   Back after a break   last visit before the period was more than 90 days earlier
 *   Loyal          2 or more visits a week
 *   Regular        1 to 2 visits a week
 *   Occasional     less than 1 visit a week
 * The weekly rate covers the period, or the 90 days up to its end when the period is shorter.
 */
import crypto from 'node:crypto';
import { warehouse } from '../warehouse/db.js';
import { FORMAT } from '../semantic/metrics.js';
import { membershipScopeSql } from '../warehouse/rules.js';
import { fmtVal, type Kpi, type Report, type ReportChart, type ReportTable } from './build.js';

type Req = { start: string; end: string; locations: string[] };
export const SEGMENTS = ['New', 'Back after a break', 'Occasional', 'Regular', 'Loyal'] as const;
export type Segment = typeof SEGMENTS[number];
export interface Investigation { title: string; finding: string; check: string }
export interface Member {
  id: string; isNew: boolean; visits: number; win: number; last30: number; spend: number; lastBefore: string | null; firstIn: string | null;
  formats: number; weekend: number; prime: number; bookings: number; late: number;
  cameBack: boolean; converted: boolean; gap: number | null; studio: string | null; format: string | null; time: string | null;
}
export interface Snapshot { start: string; end: string; asOf: string; winDays: number; members: Member[] }

const DAY = 864e5;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (s: string) => new Date(`${s}T00:00:00Z`);
const shift = (s: string, n: number) => iso(new Date(utc(s).getTime() + n * DAY));
const days = (a: string, b: string) => Math.round((utc(b).getTime() - utc(a).getTime()) / DAY) + 1;
/** The period of the same length just before this one; whole months step back by whole months. */
export function before(start: string, end: string): { start: string; end: string } {
  const s = utc(start), e = utc(end);
  if (s.getUTCDate() === 1 && shift(end, 1).endsWith('-01')) {
    const n = (e.getUTCFullYear() - s.getUTCFullYear()) * 12 + e.getUTCMonth() - s.getUTCMonth() + 1;
    return { start: iso(new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth() - n, 1))), end: shift(start, -1) };
  }
  return { start: shift(start, -days(start, end)), end: shift(start, -1) };
}

export function segmentOf(m: Member, winDays: number): Segment {
  if (m.isNew) return 'New';
  if (m.lastBefore && m.firstIn && days(m.lastBefore, m.firstIn) - 1 > 90) return 'Back after a break';
  const week = m.win / (winDays / 7);
  return week >= 2 ? 'Loyal' : week >= 1 ? 'Regular' : 'Occasional';
}

export async function snapshot(req: Req): Promise<Snapshot> {
  const db = await warehouse();
  const q = req.locations.map(() => '?').join(', ');
  const at = (c: string) => (req.locations.length ? ` and ${c} in (${q})` : '');
  const last = await db.one<{ d: string | null }>(`select max(session_ts)::date::varchar d from fct_visits where attended and session_ts::date between ?::date and ?::date`, [req.start, req.end]);
  const asOf = last?.d ?? req.end;
  const winDays = Math.max(90, days(req.start, asOf)); const win = shift(asOf, 1 - winDays);
  const F = FORMAT('class_name');
  const rows = await db.all(`
    with v as (select member_id, session_ts, session_ts::date d, attended, late_cancelled, early_cancelled, ${F} fmt from fct_visits
        where member_id is not null and not is_imported and session_ts::date between least(?::date, ?::date) and ?::date${at('location')}),
      p as (select member_id, count(*) filter (where attended and d >= ?::date) visits, count(*) filter (where attended and d >= ?::date) win,
          count(*) filter (where attended and d > ?::date - 30) last30, min(d) filter (where attended and d >= ?::date) first_in,
          count(distinct fmt) filter (where attended and d >= ?::date and fmt <> 'Other') formats,
          count(*) filter (where attended and d >= ?::date and dayofweek(d) in (0, 6)) weekend,
          count(*) filter (where attended and d >= ?::date and (hour(session_ts) between 6 and 9 or hour(session_ts) between 18 and 20)) prime,
          count(*) filter (where d >= ?::date and not coalesce(early_cancelled, false)) bookings, count(*) filter (where d >= ?::date and late_cancelled) late
        from v group by 1),
      n as (select member_id, min(first_visit_ts) first_ts, bool_or(coalesce(visits_post_trial, 0) > 0) came_back, bool_or(coalesce(is_converted, false)) converted,
          arg_min(first_visit_location, first_visit_ts) studio, coalesce(arg_min(${FORMAT('first_visit_class')}, first_visit_ts), 'Other') fmt,
          case when hour(min(first_visit_ts)) < 12 then 'Morning' when hour(min(first_visit_ts)) < 17 then 'Afternoon' else 'Evening' end tod
        from fct_new_clients where is_new_client and first_visit_ts::date between ?::date and ?::date${at('first_visit_location')} group by 1),
      g as (select n.member_id, min(x.session_ts::date) filter (where x.session_ts > n.first_ts) - any_value(n.first_ts)::date gap from n join fct_visits x on x.member_id = n.member_id and x.attended group by 1),
      b as (select member_id, max(session_ts::date) d from fct_visits where attended and session_ts::date < ?::date group by 1),
      s as (select member_id, sum(gross_amount) spend from fct_sales where payment_ts::date between ?::date and ?::date${at('location')} group by 1)
    select coalesce(p.member_id, n.member_id) id, n.member_id is not null is_new, coalesce(p.visits, 0) visits, coalesce(p.win, 0) win, coalesce(p.last30, 0) last30, coalesce(s.spend, 0) spend,
      b.d::varchar last_before, p.first_in::varchar first_in, coalesce(p.formats, 0) formats, coalesce(p.weekend, 0) weekend, coalesce(p.prime, 0) prime, coalesce(p.bookings, 0) bookings, coalesce(p.late, 0) late,
      n.came_back, n.converted, g.gap, n.studio, n.fmt, n.tod
    from (select * from p where visits > 0) p full join n on n.member_id = p.member_id
      left join b on b.member_id = coalesce(p.member_id, n.member_id) left join s on s.member_id = coalesce(p.member_id, n.member_id) left join g on g.member_id = n.member_id`,
  [req.start, win, asOf, ...req.locations, req.start, win, asOf, req.start, req.start, req.start, req.start, req.start, req.start, req.start, req.end, ...req.locations, req.start, req.start, req.end, ...req.locations]);
  const N = (x: unknown) => Number(x ?? 0);
  const S = (x: unknown) => (x === null || x === undefined ? null : String(x));
  return { ...req, asOf, winDays, members: rows.map((r) => ({
    id: String(r.id), isNew: !!r.is_new, visits: N(r.visits), win: N(r.win), last30: N(r.last30), spend: N(r.spend), lastBefore: S(r.last_before), firstIn: S(r.first_in), formats: N(r.formats),
    weekend: N(r.weekend), prime: N(r.prime), bookings: N(r.bookings), late: N(r.late), cameBack: !!r.came_back, converted: !!r.converted, gap: r.gap === null || r.gap === undefined ? null : N(r.gap), studio: S(r.studio), format: S(r.fmt), time: S(r.tod) })) };
}

const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
const ratio = (a: number, b: number) => (b ? a / b : null);
const committed = (s: Snapshot) => s.members.filter((m) => ['Loyal', 'Regular'].includes(segmentOf(m, s.winDays)));
/** Regular and loyal clients whose last 30 days run at half their earlier pace or less. */
export const slowing = (s: Snapshot) => committed(s).filter((m) => m.last30 / 30 <= 0.5 * ((m.win - m.last30) / (s.winDays - 30)));
/** Share of the previous period's regular and loyal clients who visited at all in this one. */
const kept = (was: Snapshot, now: Snapshot) => { const seen = new Set(now.members.filter((m) => m.visits > 0).map((m) => m.id)); const c = committed(was); return c.length ? c.filter((m) => seen.has(m.id)).length / c.length : null; };

type Col = { key: string; label: string; kind: 'dimension' | 'metric'; format?: string };
const SRC = ['Checkins and Bookings (fct_visits)', 'Day End Report › New (fct_new_clients)', 'Sales Analytics › Sales (fct_sales)'];
const result = (title: string, columns: Col[], rows: Record<string, unknown>[], totals?: Record<string, unknown>) => ({ id: 'r_' + crypto.randomUUID().slice(0, 10), kind: 'behaviour', sql: [], title, columns, rows, ...(totals ? { totals } : {}), sources: SRC, notes: [], definitions: [], checks: [], verified: true, rowCount: rows.length });
const table = (title: string, columns: Col[], rows: Record<string, unknown>[], totals: Record<string, unknown>, note?: string): ReportTable | null =>
  (rows.length ? { id: `xt${crypto.randomUUID().slice(0, 6)}`, title, ...(note ? { note } : {}), result: result(title, columns, rows, totals) as unknown as ReportTable['result'] } : null);
const dim = (key: string, label: string): Col => ({ key, label, kind: 'dimension' });
const met = (key: string, label: string, format = 'number'): Col => ({ key, label, kind: 'metric', format });

export const GROUP_NOTE = 'New = first visit in the period. Back after a break = no visit for more than 90 days before. Loyal = 2 or more visits a week, Regular = 1 to 2, Occasional = under 1, measured over the period or the 90 days to its end if that is longer.';

export async function memberBehaviour(req: Req, P: Report['period']): Promise<{ kpis: Kpi[]; tables: ReportTable[]; charts: ReportChart[]; investigate: Investigation[] }> {
  const at = (r: { start: string; end: string }) => snapshot({ ...r, locations: req.locations });
  const prevP = P.prevStart && P.prevEnd ? { start: P.prevStart, end: P.prevEnd } : before(req.start, req.end);
  const now = await at(req), prev = await at(prevP), prev2 = await at(before(prevP.start, prevP.end));
  const ly = P.lyStart && P.lyEnd ? { start: P.lyStart, end: P.lyEnd } : null;
  const lyS = ly ? await at(ly) : null, ly2 = ly ? await at(before(ly.start, ly.end)) : null;
  if (!now.members.length) return { kpis: [], tables: [], charts: [], investigate: [] };
  const has = (s: Snapshot | null): s is Snapshot => !!s && s.members.length > 0;

  /* ── headline numbers ── */
  const kpi = (id: string, label: string, format: string, description: string, f: (s: Snapshot, was: Snapshot) => number | null, better: boolean | null = true): Kpi => {
    const value = f(now, prev), p = has(prev) ? f(prev, prev2) : null, l = has(lyS) && ly2 ? f(lyS, ly2) : null;
    const chg = (x: number | null) => (value === null || x === null ? null : format === 'percent' ? value - x : x ? value / x - 1 : null);
    return { id, label, format, description, higherIsBetter: better ?? undefined, additive: format === 'number', value, prev: p, chg: chg(p), ytd: null, chgYtd: null, ly: l, chgLy: chg(l), series: [], drill: false };
  };
  const inSeg = (s: Snapshot, g: Segment) => s.members.filter((m) => segmentOf(m, s.winDays) === g);
  const visits = (ms: Member[]) => sum(ms, (m) => m.visits);
  const kpis = [
    kpi('mb_committed', 'Regular and loyal clients', 'number', 'Clients averaging at least one visit a week.', (s) => committed(s).length),
    kpi('mb_kept', 'Regulars kept', 'percent', 'Regular and loyal clients of the previous period who visited at least once in this one.', (s, was) => (has(was) ? kept(was, s) : null)),
    kpi('mb_visit_share', 'Visits from regulars', 'percent', 'Share of visits made by regular and loyal clients. A high share means a steady base and also more dependence on it.', (s) => ratio(visits(committed(s)), visits(s.members)), null),
    kpi('mb_back', 'Back after a break', 'number', 'Clients who returned after more than 90 days without a visit.', (s) => inSeg(s, 'Back after a break').length),
    kpi('mb_slowing', 'Regulars slowing down', 'percent', 'Share of regular and loyal clients whose last 30 days ran at half their earlier pace or less.', (s) => ratio(slowing(s).length, committed(s).length), false),
    kpi('mb_multi', 'Use two or more formats', 'percent', 'Share of visiting clients who took classes in at least two of Barre, powerCycle and Strength Lab.', (s) => { const a = s.members.filter((m) => m.visits > 0); return ratio(a.filter((m) => m.formats >= 2).length, a.length); }),
  ];

  /* ── tables ── */
  const totV = visits(now.members), totS = sum(now.members, (m) => m.spend);
  const segs = SEGMENTS.map((g) => ({ g, ms: inSeg(now, g), was: has(prev) ? inSeg(prev, g).length : null }));
  const groups = table('Client groups', [dim('group', 'Group'), met('clients', 'Clients'), met('was', `Clients, ${P.prevLabel}`), met('vpc', 'Visits per client', 'decimal'), met('vshare', 'Share of visits', 'percent'), met('spend', 'Spend per client', 'currency'), met('sshare', 'Share of spend', 'percent')],
    segs.map(({ g, ms, was }) => ({ group: g, clients: ms.length, was, vpc: ratio(visits(ms), ms.length), vshare: ratio(visits(ms), totV), spend: ratio(sum(ms, (m) => m.spend), ms.length), sshare: ratio(sum(ms, (m) => m.spend), totS) })),
    { clients: now.members.length, was: has(prev) ? prev.members.length : null, vpc: ratio(totV, now.members.length), vshare: 1, spend: ratio(totS, now.members.length), sshare: 1 }, GROUP_NOTE);
  const where = new Map(now.members.filter((m) => m.visits > 0).map((m) => [m.id, segmentOf(m, now.winDays)]));
  const move = (ms: Member[]) => { const to = (f: (x?: Segment) => boolean) => ratio(ms.filter((m) => f(where.get(m.id))).length, ms.length);
    return { clients: ms.length, up: to((x) => x === 'Regular' || x === 'Loyal'), occ: to((x) => x === 'Occasional' || x === 'New' || x === 'Back after a break'), gone: to((x) => !x) }; };
  const moves = has(prev) ? table(`What ${P.prevLabel} clients did next`, [dim('group', `Group in ${P.prevLabel}`), met('clients', 'Clients'), met('up', 'Now regular or loyal', 'percent'), met('occ', 'Now occasional', 'percent'), met('gone', 'No visit', 'percent')],
    SEGMENTS.map((g) => ({ group: g, ...move(inSeg(prev, g)) })).filter((r) => r.clients > 0), move(prev.members)) : null;
  const fresh = now.members.filter((m) => m.isNew);
  const band = (m: Member) => (!m.cameBack ? 'Has not come back yet' : m.gap === null || m.gap < 0 ? 'Came back, date not recorded' : m.gap <= 7 ? 'Within 7 days' : m.gap <= 14 ? '8 to 14 days' : m.gap <= 30 ? '15 to 30 days' : 'After 30 days');
  const BANDS = ['Within 7 days', '8 to 14 days', '15 to 30 days', 'After 30 days', 'Came back, date not recorded', 'Has not come back yet'];
  const second = table('New clients: time to second visit', [dim('band', 'Second visit'), met('clients', 'New clients'), met('share', 'Share', 'percent'), met('conv', 'Converted', 'percent')],
    BANDS.map((b) => { const ms = fresh.filter((m) => band(m) === b); return { band: b, clients: ms.length, share: ratio(ms.length, fresh.length), conv: ratio(ms.filter((m) => m.converted).length, ms.length) }; }).filter((r) => r.clients > 0),
    { clients: fresh.length, share: fresh.length ? 1 : null, conv: ratio(fresh.filter((m) => m.converted).length, fresh.length) }, 'Buying and coming back go together, so this does not prove that an early second visit causes conversion.');
  const habit = (ms: Member[]) => { const a = ms.filter((m) => m.visits > 0); return { weekend: ratio(sum(a, (m) => m.weekend), visits(a)), prime: ratio(sum(a, (m) => m.prime), visits(a)), multi: ratio(a.filter((m) => m.formats >= 2).length, a.length), late: ratio(sum(a, (m) => m.late), sum(a, (m) => m.bookings)) }; };
  const habits = table('Habits by group', [dim('group', 'Group'), met('weekend', 'Weekend visits', 'percent'), met('prime', 'Peak-hour visits', 'percent'), met('multi', 'Use 2+ formats', 'percent'), met('late', 'Late-cancel rate', 'percent')],
    segs.filter((s) => s.ms.some((m) => m.visits > 0)).map(({ g, ms }) => ({ group: g, ...habit(ms) })), habit(now.members),
    'Peak hours are 6 to 10 am and 6 to 9 pm.');
  const cRows = segs.flatMap(({ g, ms, was }) => [...(was === null ? [] : [{ group: g, period: P.prevLabel, clients: was }]), { group: g, period: P.label, clients: ms.length }]);
  const cTitle = 'Clients by group';
  const charts: ReportChart[] = [{ id: `xc${crypto.randomUUID().slice(0, 6)}`, title: cTitle, chart: 'bar', y: ['clients'], seriesBy: 'period', result: result(cTitle, [dim('group', 'Group'), dim('period', 'Period'), met('clients', 'Clients')], cRows) as unknown as ReportChart['result'] }];

  return { kpis, charts, tables: [groups, moves, second, habits].filter((t): t is ReportTable => !!t), investigate: await investigate(req, P, now, prev) };
}

/** Patterns that stand out from the numbers but that the numbers cannot explain, each with what to check. */
async function investigate(req: Req, P: Report['period'], now: Snapshot, prev: Snapshot): Promise<Investigation[]> {
  const out: Investigation[] = []; const pc = (x: number) => fmtVal(x, 'percent'); const n = (x: number) => fmtVal(x, 'number');
  const seen = new Set(now.members.filter((m) => m.visits > 0).map((m) => m.id));
  const was = committed(prev), gone = was.filter((m) => !seen.has(m.id));
  if (was.length >= 20 && gone.length / was.length >= 0.05) out.push({ title: 'Regulars who stopped coming', finding: `${n(gone.length)} of ${n(was.length)} regular and loyal clients in ${P.prevLabel} (${pc(gone.length / was.length)}) did not visit at all in ${P.label}.`, check: 'Call them and record the reason: travel, injury, schedule, price, or a trainer or class that changed.' });
  const base = committed(now), slow = slowing(now);
  if (base.length >= 20 && slow.length / base.length >= 0.1) out.push({ title: 'Regulars slowing down', finding: `${n(slow.length)} of ${n(base.length)} regular and loyal clients (${pc(slow.length / base.length)}) came at half their earlier pace or less in the 30 days to ${now.asOf}.`, check: 'Separate holidays and travel from lost habit, and check whether their usual class or trainer changed.' });
  const fresh = now.members.filter((m) => m.isNew);
  if (fresh.length >= 50) {
    const all = fresh.filter((m) => !m.cameBack).length / fresh.length;
    const cuts = ([(m: Member) => m.studio && `at ${m.studio}`, (m: Member) => m.format && `in ${m.format === 'Other' ? 'a hosted class' : m.format}`, (m: Member) => m.time && `in the ${m.time.toLowerCase()}`]).flatMap((f) => {
      const by = new Map<string, Member[]>(); for (const m of fresh) { const k = f(m); if (k) by.set(k, [...(by.get(k) ?? []), m]); }
      return [...by].filter(([, ms]) => ms.length >= 25 && ms.length <= fresh.length * 0.8).map(([k, ms]) => ({ k, n: ms.length, r: ms.filter((m) => !m.cameBack).length / ms.length }));
    }).filter((c) => c.r - all >= 0.08).sort((a, b) => (b.r - all) * b.n - (a.r - all) * a.n);
    if (cuts[0]) out.push({ title: 'Where first visits end', finding: `${pc(cuts[0].r)} of the ${n(cuts[0].n)} new clients whose first visit was ${cuts[0].k} have not come back, against ${pc(all)} of all new clients.`, check: 'Compare the first-visit routine, follow-up speed and who was invited with the groups that return more often.' });
    const noRec = fresh.filter((m) => m.visits === 0).length;
    if (noRec / fresh.length >= 0.03) out.push({ title: 'New clients without a check-in', finding: `${n(noRec)} of ${n(fresh.length)} new clients (${pc(noRec / fresh.length)}) have no attended booking on record in ${P.label}${req.locations.length ? ' at this studio' : ''}.`, check: 'Find out whether the check-in was missed at the desk or the first visit was logged without a booking. It affects every visit count.' });
  }
  const act = now.members.filter((m) => m.visits > 0).sort((a, b) => b.visits - a.visits); const top = act.slice(0, Math.ceil(act.length / 10));
  const share = ratio(sum(top, (m) => m.visits), sum(act, (m) => m.visits)) ?? 0;
  if (act.length >= 100 && share >= 0.35) out.push({ title: 'Visits rest on few clients', finding: `The most frequent 10% of clients (${n(top.length)} people) made ${pc(share)} of all visits.`, check: 'See which classes and trainers depend on them before changing those slots.' });
  const late = act.reduce((a, m) => a + m.late, 0); const lateTop = [...act].sort((a, b) => b.late - a.late).slice(0, Math.ceil(act.length / 20));
  const lShare = ratio(sum(lateTop, (m) => m.late), late) ?? 0;
  if (late >= 100 && lShare >= 0.3) out.push({ title: 'Late cancels come from few people', finding: `5% of clients (${n(lateTop.length)} people) account for ${pc(lShare)} of late cancellations.`, check: 'Check whether the penalty reaches them, and talk to them one by one instead of tightening the rule for everyone.' });
  try {
    const db = await warehouse(); const at = req.locations.length ? ` and ms.location in (${req.locations.map(() => '?').join(', ')})` : '';
    const r = await db.one<{ n: number; idle: number; value: number }>(`with l as (select member_id, max(session_ts::date) d from fct_visits where attended and session_ts::date <= ?::date group by 1)
      select count(distinct ms.member_id) n, count(distinct ms.member_id) filter (where l.d is null or l.d <= ?::date - 30) idle, sum(ms.amount_paid) filter (where l.d is null or l.d <= ?::date - 30) as value
      from fct_memberships ms left join l using (member_id) where ${membershipScopeSql('ms.membership', 'ms.amount_paid')} and ms.start_date <= ?::date - 30 and ms.end_date >= ?::date${at}`, [now.asOf, now.asOf, now.asOf, now.asOf, now.asOf, ...req.locations]);
    const tot = Number(r?.n ?? 0), idle = Number(r?.idle ?? 0);
    if (tot >= 20 && idle / tot >= 0.1) out.push({ title: 'Paying but not visiting', finding: `${n(idle)} of ${n(tot)} members with a running membership (${pc(idle / tot)}) had no visit in the 30 days to ${now.asOf}. They paid ${fmtVal(Number(r?.value ?? 0), 'currency')} for those memberships.`, check: 'Check for freezes first, then contact the rest before the end date, when an unused membership is hardest to renew.' });
  } catch { /* memberships not loaded: leave this check out */ }
  return out.slice(0, 6);
}
