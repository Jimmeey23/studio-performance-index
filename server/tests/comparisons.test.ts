/** Comparison periods and filters. Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'p57-test-'));
const { addDays, addMonths, bucketEnd, comparisonBuckets, comparisonSpan, mergeSpans } = await import('../src/semantic/periods.js');
const { warehouse } = await import('../src/warehouse/db.js');
const { runDrill, runMetricsQuery } = await import('../src/semantic/engine.js');

const span = (s: string, e: string, m: 'previous_period' | 'previous_year', today?: string) => { const x = comparisonSpan(s, e, m, today); return x && `${x.start}..${x.end}`; };
const ranges: [string, string, 'previous_period' | 'previous_year', string | undefined, string | null][] = [
  ['2026-11-01', '2026-11-30', 'previous_period', undefined, '2026-10-01..2026-10-31'],
  ['2026-09-01', '2026-10-31', 'previous_period', undefined, '2026-07-01..2026-08-31'],
  ['2026-01-01', '2026-03-31', 'previous_period', undefined, '2025-10-01..2025-12-31'],
  ['2026-12-01', '2026-12-29', 'previous_period', undefined, '2026-11-01..2026-11-29'],
  ['2026-12-01', '2026-12-31', 'previous_period', '2026-12-29', '2026-11-01..2026-11-29'],
  ['2026-10-01', '2026-12-31', 'previous_period', '2026-12-29', '2026-07-01..2026-09-29'],
  ['2026-12-01', '2026-12-31', 'previous_year', '2026-12-29', '2025-12-01..2025-12-29'],
  ['2026-03-01', '2026-03-31', 'previous_period', '2026-03-30', '2026-02-01..2026-02-28'],
  ['2026-11-10', '2026-11-16', 'previous_period', undefined, '2026-11-03..2026-11-09'],
  ['2026-12-29', '2027-01-31', 'previous_period', '2026-12-29', '2026-12-28..2026-12-28'],
  ['2026-12-29', '2027-01-31', 'previous_year', '2026-12-29', '2025-12-29..2025-12-29'],
  ['2027-01-01', '2027-01-31', 'previous_period', '2026-12-29', null],
  ['2025-02-01', '2025-02-28', 'previous_year', undefined, '2024-02-01..2024-02-29'],
  ['2024-02-01', '2024-02-29', 'previous_year', undefined, '2023-02-01..2023-02-28'],
  ['2025-02-22', '2025-02-28', 'previous_year', undefined, '2024-02-22..2024-02-28'],
];
for (const [s, e, m, t, want] of ranges) test(`${m} of ${s}..${e}${t ? ` on ${t}` : ''} is ${want}`, () => assert.equal(span(s, e, m, t), want));

test('each bucket of a trend is compared with its own predecessor', () => {
  const b = comparisonBuckets('2026-10-15', '2026-12-31', 'month', 'previous_period', '2026-12-29').map((x) => [x.current, x.start, x.end]);
  assert.deepEqual(b, [['2026-10-01', '2026-09-15', '2026-09-30'], ['2026-11-01', '2026-10-01', '2026-10-31'], ['2026-12-01', '2026-11-01', '2026-11-29']]);
  assert.deepEqual(comparisonBuckets('2026-10-01', '2026-12-31', 'quarter', 'previous_period', '2026-12-29').map((x) => [x.start, x.end]), [['2026-07-01', '2026-09-29']]);
  assert.deepEqual(comparisonBuckets('2026-11-02', '2026-11-15', 'week', 'previous_year').map((x) => [x.current, x.key]), [['2026-11-02', '2025-11-03'], ['2026-11-09', '2025-11-10']]);
  assert.deepEqual(comparisonBuckets('2024-02-28', '2024-03-01', 'day', 'previous_year').map((x) => x.key), ['2023-02-28', '2023-03-01']);
});
test('comparison dates always stay inside the compared bucket', () => {
  for (const grain of ['day', 'week', 'month', 'quarter', 'year'] as const) for (const mode of ['previous_period', 'previous_year'] as const)
    for (let d = '2023-12-20'; d < '2025-04-05'; d = addDays(d, 1)) for (const x of comparisonBuckets(d, addDays(d, 100), grain, mode, addDays(d, 70)))
      assert.ok(x.key <= x.start && x.start <= x.end && x.end <= bucketEnd(x.key, grain), `${grain} ${mode} ${d}: ${JSON.stringify(x)}`);
});
test('spans merge only when they touch', () => assert.deepEqual(
  mergeSpans([{ start: '2026-03-01', end: '2026-03-05' }, { start: '2026-01-01', end: '2026-01-31' }, { start: '2026-02-01', end: '2026-02-10' }]),
  [{ start: '2026-01-01', end: '2026-02-10' }, { start: '2026-03-01', end: '2026-03-05' }]));

/* One sale of ₹1 every day up to today, so revenue equals the number of days read. */
const today = new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const month = today.slice(0, 8) + '01', monthEnd = bucketEnd(month, 'month');
const db = await warehouse();
const { MODELS } = await import('../src/semantic/metrics.js');
/** Adds the display columns drill-down lists; their values do not matter here. */
const withDrillColumns = async (table: string, own: string[]) => {
  const names = new Set(MODELS.find((m) => m.table === table)!.drill.columns.map(([e]) => e.replace(/::\w+$/, '')).filter((e) => /^\w+$/.test(e) && !own.includes(e)));
  for (const n of names) await db.exec(`alter table ${table} add column ${n} varchar`);
};
await db.exec(`create table fct_sales as select d::timestamp + interval 10 hour as payment_ts, 1.0 as gross_amount, 'Barre' as product from range(date '2022-01-01', date '${today}' + 1, interval 1 day) t(d)`);
await withDrillColumns('fct_sales', ['payment_ts', 'gross_amount', 'product']);
await db.exec(`create table fct_leads as select timestamp '2026-05-05 10:00' as created_ts, i as lead_id, case when i < 3 then null when i = 3 then ' ' else 'Kwality' end as location from range(10) t(i)`);
await withDrillColumns('fct_leads', ['created_ts', 'lead_id', 'location']);
const days = (s: string, e: string) => Math.round((Date.parse(e) - Date.parse(s)) / 864e5) + 1;

