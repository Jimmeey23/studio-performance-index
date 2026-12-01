/**
 * Data version — a stamp that changes whenever the warehouse models are rebuilt
 * from new data. Saved reports and reviews record the version they were computed
 * on; a saved copy whose version no longer matches is stale and is recomputed
 * (or flagged) so no tab ever shows numbers from an older snapshot as current.
 */
import { warehouse } from './db.js';

let cached: { at: number; v: string } | null = null;

export async function dataVersion(): Promise<string> {
  if (cached && Date.now() - cached.at < 30e3) return cached.v;
  const db = await warehouse();
  let v = '';
  try {
    if (await db.tableExists('_data_version')) v = String((await db.one<{ v: string }>(`select v from _data_version limit 1`))?.v ?? '');
    else if (await db.tableExists('_model_build')) v = String((await db.one<{ v: string }>(`select max(built_at)::varchar v from _model_build`))?.v ?? '');
  } catch { /* empty warehouse */ }
  cached = { at: Date.now(), v };
  return v;
}
export const resetDataVersion = () => { cached = null; };
/** A saved snapshot is current only when it carries the live data version. */
export const isStale = (saved: string | undefined | null, live: string) => !!live && saved !== live;
