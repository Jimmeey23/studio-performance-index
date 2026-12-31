/** Reads the targets CSV (month, location, metric, target) and says exactly why any row was not loaded. */
import { metricById } from '../semantic/metrics.js';
import { loadRules } from '../warehouse/rules.js';

export interface TargetRow { month: string; location: string; metric: string; target: number }

/** One CSV line into cells; quoted cells may hold commas and doubled quotes. */
export function csvCells(line: string): string[] {
  const out: string[] = []; let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) { if (c !== '"') cur += c; else if (line[i + 1] === '"') { cur += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cur.trim()) { quoted = true; cur = ''; }
    else if (c === ',') { out.push(cur.trim()); cur = ''; }
    else cur += c;
  }
  return [...out, cur.trim()];
}

export function parseTargets(csv: string): { rows: TargetRow[]; skipped: { line: number; reason: string }[] } {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows: TargetRow[] = [], skipped: { line: number; reason: string }[] = [];
  const head = csvCells(lines[0] ?? '').map((x) => x.toLowerCase());
  const lacking = ['month', 'metric', 'target'].filter((h) => !head.includes(h));
  if (lacking.length) return { rows, skipped: [{ line: 1, reason: `the first line must name the columns; missing: ${lacking.join(', ')}` }] };
  const locations = loadRules().locations, at = head.indexOf('location');
  lines.slice(1).forEach((l, i) => {
    if (!l.trim()) return;
    let c = csvCells(l);
    // an unquoted studio name with a comma ("Supreme HQ, Bandra") spills into extra cells: put it back together
    const extra = c.length - head.length;
    if (extra > 0 && at >= 0) c = [...c.slice(0, at), c.slice(at, at + extra + 1).join(', '), ...c.slice(at + extra + 1)];
    const get = (h: string) => c[head.indexOf(h)] ?? '';
    const skip = (reason: string) => { skipped.push({ line: i + 2, reason }); };
    const month = get('month'), metric = get('metric'), named = at >= 0 ? get('location') : '', raw = get('target').replace(/[\u20B9,\s]/g, '');
    if (!/^\d{4}-(0[1-9]|1[0-2])(-\d{2})?$/.test(month)) return skip(`month "${month}" should look like 2026-10`);
    if (!metricById.has(metric)) return skip(`unknown metric "${metric}"`);
    if (!raw || !isFinite(Number(raw))) return skip(`target "${get('target')}" is not a number`);
    const known = !named || /^all$/i.test(named) ? 'All' : locations.find((x) => x.location.toLowerCase() === named.toLowerCase() || x.match.some((m) => named.toLowerCase().includes(m)))?.location;
    if (!known) return skip(`unknown location "${named}"`);
    rows.push({ month: month.slice(0, 7) + '-01', location: known, metric, target: Number(raw) });
  });
  return { rows, skipped };
}
