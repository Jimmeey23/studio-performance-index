/** Admin edits to a review, and the rules for what a reader of the public link receives. Pure functions. */
import type { Review, ReviewAI, ReviewDocEdits } from './review.js';

/** Number of cover photographs in web/src/lib/brand.ts (BRAND.photos). */
export const PHOTOS = 9;
/** The cover for a new review: one that no recent review used, or else the one used longest ago. `recent` is newest first. */
export function nextPhoto(recent: (number | null)[], pick: (n: number) => number = (n) => Math.floor(Math.random() * n)): number {
  const used = recent.filter((x): x is number => x !== null && Number.isFinite(x)).map((x) => ((x % PHOTOS) + PHOTOS) % PHOTOS);
  const last = (i: number) => { const at = used.indexOf(i); return at < 0 ? Infinity : at; };
  const all = Array.from({ length: PHOTOS }, (_, i) => i); const oldest = Math.max(...all.map(last));
  const free = all.filter((i) => last(i) === oldest);
  return free[pick(free.length)];
}

const CUSTOM = /^x_[a-z0-9]{4,20}$/;
/** Parts an admin may write: the summary, the document itself, the review's own sections and sections they added. */
export const editablePart = (rv: Review, part: string) => part === 'glance' || part === 'doc' || CUSTOM.test(part) || rv.sections.some((s) => s.id === part);
export const MAX_EDIT = 1_000_000;

export function applyEdit(ai: ReviewAI, part: string, content: Record<string, unknown>, at: string): ReviewAI {
  const sections = ai.sections ?? {};
  // the page sends the whole part, so an undone change really goes away
  const next = { ...content, edited: true, at };
  if (part === 'glance') return { ...ai, sections, glance: next as unknown as ReviewAI['glance'] };
  if (part === 'doc') return { ...ai, sections, doc: next as ReviewDocEdits };
  return { ...ai, sections: { ...sections, [part]: next as unknown as ReviewAI['sections'][string] } };
}

/** Rewriting a part replaces its text. What an admin added, hid or renamed there stays. */
export const keepLayout = <T extends object>(written: T, prev: unknown): T => { const l = (prev as { layout?: unknown } | undefined)?.layout; return l ? { ...written, layout: l } : written; };

/** Removes what an admin took out, so it is not only invisible on the public page but absent from what the link returns. */
export function withoutRemoved(rv: Review, ai: ReviewAI): { review: Review; ai: ReviewAI } {
  const gone = new Set(ai.doc?.hidden ?? []);
  const hid = (l?: { hidden?: string[] }) => { const h = new Set(l?.hidden ?? []); return (k: string) => h.has(k); };
  const g = hid(ai.glance?.layout);
  const sections = rv.sections.filter((s) => !gone.has(s.id)).map((s) => {
    const h = hid(ai.sections?.[s.id]?.layout);
    return { ...s, kpis: s.kpis.filter((k) => !h(`kpi:${k.id}`)), tables: s.tables.filter((t) => !h(`panel:${t.id}`)), charts: s.charts.filter((c) => !h(`panel:${c.id}`)),
      ...(h('panel:fn') ? { funnels: undefined } : {}), ...(h('panel:hm') ? { heatmap: undefined } : {}), ...(h('panel:sp') ? { spotlight: undefined } : {}), ...(h('panel:fm') ? { formats: undefined } : {}), ...(h('panel:ix') ? { index: undefined } : {}), ...(h('panel:dc') ? { discounts: undefined } : {}), ...(h('investigate') ? { investigate: undefined } : {}), ...(h('actions') ? { ruleActions: [] } : {}), ...(h('takeaways') ? { takeaways: [], ruleFindings: [] } : {}) };
  });
  const aiSections = Object.fromEntries(Object.entries(ai.sections ?? {}).filter(([id]) => !gone.has(id)).map(([id, a]) => {
    const h = hid(a.layout);
    return [id, { ...a, ...(h('summary') ? { summary: '' } : {}), ...(h('takeaways') ? { takeaways: [], insights: [], findings: [] } : {}), ...(h('actions') ? { recommendations: [] } : {}), ...(h('investigate') ? { investigate: [] } : {}) }];
  }));
  const gl = ai.glance;
  const noGlance = gone.has('glance');   // the cover still shows the headline
  return {
    review: { ...rv, sections, scorecard: rv.scorecard.filter((k) => !g(`kpi:${k.id}`)),
      glance: { ...rv.glance, cards: rv.glance.cards.filter((k) => !g(`kpi:${k.id}`)), tables: rv.glance.tables.filter((t) => !g(`panel:${t.id}`)), charts: rv.glance.charts.filter((c) => !g(`panel:${c.id}`)), ...(g('panel:tb') ? { lists: [] } : {}) },
      ...(noGlance ? { glance: { cards: [], charts: [], tables: [], lists: [], notes: {} } as Review['glance'] } : {}),
      cover: { ...rv.cover, headlineKpis: rv.cover.headlineKpis.filter((k) => !g(`kpi:${k.id}`)) }, ...(noGlance || g('panel:studios') ? { studios: undefined } : {}),
      ...(rv.brief ? { brief: { conclusions: rv.brief.conclusions.filter((c) => !gone.has(c.section)), decisions: rv.brief.decisions.filter((d) => !gone.has(d.section)) } } : {}) },
    ai: { ...ai, sections: aiSections, ...(gl ? { glance: { ...gl, highlights: (gl.highlights ?? []).filter((x) => !gone.has(x.section) && !g(`area:${x.section}`)), ...(noGlance || g('summary') ? { summary: '' } : {}), ...(noGlance || g('takeaways') ? { takeaways: [], insights: [] } : {}), ...(noGlance || g('watch') ? { watch: [] } : {}) } } : {}) },
  };
}
