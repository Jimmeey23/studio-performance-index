/** Regressions found in the January 2027 audit. Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'p57-test-'));
process.env.LOG_LEVEL = 'silent';
const { parseTargets } = await import('../src/util/targetsCsv.js');
const { settling, unsettled } = await import('../src/semantic/metrics.js');
const { namesClients } = await import('../src/semantic/engine.js');
const { minClasses } = await import('../src/ai/dashboard.js');
const { warehouse } = await import('../src/warehouse/db.js');
const { MODELS, macros } = await import('../src/warehouse/models.js');
const { loadRules } = await import('../src/warehouse/rules.js');
const { winbackAnalysis } = await import('../src/analytics/analyses.js');

test('targets load for studios whose name has a comma, quoted or not', () => {
  const { rows, skipped } = parseTargets('month,location,metric,target\n2026-12,"Supreme HQ, Bandra",revenue,5500000\n2026-12,Supreme HQ, Bandra,revenue,"55,00,000"\n2026-12,,revenue,1\n');
  assert.deepEqual(skipped, []);
  assert.deepEqual(rows.map((r) => [r.month, r.location, r.target]), [['2026-12-01', 'Supreme HQ, Bandra', 5500000], ['2026-12-01', 'Supreme HQ, Bandra', 5500000], ['2026-12-01', 'All', 1]]);
});

test('targets that cannot be loaded say which line and why', () => {
  const { rows, skipped } = parseTargets('month,location,metric,target\nDec 2026,All,revenue,1\n2026-12,All,revenu,1\n2026-12,All,revenue,lots\n2026-12,Atlantis,revenue,1');
  assert.equal(rows.length, 0);
  assert.deepEqual(skipped.map((s) => s.line), [2, 3, 4, 5]);
  assert.match(parseTargets('month,location\n').skipped[0].reason, /metric, target/);
});

test('settling window agrees with unsettled, in the right direction', () => {
  assert.deepEqual(settling('conversion_rate', '2026-12-29'), { side: 'low', from: '2026-07-02' });
  assert.equal(unsettled('conversion_rate', '2026-07-02', '2026-12-29'), 'low');
  assert.equal(unsettled('conversion_rate', '2026-07-01', '2026-12-29'), undefined);
  assert.equal(unsettled('zero_return_rate', '2026-12-01', '2026-12-29'), 'high');
  assert.equal(settling('revenue'), undefined);
});

test('requests that name clients are recognised, aggregates are not', () => {
  assert.ok(namesClients({ metrics: ['revenue'], dimensions: ['client'] }));
  assert.ok(namesClients({ metrics: ['revenue'], filters: [{ dimension: 'client', values: ['1'] }] }));
  assert.ok(namesClients({ include_list: true }));
  assert.ok(!namesClients({ metrics: ['paying_clients', 'new_clients'], dimensions: ['location'] }));
});

test('classes needed before a slot is ranked follow the period length', () => {
  assert.equal(minClasses('2026-12-01', '2026-12-31'), 2);
  assert.equal(minClasses('2026-10-01', '2026-12-31'), 6);
  assert.equal(minClasses('2026-01-01', '2026-12-31'), 6);
});

test('win-backs follow the location filter and count a client once in the total', async () => {
  const db = await warehouse();
  await db.exec(`create table fct_sales as select * from (values
      ('s1','m1',timestamp '2026-10-10',date '2026-10-01','A',100.0), ('s2','m1',timestamp '2026-11-10',date '2026-11-01','A',50.0), ('s3','m2',timestamp '2026-10-12',date '2026-10-01','B',10.0)) t(sale_id,member_id,payment_ts,payment_month,location,gross_amount);
    create table fct_visits as select * from (values ('m1',timestamp '2025-01-01',true), ('m2',timestamp '2025-01-01',true)) t(member_id,session_ts,attended);
    create table dim_client as select * from (values ('A',100,5.0), ('B',100,5.0)) t(home_location,days_since_last_visit,lifetime_revenue)`);
  const all = await winbackAnalysis({ start: '2026-10-01', end: '2026-11-30' });
  const a = await winbackAnalysis({ start: '2026-10-01', end: '2026-11-30', locations: ['A'] });
  assert.equal(Number(all.totals!.winback_clients), 2);
  assert.equal(Number(a.totals!.winback_clients), 1);
  assert.equal(Number(a.totals!.winback_revenue), 150);
  assert.equal((a.extra!.lapsedPool as unknown[]).length, 1);
});

test('one associate keeps one name across logins, and a class waits for check-ins before it counts', async () => {
  const db = await warehouse(), rules = loadRules();
  await db.exec(macros(rules));
  const build = async (name: string, cols: Record<string, string>) => {
    let sql = MODELS.find((m) => m.name === name)!.sql(rules);
    sql = sql.replace(/\{\{\w+:([^}]+)\}\}/g, (_, c: string) => { const k = c.replace(/\?$/, ''); return cols[k] ?? k; });
    return db.all<Record<string, unknown>>(sql);
  };
  await db.exec(`create table raw_sales as select * from (values
      ('pat@studio.test','m1','2026-10-01 10:00:00','100'), ('Pat Smith','m2','2026-11-20 10:00:00','200'), ('info@studio.test','m3','2026-10-01 10:00:00','300'),
      ('gail@studio.test','m4','2026-10-01 10:00:00','5'), ('Gail Jones','m5','2026-11-20 10:00:00','5')) t(sold_by,member_id,payment_date_ist,payment_value_incl_vat);
    create table raw_memberships as select * from (values
      ('Pat Smyth','m1','2026-10-01 10:02:00','100'), ('Pat Smyth','m2','2026-11-20 10:01:00','200'), ('Someone Else','m3','2026-10-01 10:00:00','300')) t(sold_by,member_id,purchase,amount_paid)`);
  const sellers = new Map((await build('dim_seller', {})).map((r) => [r.sold_by_raw, r.seller]));
  assert.equal(sellers.get('pat@studio.test'), 'Pat Smyth');
  assert.equal(sellers.get('Pat Smith'), 'Pat Smyth');
  assert.equal(sellers.get('gail@studio.test'), 'Gail Jones');
  assert.ok(!sellers.has('info@studio.test'), 'one unrelated match is not enough');

  await db.exec(`create table dim_location as select 'A' as location, 'X' as city;
    create table raw_sessions as select * from (values ('1','2026-10-01','09:00','3'), ('2','2026-10-01','10:00','0'), ('3','2026-10-01','11:00','2'), ('4','2026-10-02','09:00','0')) t(sessionid,date,time,checkedin)`);
  const zero = Object.fromEntries(['capacity', 'booked', 'latecancelled', 'nonpaid', 'revenue', 'complimentary', 'memberships', 'packages', 'introoffers', 'singleclasses'].map((c) => [c, "'0'"]));
  const text = Object.fromEntries(['trainerid', 'trainer', 'class', 'sessionname', 'type', 'location'].map((c) => [c, "'A'"]));
  await db.exec('alter table raw_sessions add column _row_num integer default 1');
  const past = new Map((await build('fct_sessions', { ...zero, ...text })).map((r) => [r.session_id, r.is_past]));
  assert.deepEqual([past.get('1'), past.get('2'), past.get('3'), past.get('4')], [true, true, true, false]);
});
