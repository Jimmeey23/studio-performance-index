/**
 * Saved Executive Performance Reviews: the computed review and its AI commentary,
 * stored per part (glance + each section) so a part is written once and reused.
 */
import { appDb, parseJson, ddl } from '../store/app.js';
import { briefVerdict, type Review, type ReviewAI, type WriteContext } from './review.js';
import { nextPhoto } from './reviewEdits.js';

let ready = false;
async function db() {
  const d = await appDb();
  if (!ready) { await ddl(d, `create table if not exists exec_reviews(id varchar primary key, user_id varchar, req_key varchar, label varchar, scope varchar, data json, ai json, created_at timestamp default now(), updated_at timestamp default now());`); ready = true; }
  return d;
}
export const reviewKey = (r: { start: string; end: string; locations: string[] }) => `${r.start}|${r.end}|${[...r.locations].sort().join(',')}`;
export interface SavedReview { review: Review; ai: ReviewAI; created_at: string; updated_at: string }
type Row = { data: string; ai: string | null; created_at: string; updated_at: string };
const cols = `data, ai, created_at::varchar created_at, updated_at::varchar updated_at`;
/** reviews saved before the executive-brief verdict existed get it computed on read (pure function of the stored KPIs) */
const withBrief = (rv: Review): Review => (rv.brief || !Array.isArray(rv.sections) ? rv : { ...rv, brief: briefVerdict(rv.sections, rv.period) });
const hydrate = (r: Row | null | undefined): SavedReview | null => (r ? { review: withBrief(parseJson<Review>(r.data)), ai: r.ai ? parseJson<ReviewAI>(r.ai) : { sections: {} }, created_at: r.created_at, updated_at: r.updated_at } : null);

export async function findByKey(uid: string, key: string) { return hydrate(await (await db()).one<Row>(`select ${cols} from exec_reviews where user_id = ? and req_key = ? order by created_at desc limit 1`, [uid, key])); }
export async function latest(uid: string) { return hydrate(await (await db()).one<Row>(`select ${cols} from exec_reviews where user_id = ? order by updated_at desc limit 1`, [uid])); }
/** Public read by link (no user check) — review links are shareable without sign-in. */
export async function byIdPublic(id: string) { return hydrate(await (await db()).one<Row>(`select ${cols} from exec_reviews where id = ?`, [id])); }
export async function byId(uid: string, id: string) { return hydrate(await (await db()).one<Row>(`select ${cols} from exec_reviews where user_id = ? and id = ?`, [uid, id])); }
export async function list(uid: string) {
  return (await db()).all<{ id: string; label: string; scope: string; created_at: string; updated_at: string; ai_parts: number }>(`select id, label, scope, created_at::varchar created_at, updated_at::varchar updated_at,
    coalesce(len(json_keys(ai, '$.sections')), 0) + case when json_extract(ai, '$.glance') is null then 0 else 1 end as ai_parts from exec_reviews where user_id = ? order by created_at desc limit 100`, [uid]);
}
export async function saveNew(uid: string, key: string, rv: Review) {
  const recent = await (await db()).all<{ p: number | null }>(`select cast(json_extract(data, '$.cover.photo') as integer) p from exec_reviews order by created_at desc limit 30`);
  rv.cover.photo = nextPhoto(recent.map((r) => r.p));
  await (await db()).all(`insert into exec_reviews(id, user_id, req_key, label, scope, data, ai) values (?, ?, ?, ?, ?, ?, ?)`, [rv.id, uid, key, rv.period.label, rv.scope, JSON.stringify(rv), JSON.stringify({ sections: {} })]);
}
export async function saveAi(id: string, ai: ReviewAI) { await (await db()).all(`update exec_reviews set ai = ?, updated_at = now() where id = ?`, [JSON.stringify(ai), id]); }
/** What the last review of an earlier period (same studios) asked for, so the next one can say whether it worked. */
export async function previousActions(rv: Review): Promise<WriteContext['previous']> {
  const r = await (await db()).one<{ label: string; ai: string | null }>(`select label, ai from exec_reviews where scope = ? and id <> ? and json_extract_string(data, '$.request.end') < ? order by json_extract_string(data, '$.request.end') desc, created_at desc limit 1`, [rv.scope, rv.id, rv.request.start]);
  if (!r?.ai) return undefined;
  const sections = Object.values(parseJson<ReviewAI>(r.ai).sections ?? {});
  return { label: r.label, actions: sections.flatMap((s) => (s.recommendations ?? []).filter((x) => x.priority === 'high').map((x) => `${x.title}${x.kpi ? ` (measure: ${x.kpi})` : ''}`)).slice(0, 12) };
}
export async function touch(uid: string, id: string) { await (await db()).all(`update exec_reviews set updated_at = now() where id = ? and user_id = ?`, [id, uid]); }
export async function remove(uid: string, id: string) { await (await db()).all(`delete from exec_reviews where id = ? and user_id = ?`, [id, uid]); }

/** Serialises read-modify-write updates of one review's AI/extras blob (shared by routes and background jobs). */
export const reviewLocks = new Map<string, Promise<unknown>>();
export function locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const run = (reviewLocks.get(id) ?? Promise.resolve()).then(fn);
  reviewLocks.set(id, run.catch(() => {}));
  return run;
}
