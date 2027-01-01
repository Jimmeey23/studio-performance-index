import test from 'node:test';
import assert from 'node:assert/strict';
import { PHOTOS, applyEdit, editablePart, keepLayout, nextPhoto, withoutRemoved } from '../src/report/reviewEdits.js';
import { segmentOf, before, slowing, type Member, type Snapshot } from '../src/report/memberBehaviour.js';
import { reviewModels } from '../src/ai/models.js';
import { hide, move, put, shownIds, sortSections, take } from '../../web/src/lib/reviewLayout.js';
import type { Review, ReviewAI } from '../src/report/review.js';

const k = (id: string) => ({ id, label: id });
const rv = { sections: [{ id: 'sales', kpis: [k('a'), k('b')], tables: [{ id: 't1' }], charts: [{ id: 'c1' }], funnels: [], takeaways: [1], ruleActions: [1] }, { id: 'churn', kpis: [], tables: [], charts: [] }],
  scorecard: [k('a')], glance: { cards: [k('a')], tables: [], charts: [], lists: [1], notes: {} }, cover: { photo: 1, headlineKpis: [k('a')] }, studios: {}, brief: { conclusions: [{ section: 'churn' }], decisions: [{ section: 'sales' }] } } as unknown as Review;

test('nine reviews in a row get nine different covers, and the next reuses the oldest', () => {
  const recent: number[] = [];
  for (let i = 0; i < PHOTOS; i++) recent.unshift(nextPhoto(recent));
  assert.equal(new Set(recent).size, PHOTOS);
  assert.equal(nextPhoto(recent), recent[PHOTOS - 1]);
});
test('an edit replaces the part, so an undone change does not come back', () => {
  const ai = { sections: { sales: { headline: 'x', layout: { hidden: ['summary'] } } } } as unknown as ReviewAI;
  const next = applyEdit(ai, 'sales', { headline: 'y' }, 'now');
  assert.deepEqual(next.sections.sales, { headline: 'y', edited: true, at: 'now' });
  assert.deepEqual(keepLayout({ headline: 'new' }, ai.sections.sales), { headline: 'new', layout: { hidden: ['summary'] } });
});
test('only real parts can be edited', () => {
  for (const ok of ['glance', 'doc', 'sales', 'x_abc123']) assert.ok(editablePart(rv, ok), ok);
  for (const no of ['__proto__', 'constructor', 'x_', 'nope']) assert.ok(!editablePart(rv, no), no);
});
test('the public link does not return what an admin removed', () => {
  const ai = { doc: { hidden: ['churn'] }, glance: { summary: 's', highlights: [{ section: 'churn', text: 't' }] }, sections: { churn: { summary: 'secret' }, sales: { summary: 's', recommendations: [1], layout: { hidden: ['kpi:a', 'panel:t1', 'actions'] } } } } as unknown as ReviewAI;
  const out = withoutRemoved(rv, ai); const s = out.review.sections[0];
  assert.deepEqual(out.review.sections.map((x) => x.id), ['sales']);
  assert.deepEqual([s.kpis.map((x) => x.id), s.tables, s.ruleActions], [['b'], [], []]);
  assert.deepEqual(out.ai.sections.sales.recommendations, []);
  assert.ok(!JSON.stringify(out.ai.sections).includes('secret'));
  assert.equal(out.ai.glance!.highlights.length, 0); assert.equal(out.review.brief!.conclusions.length, 0);
});
test('removing an element leaves the others in place, and adding puts it back', () => {
  const all = ['a', 'b', 'c', 'd']; const l = take({}, 'kpis', ['a', 'b'], 'a');
  assert.deepEqual(shownIds(all, ['a', 'b'], l, 'kpis'), ['b']);
  assert.deepEqual(shownIds(all, ['a', 'b'], put(l, 'kpis', ['b'], 'a'), 'kpis'), ['b', 'a']);
  assert.deepEqual(move(['a', 'b'], 0, 1), ['b', 'a']); assert.deepEqual(move(['a', 'b'], 0, -1), ['a', 'b']);
  assert.deepEqual(hide(hide({}, 'x'), 'x').hidden, ['x']);
  assert.deepEqual(sortSections([{ id: 'a' }, { id: 'b' }, { id: 'c' }], ['c', 'a']).map((x) => x.id), ['c', 'a', 'b']);
});
test('each client is in exactly one behaviour group', () => {
  const m = (p: Partial<Member>) => ({ isNew: false, win: 0, last30: 0, lastBefore: '2026-09-20', firstIn: '2026-10-02', ...p }) as Member;
  const g = (p: Partial<Member>) => segmentOf(m(p), 91);
  assert.equal(g({ isNew: true, win: 40 }), 'New');
  assert.equal(g({ lastBefore: '2026-05-01', win: 40 }), 'Back after a break');
  assert.deepEqual([g({ win: 26 }), g({ win: 13 }), g({ win: 12 })], ['Loyal', 'Regular', 'Occasional']);
  assert.equal(slowing({ winDays: 91, members: [m({ win: 30, last30: 2 }), m({ win: 30, last30: 10 })] } as unknown as Snapshot).length, 1);
  assert.deepEqual(before('2026-10-01', '2026-12-31'), { start: '2026-07-01', end: '2026-09-30' });
  assert.deepEqual(before('2026-12-10', '2026-12-20'), { start: '2026-11-29', end: '2026-12-09' });
});
test('reviews are written by Opus 5.6 first', () => { assert.equal(reviewModels()[0], process.env.ANTHROPIC_MODEL_REVIEW?.split(',')[0].trim() || 'claude-opus-5-6'); });

test('every area gets at least one action, worded for that area', async () => {
  const { sectionTakeaways } = await import('../src/report/takeaways.js');
  const P = { label: 'Now', prevLabel: 'Before', lyLabel: 'Last year', days: 90 } as never;
  const k = (id: string, chg: number, more = {}) => ({ id, label: id, format: 'percent', value: 0.4, prev: 0.5, chg, chgYtd: chg, chgLy: chg, higherIsBetter: true, ...more }) as never;
  const act = (id: string, ks: never[]) => sectionTakeaways(id, ks, new Map(), [], P).actions;
  const [a, b] = ['trainers', 'formats'].map((id) => act(id, [k('fill_rate', -0.1)]));
  assert.notEqual(a[0].title, b[0].title);
  assert.match(a[0].kpi!, /back to 50/);
  for (const [id, m] of [['sales', 'paying_clients'], ['attendance', 'class_show_up_rate'], ['members', 'mb_committed'], ['funnel', 'second_visit_rate'], ['classes', 'fill_rate'], ['trainers', 'class_average'], ['formats', 'fill_rate'], ['churn', 'grace_members']]) assert.equal(act(id, [k(m, 0)]).length, 1, id);
});