test('a monthly trend compares with the previous month, not the whole block before', async () => {
  const r = await runMetricsQuery({ metrics: ['revenue'], grain: 'month', start: '2025-03-01', end: '2025-05-31', compare: 'previous_period' });
  assert.deepEqual(r.rows.map((x) => [x.revenue, x.revenue__prev]), [[31, 28], [30, 31], [31, 30]]);
  assert.equal(r.totals?.revenue__prev, 90);
});
test('weekly year-on-year has values', async () => {
  const r = await runMetricsQuery({ metrics: ['revenue'], grain: 'week', start: '2025-11-03', end: '2025-11-16', compare: 'previous_year' });
  assert.deepEqual(r.rows.map((x) => x.revenue__prev), [7, 7]);
});
test('an unfinished month is compared with the same days only', async () => {
  for (const compare of ['previous_period', 'previous_year'] as const) {
    const r = await runMetricsQuery({ metrics: ['revenue'], start: month, end: monthEnd, compare });
    const prev = addMonths(month, compare === 'previous_year' ? -12 : -1);
    assert.equal(r.rows[0].revenue, days(month, today));
    assert.equal(r.rows[0].revenue__prev, today === monthEnd ? days(prev, bucketEnd(prev, 'month')) : Math.min(days(month, today), days(prev, bucketEnd(prev, 'month'))));
    const g = await runMetricsQuery({ metrics: ['revenue'], grain: 'month', start: addMonths(month, -2), end: monthEnd, compare });
    assert.equal(g.rows[2].revenue__prev, r.rows[0].revenue__prev);
  }
});
test('a period that has not started has no comparison', async () => {
  const r = await runMetricsQuery({ metrics: ['revenue'], start: addMonths(month, 2), end: addDays(addMonths(month, 3), -1), compare: 'previous_period' });
  assert.equal(r.rows[0].revenue__prev, null); assert.equal(r.rows[0].revenue__chg, null);
  assert.ok(r.notes.some((n) => /starts after today/.test(n)));
});
test('comparison dates returned for drill-down reproduce the figure', async () => {
  const r = await runMetricsQuery({ metrics: ['revenue'], grain: 'month', start: addMonths(month, -3), end: monthEnd, compare: 'previous_period' });
  for (const row of r.rows) {
    const [start, end] = r.period.comparisons![0].byPeriod![String(row.period).slice(0, 10)];
    assert.equal(Number((await runDrill({ metric: 'revenue', start, end })).metric.value), row.revenue__prev);
  }
});
test('(blank) matches missing and empty values, and can be excluded', async () => {
  const n = async (op: 'in' | 'not_in', values: string[]) => Number((await runMetricsQuery({ metrics: ['leads'], filters: [{ dimension: 'location', op, values }] })).rows[0].leads);
  assert.equal(await n('in', ['(blank)']), 4);
  assert.equal(await n('not_in', ['(blank)']), 6);
  assert.equal(await n('in', ['(blank)', 'kwality']), 10);
  assert.equal(await n('not_in', ['Kwality']), 4);
  assert.equal((await runDrill({ metric: 'leads', filters: [{ dimension: 'location', values: ['(blank)'] }] })).rowCount, 4);
});
test('a filter the data cannot apply is never reported as verified', async () => {
  const filters = [{ dimension: 'teacher', values: ['zzz nobody'] }];
  const r = await runMetricsQuery({ metrics: ['revenue'], start: '2025-03-01', end: '2025-03-31', filters });
  assert.equal(r.verified, false);
  assert.match(r.checks.find((c) => !c.passed)!.detail, /NOT filtered/);
  assert.equal((await runDrill({ metric: 'revenue', filters })).verified, false);
});
