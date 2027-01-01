/** What an admin changed by hand in one part of a review. Pure helpers; the server mirrors the `hidden` keys in reviewEdits.ts. */
export type CustomBlock =
  | { id: string; kind: 'text'; title: string; text: string }
  | { id: string; kind: 'metric'; label: string; value: string; note: string }
  | { id: string; kind: 'table'; title: string; cols: string[]; rows: string[][] };
export type Layout = { hidden?: string[]; panels?: string[]; kpis?: string[]; labels?: Record<string, string>; blocks?: CustomBlock[] };
export type DocEdits = { photo?: number; labels?: Record<string, string>; hidden?: string[]; order?: string[]; custom?: { id: string; title: string }[] };
type Kind = 'kpis' | 'panels';
const PREFIX: Record<Kind, string> = { kpis: 'kpi:', panels: 'panel:' };

export const newId = (p: string) => `${p}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
export const hide = <T extends { hidden?: string[] }>(l: T, key: string): T => ({ ...l, hidden: [...new Set([...(l.hidden ?? []), key])] });
export const unhide = <T extends { hidden?: string[] }>(l: T, key: string): T => ({ ...l, hidden: (l.hidden ?? []).filter((x) => x !== key) });
export function label<T extends { labels?: Record<string, string> }>(l: T, key: string, text: string): T {
  const labels = { ...(l.labels ?? {}) }; if (text.trim()) labels[key] = text.trim(); else delete labels[key];
  return { ...l, labels };
}
export function move<T>(xs: T[], i: number, d: number): T[] {
  const j = i + d; if (i < 0 || j < 0 || i >= xs.length || j >= xs.length) return xs;
  const out = [...xs]; [out[i], out[j]] = [out[j], out[i]]; return out;
}
/** Ids on the page: the admin's own choice, else the default, without anything removed or no longer present. */
export function shownIds(all: string[], dflt: string[], l: Layout | undefined, kind: Kind): string[] {
  const gone = new Set(l?.hidden ?? []);
  return [...new Set(l?.[kind] ?? dflt)].filter((id) => all.includes(id) && !gone.has(PREFIX[kind] + id));
}
/** Removing keeps the other items as they are, so no replacement slides into the gap. */
export const take = (l: Layout, kind: Kind, shown: string[], id: string): Layout => ({ ...hide(l, PREFIX[kind] + id), [kind]: shown.filter((x) => x !== id) });
export const put = (l: Layout, kind: Kind, shown: string[], id: string): Layout => ({ ...unhide(l, PREFIX[kind] + id), [kind]: [...shown.filter((x) => x !== id), id] });
/** Sections in the admin's order; ones the order does not mention keep their place at the end. */
export function sortSections<T extends { id: string }>(xs: T[], order?: string[]): T[] {
  if (!order?.length) return xs;
  const at = (id: string) => { const i = order.indexOf(id); return i < 0 ? order.length : i; };
  return xs.map((x, i) => ({ x, i })).sort((a, b) => at(a.x.id) - at(b.x.id) || a.i - b.i).map((r) => r.x);
}
