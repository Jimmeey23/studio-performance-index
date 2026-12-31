import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { api } from './api';
import type { Result } from './types';

export interface CatalogMetric { id: string; label: string; dataset: string; format: string; description: string; caveat?: string; higherIsBetter: boolean | null; additive: boolean }
export interface Catalog {
  metrics: CatalogMetric[];
  datasets: { id: string; label: string; table: string; time: string; dimensions: string[]; defaultRule?: string; source: string }[];
  dimensions: Record<string, { label: string; description: string }>;
  rules: Record<string, unknown>;
}
const Ctx = createContext<Catalog | null>(null);
export function CatalogProvider({ children }: { children: ReactNode }) {
  const [c, setC] = useState<Catalog | null>(null);
  useEffect(() => { api<Catalog>('/api/catalog').then(setC).catch(() => {}); }, []);
  return <Ctx.Provider value={c}>{children}</Ctx.Provider>;
}
export const useCatalog = () => useContext(Ctx);
/** +1 when higher is better, -1 when lower is better, 0 unknown. */
export function usePolarity() {
  const c = useCatalog();
  return (key: string) => {
    const id = key.replace(/__(prev|chg)$/, '');
    const m = c?.metrics.find((x) => x.id === id);
    return m?.higherIsBetter === true ? 1 : m?.higherIsBetter === false ? -1 : 0;
  };
}

/** Last day covered by a row (its month, week…) or, without one, by the whole result. */
function periodEnd(result: Result, row?: Record<string, unknown> | null): string {
  const end = result.period?.end ?? '';
  if (!row?.period) return end;
  const d = new Date(`${String(row.period).slice(0, 10)}T00:00:00Z`), g = (result.spec?.grain as string) ?? 'month';
  const next = g === 'day' || g === 'week' ? Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + (g === 'week' ? 7 : 1))
    : Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (g === 'year' ? 12 : g === 'quarter' ? 3 : 1), 1);
  const e = isFinite(next) ? new Date(next - 864e5).toISOString().slice(0, 10) : end;
  return end && end < e ? end : e;
}
/**
 * Judges a change: +1 good, -1 bad, 0 neutral. A figure that is still settling (recent conversion, renewals in grace…)
 * is never coloured for a move that time alone explains; `settling` says when that is the reason.
 */
export function useJudge(result: Result) {
  const polarity = usePolarity();
  const settling = (key: string, change: unknown, row?: Record<string, unknown> | null) => {
    const n = Number(change), s = result.columns.find((c) => c.kind === 'metric' && c.key === key)?.settles;
    return !!s && !!n && (n < 0 ? 'low' : 'high') === s.side && periodEnd(result, row) >= s.from;
  };
  const judge = (key: string, change: unknown, row?: Record<string, unknown> | null): 1 | -1 | 0 => {
    const v = (change === null || change === undefined ? 0 : Number(change)) * polarity(row?.metric_id ? String(row.metric_id) : key);
    return !v || !isFinite(v) || settling(key, change, row) ? 0 : v > 0 ? 1 : -1;
  };
  return { judge, settling };
}
