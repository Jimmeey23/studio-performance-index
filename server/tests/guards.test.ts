/** Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'p57-test-'));
const { Db } = await import('../src/warehouse/db.js');
const { assertSafeSql } = await import('../src/analytics/sqlGuard.js');
const { applyContract } = await import('../src/ingest/load.js');
const { SOURCES } = await import('../src/sources.js');

const db = await Db.open(':memory:');
await db.exec(`create table raw_sales(x int); create table fct_sales(x int, d date); create table dim_client(x int); create table _tab_state(x int)`);

const blocked = [
  'select * from raw_sales', 'select * from fct_sales, raw_sales', 'select * from (raw_sales)', 'select * from/**/raw_sales', 'select * from "raw_sales"',
  'select * from fct_sales a join raw_sales b on true', 'select * from main.raw_sales', 'select * from _tab_state',
  "select * from '/etc/hosts'", "select * from fct_sales, '/etc/hosts'", "select * from ('/etc/hosts')", 'select * from "service-account.json"',
  "select * from read_text('/etc/hosts')", `select * from "read_text"('/etc/hosts')`, "select * from fct_sales, read_csv('x.csv')", "select * from glob('*')",
  "select getenv('HOME')", "select current_setting('threads')", "select * from query('select * from raw_sales')", "select * from query_table('raw_sales')",
  'select * from fct_sales, information_schema.tables', 'select * from duckdb_settings()', 'select * from fct_sales, sqlite_master',
  "select 'raw_sales as (' as t from fct_sales, raw_sales", 'with raw_sales as (select 1) select * from raw_sales',
  'select * from (with raw_sales as (select 1) select 1) z, raw_sales', `with "/etc/hosts" as (select 1) select * from "/etc/hosts"`,
  'select (select count(*) from raw_sales) from fct_sales', 'select * from fct_sales where exists (select 1 from raw_sales)',
  'select x from fct_sales union all select x from raw_sales', 'select 1; select 2', 'drop table fct_sales', "copy fct_sales to 'x.csv'", 'select * from (describe raw_sales)',
];
for (const sql of blocked) test(`blocked: ${sql}`, async () => { await assert.rejects(assertSafeSql(db, sql)); });

const allowed = [
  'select * from fct_sales', 'select a.x from fct_sales a, dim_client b where a.x = b.x', "select 'from raw_sales' as t from fct_sales",
  'with m as (select x, count(*) n from fct_sales group by 1) select * from m join dim_client using (x) order by n desc limit 5',
  "select date_trunc('month', d) m, sum(x) from fct_sales group by all", 'select * from range(5)', 'select unnest([1, 2]) v',
  'select x, sum(x) over (order by d) from fct_sales qualify row_number() over (partition by x) = 1',
];
for (const sql of allowed) test(`allowed: ${sql}`, async () => { await assertSafeSql(db, sql); });

const spec = (table: string) => SOURCES.flatMap((s) => s.tabs).find((t) => t.table === table)!;
test('sales tab with an unknown layout is refused', () => {
  assert.throws(() => applyContract(spec('sales'), { headers: ['Sale Item ID', 'Payment Date', 'Payment Value', 'Cleaned Product'], rows: [['1', '2026-01-01', '5', 'x']] }), /missing column/);
});
test('plain Momence sales export is translated into the standard columns', () => {
  const headers = ['Sale Item ID', 'Member ID', 'Payment Date', 'Payment Value', 'Payment VAT', 'Paid In Money Credits', 'Payment Status', 'Sold By', 'Sale Reference', 'Calculated Location',
    'Discount Value In Currency', 'Cleaned Product', 'Cleaned Category', 'Host Id', 'Sec. Is Voided'];
  const row = (id: string, value: string, credits: string, product: string, category: string, voided = 'FALSE') =>
    [id, 'm1', '2026-10-05 10:00:00', value, '252.00', credits, 'succeeded', '-', '-', 'Kenkere House', '0.00', product, category, '33905', voided];
  const out = applyContract(spec('sales'), { headers, rows: [
    row('1', '1,304.00', '348.00', 'Studio Single Class', 'Sessions/Single Classes'), row('2', '1,652.00', '0.00', 'New Client Intro Pack', 'Class Packages'),
    row('3', '1,652.00', '0.00', 'Studio Private Class', 'Privates', 'TRUE'), row('4', 'n/a', '0.00', 'Gift Card', 'Gift Cards'),
  ] });
  const col = (h: string) => out.rows.map((r) => r[out.headers.indexOf(h)]);
  assert.deepEqual(col('Payment Value (Incl VAT)'), ['1652.00', '1652.00', '1652.00', '']);   // full price: charge plus credits used
  assert.deepEqual(col('Payment Value (Excl VAT)'), ['1400.00', '1400.00', '1400.00', '']);
  assert.deepEqual(col('Main Category'), ['Single Classes', 'Intro Offers', 'Private Training', 'Studio Hire, Credits & Other']);
  assert.deepEqual(col('Payment Status'), ['succeeded', 'succeeded', 'voided', 'succeeded']);
});
test('a tab that suddenly has no rows is refused', () => {
  assert.throws(() => applyContract(spec('ad_daily'), { headers: spec('ad_daily').required!, rows: [] }, 100), /empty/);
});
test('shifted ad columns are refused, correct ones accepted', () => {
  const h = spec('ad_daily').required!;
  const row = (impr: string, clicks: string) => h.map((c) => (c === 'impressions' ? impr : c === 'clicks' ? clicks : '1'));
  assert.throws(() => applyContract(spec('ad_daily'), { headers: h, rows: Array.from({ length: 50 }, () => row('7', '63')) }), /shifted/);
  assert.equal(applyContract(spec('ad_daily'), { headers: h, rows: Array.from({ length: 50 }, () => row('630', '7')) }).rows.length, 50);
});
test('contact details on ad sign-ups are not loaded', () => {
  const h = [...spec('ad_signups').columns!, 'sub_email', 'sub_phone_e164', 'sub_raw'];
  const out = applyContract(spec('ad_signups'), { headers: h, rows: [h.map((c) => c)] });
  assert.ok(!out.headers.some((x) => /email|phone|first_name|last_name|raw/.test(x)));
});

test('every dimension a dataset offers is registered', async () => {
  const { MODELS, DIMENSIONS } = await import('../src/semantic/metrics.js');
  assert.deepEqual(MODELS.flatMap((m) => Object.keys(m.dims).filter((d) => !DIMENSIONS[d]).map((d) => `${m.id}.${d}`)), []);
});
