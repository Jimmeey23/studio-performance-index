/** Verdicts and the number checker. Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.LOG_LEVEL = 'silent';
const { verifyNarrative } = await import('../src/ai/verify.js');
const { judge, sectionTakeaways } = await import('../src/report/takeaways.js');
const { briefVerdict } = await import('../src/report/review.js');
const { unsettled, metricById } = await import('../src/semantic/metrics.js');
type Kpi = Parameters<typeof judge>[1][number];

const P = { start: '2026-10-01', end: '2026-10-31', days: 31, label: 'Oct-2026', prevLabel: 'Sep-2026', lyLabel: 'Oct-2025', ytdLabel: '2026 avg' } as Parameters<typeof judge>[3];
const kpi = (id: string, value: number | null, chg: number | null, chgLy: number | null, more: Partial<Kpi> = {}): Kpi => {
  const m = metricById.get(id)!;
  return { id, label: m.label, format: m.format, description: '', higherIsBetter: m.higherIsBetter, additive: !!m.additive, value, prev: value, ly: value, ytd: value, chg, chgLy, chgYtd: chg, series: [], ...more } as Kpi;
};
const area = (id: string, kpis: Kpi[]) => ({ id, title: id, kpis }) as unknown as Parameters<typeof briefVerdict>[0][number];

test('brief and section page give the same verdict', () => {
  // 3–5% moves: the old brief ignored them while the section page counted them
  const cases: [string, Kpi[], string][] = [
    ['sales', [kpi('revenue', 100, -0.04, -0.04), kpi('atv', 10, 0.2, 0.1)], 'watch'],
    ['sales', [kpi('revenue', 100, -0.2, -0.1)], 'off'],
    ['sales', [kpi('revenue', 100, 0.2, 0.1)], 'on'],
    ['sales', [kpi('revenue', 100, 0.01, 0)], 'on'],
  ];
  for (const [id, ks, want] of cases) {
    const c = briefVerdict([area(id, ks)], P).conclusions[0];
    assert.equal(c.status, want);
    assert.ok(c.text.startsWith(judge(id, ks, new Map(), P).verdict.label));
  }
});
test('a lower conversion in a recent month is never judged a decline, a higher one counts', () => {
  const low = [kpi('conversion_rate', 0.15, -0.1, -0.1, { unsettled: 'low' }), kpi('new_clients', 300, 0, 0)];
  assert.equal(judge('funnel', low, new Map(), P).verdict.tone, 'flat');
  const b = briefVerdict([area('funnel', low)], P);
  assert.deepEqual(b.decisions, []);
  assert.ok(sectionTakeaways('funnel', low, new Map(), [], P).takeaways.some((t) => t.kind === 'caveat' && /Not judged yet/.test(t.text)));
  assert.equal(judge('funnel', [kpi('conversion_rate', 0.3, 0.1, 0.1, { unsettled: 'low' })], new Map(), P).verdict.tone, 'up');
  assert.equal(judge('funnel', [kpi('conversion_rate', 0.15, -0.1, -0.1)], new Map(), P).verdict.tone, 'down');
});
test('churn is too early to judge while renewals are open, even if lapsed members read 0', () => {
  const ks = [kpi('sheet_renewal_rate', null, null, null), kpi('lapsed_value', null, null, null, { unsettled: 'low' }), kpi('lapsed_members', 0, -1, -1)];
  const v = judge('churn', ks, new Map(), P).verdict;
  assert.equal(v.label, 'Too early to judge');
  assert.equal(briefVerdict([area('churn', ks)], P).conclusions[0].status, 'watch');
});
test('conversion settles after six months, lapses after 60 days', () => {
  assert.equal(unsettled('conversion_rate', '2026-10-31', '2026-12-29'), 'low');
  assert.equal(unsettled('conversion_rate', '2026-04-30', '2026-12-29'), undefined);
  assert.equal(unsettled('lapsed_members', '2026-10-31', '2026-12-30'), 'low');
  assert.equal(unsettled('lapsed_members', '2026-10-31', '2026-12-31'), undefined);
  assert.equal(unsettled('grace_value', '2026-11-30', '2026-12-29'), 'high');
  assert.equal(unsettled('revenue', '2026-11-30', '2026-12-29'), undefined);
});

const data = [{ columns: [{ key: 'studio', label: 'Studio', kind: 'dimension' }, { key: 'fill_rate', label: 'Fill', kind: 'metric', format: 'percent' }, { key: 'revenue', label: 'Revenue', kind: 'metric', format: 'currency' }],
  rows: [{ studio: 'Bandra', fill_rate: 0.3914, fill_rate__prev: 0.42, revenue: 6051234, revenue__prev: 5950000, revenue__chg: 0.017 }] }];
const bad = (t: string, given = '') => verifyNarrative(t, data, given).unmatched;
test('number checker accepts correctly rounded figures', () => {
  for (const t of ['Fill was 39.1%', 'Fill was 39%', 'Revenue ₹60.5L', 'Revenue ₹60,51,234', 'Revenue ₹0.61 Cr', 'up 1.7%', 'up +1.7% vs last month', 'fill fell 2.9 pp', 'about ₹61 lakh', 'roughly 6,100,000',
    'within 60 days', 'On 5 October 2026 at 7:15', 'Physique 57', 'the 10-15 range']) assert.deepEqual(bad(t), [], t);
});
test('number checker rejects wrong figures', () => {
  for (const t of ['Fill was 39.3%', 'Fill was 40%', 'Revenue ₹60.9L', 'Revenue ₹61,00,000', 'down -1.7%', 'grew 60.5%', 'sold 6,051 units', 'grew 1.7 percentage points to 45 percent']) assert.equal(bad(t).length, 1, t);
});
test('a figure from the question may be repeated', () => {
  assert.equal(bad('To reach ₹75L').length, 1);
  assert.deepEqual(bad('To reach ₹75L', 'How do we get to ₹75L?'), []);
});
