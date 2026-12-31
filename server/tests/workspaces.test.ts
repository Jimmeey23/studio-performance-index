/** Workspace definitions. Runs without any studio data: npm test */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'p57-test-'));
process.env.LOG_LEVEL = 'silent';
const { DOMAINS, LEGACY_WIDGETS, domainById, domainIds } = await import('../src/ai/domains.js');
const { currentDesign } = await import('../src/report/designer.js');

test('churn and renewals share one workspace that old ids lead to', () => {
  assert.ok(!DOMAINS.some((d) => d.id === 'churn' || d.id === 'renewals'));
  assert.deepEqual(domainIds('churn_renewals').sort(), ['churn', 'churn_renewals', 'renewals']);
  const kpis = domainById.get('churn_renewals')!.kpis;
  for (const m of ['sheet_renewal_rate', 'churn_rate', 'memberships_renewed_flag', 'lapsed_memberships']) assert.ok(kpis.includes(m), m);
});

test('elements saved from the old workspaces open the matching element', () => {
  const at = (domain: string, index: number) => {
    const s = currentDesign({ pages: [{ slots: [null, { domain, index }] }] }).pages[0].slots[1]!;
    return domainById.get(s.domain)!.widgets[s.index].title;
  };
  assert.equal(at('churn', 2), 'Churn rate by location');
  assert.equal(at('churn', 3), 'Lapsed value by product family');
  assert.equal(at('churn', 4), 'Renewals and churn by membership');
  assert.equal(at('churn', 5), 'Renewals and churn by location');
  assert.equal(at('churn', 6), 'Win-backs by month');
  assert.equal(at('renewals', 1), 'Renewals by location');
  assert.equal(at('renewals', 2), 'Renewal rate by location');
  assert.equal(at('renewals', 5), 'Sellers by renewals');
  assert.equal(at('renewals', 6), 'Renewals by month');
  for (const m of Object.values(LEGACY_WIDGETS)) assert.equal(domainById.get(m.id)!.widgets[m.widgets.at(-1)!].type, 'mom');
  assert.equal(at('sales', 1), domainById.get('sales')!.widgets[1].title);
});

test('format comparison cards are split by format', () => {
  const k = domainById.get('formats')!.widgets[0];
  assert.ok(k.type === 'kpis' && k.dimension === 'format' && k.metrics.length <= 8);
});
