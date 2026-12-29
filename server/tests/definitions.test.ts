/** The official definitions of conversion and renewal, on a few made-up clients. Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'p57-test-'));
process.env.LOG_LEVEL = 'silent';
const { warehouse } = await import('../src/warehouse/db.js');
const { buildModels } = await import('../src/warehouse/models.js');
const { runMetricsQuery } = await import('../src/semantic/engine.js');
const { renewalAnalysis } = await import('../src/analytics/analyses.js');

const db = await warehouse();
const table = async (name: string, rows: Record<string, string>[], cols: string) => {
  const cs = cols.split(/\s+/);
  await db.exec(`create table ${name} as select * from (values ${rows.map((r, i) => `(${i + 1}, ${cs.map((c) => `'${r[c] ?? ''}'`).join(', ')})`).join(', ')}) t(_row_num, ${cs.map((c) => `"${c}"`).join(', ')})`);
};
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

let id = 0;
const sales: string[] = [];
const sale = (member: string, ts: string, category: string, product: string, value = 1000) => sales.push(`('i${++id}', '${member}', '${member}', timestamp '${ts}', date '${ts.slice(0, 10)}', '${category}', '${product}', ${value}::double)`);
const V = '2025-03-10 09:00:00';
const newClients: [string, string, boolean, () => void][] = [
  ['late', 'Studio Open Barre Class', true, () => sale('late', '2026-11-01 10:00:00', 'Memberships', '1 Month Unlimited')],
  ['single', 'Studio Open Barre Class', true, () => sale('single', '2025-03-20 10:00:00', 'Single Classes', 'Single Class')],
  ['walkin2', '', true, () => { sale('walkin2', '2025-03-10 08:50:00', 'Single Classes', 'Barre 57'); sale('walkin2', '2025-03-15 08:50:00', 'Single Classes', 'Barre 57'); }],
  ['sameday', 'New Client Intro Pack', true, () => sale('sameday', '2025-03-10 10:30:00', 'Class Packages', '4 Class Package')],
  ['paidlate', 'Studio Single Class', false, () => sale('paidlate', '2025-03-10 09:20:00', 'Single Classes', 'Single Class')],
  ['walkinlate', '', false, () => sale('walkinlate', '2025-03-10 09:05:00', 'Single Classes', 'Barre 57')],
  ['before', 'Studio 4 Class Package', false, () => sale('before', '2025-03-09 10:00:00', 'Class Packages', '4 Class Package')],
  ['intro', 'Studio Open Barre Class', false, () => sale('intro', '2025-03-12 10:00:00', 'Intro Offers', 'Newcomer 2 Week Unlimited')],
  ['retail', 'Studio Open Barre Class', false, () => sale('retail', '2025-03-12 10:00:00', 'Retail', 'Socks')],
  ['none', 'Studio Open Barre Class', false, () => {}],
];
newClients.forEach(([, , , f]) => f());

const E = '2025-06-30';
/** member, sheet status, end date, expected status, purchases */
const memberships: [string, string, string, string, () => void][] = [
  ['day60', 'Lapsed', E, 'Renewed', () => sale('day60', '2025-08-29 20:00:00', 'Class Packages', '8 Class Package')],
  ['day61', 'Renewed', E, 'Lapsed', () => sale('day61', '2025-08-30 08:00:00', 'Class Packages', '8 Class Package')],
  ['early', 'Lapsed', E, 'Renewed', () => sale('early', '2025-06-20 08:00:00', 'Memberships', '1 Month Unlimited')],
  ['oneclass', 'Lapsed', E, 'Renewed', () => sale('oneclass', '2025-07-20 08:00:00', 'Single Classes', 'Single Class')],
  ['socks', 'Renewed', E, 'Lapsed', () => sale('socks', '2025-07-02 08:00:00', 'Retail', 'Socks')],
  ['ownsale', 'Renewed', E, 'Lapsed', () => {}],
  ['frozen', 'Frozen', E, 'Frozen', () => {}],
  ['open', 'Lapsed', day(-59), 'Grace Period', () => {}],
  ['history', 'Renewed', '2023-05-01', 'Renewed', () => {}],
];
memberships.forEach(([m, , end, , f]) => { if (end === E) sale(m, '2025-06-01 10:00:00', 'Memberships', '1 Month Unlimited'); f(); });

await db.exec(`create table fct_sales as select * from (values ${sales.join(', ')}) t(sale_item_id, member_id, paying_member_id, payment_ts, payment_date, category, product, item_value)`);
await table('raw_new_clients', newClients.map(([m, trial]) => ({ member_id: m, first_visit_date: V, membership_used: trial, is_new: 'New - Trial Class', conversion_status: 'Not Converted' })),
  'member_id first_name last_name email phone_number first_visit_date first_visit_entity_name first_visit_type first_visit_location membership_used home_location trainer_name is_new conversion_status retention_status first_purchase_date first_purchase_post_trial first_purchase_value ltv visits_post_trial no_of_visits last_visit_date');
await table('raw_memberships', memberships.map(([m, status, end]) => ({ member_id: m, status, end_date: end, start_date: end === E ? '2025-06-01' : '2023-04-01', purchase_date: end === E ? '2025-06-01 10:00:00' : end < '2024' ? '2023-04-01 10:00:00' : day(-90), membersh_type: 'Studio 1 Month Unlimited Membership', amount_paid: '15000' })),
  'member_name member_id host_id status membersh_type purchase_date start_date end_date amount_paid sold_by');
const report = await buildModels(db);

test('models build', () => assert.deepEqual(report.filter((r) => ['fct_new_clients', 'fct_memberships'].includes(r.model)).map((r) => r.error ?? r.status), ['built', 'built']));
for (const [m, , want] of newClients) test(`conversion: ${m} is ${want ? 'converted' : 'not converted'}`, async () =>
  assert.equal((await db.one(`select is_converted c from fct_new_clients where member_id = '${m}'`))?.c, want));
for (const [m, , , want] of memberships) test(`renewal: ${m} is ${want}`, async () =>
  assert.equal((await db.one(`select status s from fct_memberships where member_id = '${m}'`))?.s, want));
test('renewal rate counts closed windows only and matches the renewal analysis', async () => {
  const r = (await runMetricsQuery({ metrics: ['sheet_renewal_rate', 'churn_rate'], start: '2025-06-01', end: '2025-06-30' })).rows[0];
  assert.equal(r.sheet_renewal_rate, 0.5); assert.equal(r.churn_rate, 0.5);
  assert.equal((await renewalAnalysis({ start: '2025-06-01', end: '2025-06-30', group_by: 'none' })).totals?.renewal_rate, 0.5);
  const open = (await runMetricsQuery({ metrics: ['sheet_renewal_rate', 'renewed_so_far_rate', 'grace_memberships'], start: day(-59), end: day(-59) })).rows[0];
  assert.deepEqual([open.sheet_renewal_rate, open.renewed_so_far_rate, open.grace_memberships], [null, 0, 1]);
});
