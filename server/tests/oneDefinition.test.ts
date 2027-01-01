/** The same number must not change between tabs. Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'p57-test-'));
process.env.LOG_LEVEL = 'silent';
const { metricById } = await import('../src/semantic/metrics.js');
const { membershipScopeSql } = await import('../src/warehouse/rules.js');
const { DOMAINS, domainById } = await import('../src/ai/domains.js');

test('trainer numbers use the same records and formulas as the schedule and acquisition tabs', () => {
  const same: Record<string, string> = {
    teacher_sessions: 'classes', teacher_customers: 'class_checkins', teacher_avg_class: 'class_average', teacher_empty_rate: 'empty_class_rate',
    teacher_paid: 'class_revenue', teacher_new_clients: 'new_clients', teacher_conversion_rate: 'conversion_rate', teacher_retention_rate: 'retention_rate',
  };
  for (const [a, b] of Object.entries(same)) {
    assert.equal(metricById.get(a)!.model, metricById.get(b)!.model, a);
    assert.equal(metricById.get(a)!.sql, metricById.get(b)!.sql, a);
  }
});

test('new clients by format always include hosted classes, so the parts add up to the total', () => {
  for (const d of DOMAINS) for (const w of d.widgets) {
    const metrics = 'metrics' in w ? w.metrics : 'metric' in w ? [w.metric] : [];
    if (!metrics.includes('new_clients')) continue;
    assert.ok(!(w.filters ?? []).some((f) => f.dimension === 'format' && f.op === 'not_in'), `${d.id} › ${w.title}`);
  }
  // the format profile counts people by first attended class, which is a different group: it must not be shown as new clients
  for (const w of domainById.get('format_economics')!.widgets) if ('metrics' in w) assert.ok(!w.metrics.includes('format_new_clients'), w.title);
});

test('intro single classes are not renewable memberships', () => {
  const sql = membershipScopeSql().toLowerCase();
  assert.ok(sql.includes("'studio single intro class'"));
  assert.ok(sql.includes("'studio single class'"));
});
