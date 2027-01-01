import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import compression from 'compression';
import express, { type Request, type Response, type NextFunction } from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import multer from 'multer';
import { config, jwtSecretProblem } from './config.js';
import { log } from './util/log.js';
import { warehouse } from './warehouse/db.js';
import { appDb, usingPostgres, createUser, newId, parseJson, getResult, audit } from './store/app.js';
import { answer, hydrateMessage, type StreamEvent } from './ai/orchestrator.js';
import { clearCoverageCache } from './ai/prompt.js';
import { DOMAINS, currentDomainId, domainById, domainIds } from './ai/domains.js';
import { reviewPdf } from './report/pdf.js';
import { allowedEmail, tooManyAttempts, clearAttempts, ADMIN_NAMES } from './allowlist.js';
import { loadAppConfig, saveAppConfig, appConfig, defaults as configDefaults, visibleDomains, type AppConfig } from './store/appConfig.js';
import { MODELS as TIER_MODELS } from './ai/router.js';
import { parseTargets } from './util/targetsCsv.js';
import { catalog, namesClients, runMetricsQuery, runDrill, QueryError } from './semantic/engine.js';
import { buildDashboard } from './ai/dashboard.js';
import { buildReport, getReport, ReportRequestSchema, TOPICS } from './report/build.js';
import * as reportStore from './report/store.js';
import { generateInsights, rulesInsights } from './report/insights.js';
import { buildReview, writeGlance, writeSection, reviewContext, reviewDefinitions, REVIEW_SECTIONS, type ReviewAI } from './report/review.js';
import { MAX_EDIT, applyEdit, editablePart, keepLayout, withoutRemoved } from './report/reviewEdits.js';
import * as reviewStore from './report/reviewStore.js';
import { attachVideo, enqueue, explainersAvailable, videoFile, videoStates } from './report/explainers.js';
import { streamTo, blobConfigured, firstExisting } from './report/blobStore.js';
import { narrationFor } from './report/narration.js';
import { readoutFor } from './report/readoutClips.js';
import { mediaFor } from './report/media.js';
import { dataVersion, isStale, resetDataVersion } from './warehouse/version.js';
import { detectAnomalies, forecast, runSql } from './analytics/analyses.js';
import { syncFromGoogle, syncFromFiles, rebuildOnly, syncInProgress } from './ingest/pipeline.js';
import { SOURCES } from './sources.js';
import { MODELS, outdatedModels } from './warehouse/models.js';
import { loadRules, saveRules } from './warehouse/rules.js';
import { exploreClasses, explorerOptions } from './analytics/classExplorer.js';
import { currentDesign, designerCatalog, renderDesign, fillAi } from './report/designer.js';
import { listDesigns, getDesign, saveDesign, saveRendered, deleteDesign, cachedDashboard, storeDashboard, clearDashboards, getPrefs, setPref } from './store/persist.js';
import { houseKnowledge, saveHouseKnowledge, learnedKnowledge, listNotes, addNote, deleteNote } from './ai/brandBrain.js';

type User = { id: string; email: string; name: string; role: "admin" | "analyst" | "viewer"; [k: string]: unknown };
declare module 'express-serve-static-core' { interface Request { user?: User } }

const app = express();
app.set('trust proxy', 1);
// gzip responses (less egress, faster pages) — but never buffer the streamed AI answers
app.use(compression({ filter: (req, res) => !req.path.startsWith('/api/chat') && !String(res.getHeader('Content-Type') ?? '').includes('event-stream') && compression.filter(req, res) }));
app.use(express.json({ limit: '5mb' }));
app.use(cookieParser());
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 200 * 1024 * 1024 } });

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) =>
  fn(req, res).catch((e: Error) => {
    log.error({ path: req.path, err: e.message }, 'request failed');
    if (!res.headersSent) res.status(e instanceof QueryError ? 400 : Number((e as { status?: number }).status) || 500).json({ error: e.message });
  });

app.get('/api/health', (_req, res) => res.json({ ok: true }));

/* ── auth ─────────────────────────────────────────────────────────────── */
function auth(req: Request, res: Response, next: NextFunction) {
  if (config.authDisabled) { req.user = { id: 'dev', email: 'dev@local', name: 'Developer', role: 'admin' }; return next(); }
  const token = req.cookies?.p57bi ?? (req.headers.authorization ?? '').replace(/^Bearer /, '');
  try {
    const u = jwt.verify(token, config.jwtSecret) as User;
    // The token only says who this is. Role and access come from the user record, so changes apply within a minute.
    currentUser(u.id).then((now) => {
      if (!now || !allowedEmail(now.email)) { res.clearCookie('p57bi'); return res.status(401).json({ error: 'This account no longer has access' }); }
      req.user = now; next();
    }).catch((e) => { log.error({ err: (e as Error).message }, 'could not check the signed-in user'); res.status(503).json({ error: 'Could not check your account. Try again in a moment.' }); });
  } catch { res.status(401).json({ error: 'Not signed in' }); }
}
const userCache = new Map<string, { at: number; user: User | null }>();
async function currentUser(id: string): Promise<User | null> {
  const hit = userCache.get(id);
  if (hit && Date.now() - hit.at < 60_000) return hit.user;
  const user = (await (await appDb()).one<User>(`select id, email, name, role from users where id = ?`, [id])) ?? null;
  userCache.set(id, { at: Date.now(), user });
  return user;
}
/** Record-level data (client names, phones, emails) and free-form queries are not for the viewer role. */
const analystUp = (req: Request, res: Response, next: NextFunction) => (req.user && req.user.role !== 'viewer' ? next() : res.status(403).json({ error: 'Your role can view reports but not client records or SQL. Ask an admin for analyst access.' }));
const adminOnly = (req: Request, res: Response, next: NextFunction) => (req.user?.role === 'admin' ? next() : res.status(403).json({ error: 'Admins only' }));

app.post('/api/auth/login', wrap(async (req, res) => {
  const db = await appDb();
  const ok = allowedEmail(req.body.email); const pw = String(req.body.password ?? '');
  const ipKey = `ip:${req.ip}`; const emKey = `em:${ok?.email ?? String(req.body.email ?? '').toLowerCase()}`;
  if (tooManyAttempts(ipKey, 30) || tooManyAttempts(emKey)) return res.status(429).json({ error: 'Too many sign-in attempts. Try again in 15 minutes.' });
  if (!ok) return res.status(401).json({ error: 'Invalid email or password' });
  let u = await db.one<User & { password_hash: string }>(`select * from users where email = ?`, [ok.email]);
  // first sign-in: provision the account with the team password
  if (!u && config.teamPassword && pw === config.teamPassword) {
    await createUser({ email: ok.email, name: ok.first[0].toUpperCase() + ok.first.slice(1), role: ADMIN_NAMES.has(ok.first) ? 'admin' : 'analyst', password: pw });
    u = await db.one<User & { password_hash: string }>(`select * from users where email = ?`, [ok.email]);
  }
  if (!u || !bcrypt.compareSync(pw, u.password_hash)) return res.status(401).json({ error: 'Invalid email or password' });
  clearAttempts(emKey);
  const user = { id: u.id, email: u.email, name: u.name, role: u.role };
  res.cookie('p57bi', jwt.sign(user, config.jwtSecret, { expiresIn: '14d' }), { httpOnly: true, sameSite: 'lax', secure: req.secure, maxAge: 14 * 864e5 });
  await audit(u.id, 'login', {});
  res.json(user);
}));
app.post('/api/auth/logout', (_req, res) => { res.clearCookie('p57bi'); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => res.json({ ...req.user, authDisabled: config.authDisabled, aiConfigured: !!config.anthropicKey,
  model: `Auto: ${TIER_MODELS.fast.id} / ${TIER_MODELS.balanced.id} / ${TIER_MODELS.deep.id}`,
  models: { fast: TIER_MODELS.fast, balanced: TIER_MODELS.balanced, deep: TIER_MODELS.deep } }));

/* Chapter video explainers (NotebookLM). Status and playback are public with the review link; starting generation needs sign-in. */
app.get('/api/public/review/:id/explainers', wrap(async (req, res) => {
  const id = String(req.params.id); if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).json({ error: 'Not found' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ available: await explainersAvailable(), videos: await videoStates(id) });
}));
app.get('/api/public/review/:id/video/:part', (req, res) => {
  const id = String(req.params.id); const part = String(req.params.part);
  if (!/^rv_[a-z0-9-]{6,}$/i.test(id) || !/^[a-z0-9_-]+$/i.test(part)) return res.status(404).end();
  videoStates(id).then(async (v) => {
    const st = v[part];
    if (st?.status === 'ready' && st.storage === 'blomp' && st.key) return streamTo(st.key, req.headers.range, res, 'video/mp4');
    const f = videoFile(id, part); if (!fs.existsSync(f)) return res.status(404).end();
    res.sendFile(f, { headers: { 'Content-Type': 'video/mp4', 'Cache-Control': 'private, max-age=3600' } });
  }).catch((e) => { log.warn({ err: (e as Error).message }, 'video stream failed'); if (!res.headersSent) res.status(502).end(); });
});
/* Pre-recorded narration (Blomp): manifest + per-clip audio stream. Public with the review link, like the video. */
const narrOf = async (id: string) => {
  const s = await reviewStore.byIdPublic(id); if (!s) return undefined;
  const r = s.review as { scope?: string; period?: { start?: string } };
  return narrationFor(r.scope ?? '', r.period?.start ?? '');
};
app.get('/api/public/review/:id/narration', wrap(async (req, res) => {
  const id = String(req.params.id); if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).json({ error: 'Not found' });
  const n = blobConfigured() ? await narrOf(id) : undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ tracks: n ? n.tracks.map((t) => ({ id: t.id, title: t.title, clips: t.clips.map(({ file: _f, ...c }) => c) })) : [] });
}));
app.get('/api/public/review/:id/narration/:track/:n', (req, res) => {
  const id = String(req.params.id); const tr = String(req.params.track); const i = Number(req.params.n);
  if (!/^rv_[a-z0-9-]{6,}$/i.test(id) || !Number.isInteger(i)) return res.status(404).end();
  narrOf(id).then((n) => {
    const clip = n?.tracks.find((t) => t.id === tr)?.clips[i];
    if (!n || !clip || !blobConfigured()) { res.status(404).end(); return; }
    return streamTo(`${n.root}/${clip.file}`, req.headers.range, res, 'audio/mpeg');
  }).catch((e) => { log.warn({ err: (e as Error).message }, 'narration stream failed'); if (!res.headersSent) res.status(502).end(); });
});
/* Per-paragraph readout clips (Blomp): [id, hash, seconds] list + per-block stream. Public with the review link. */
const readoutOf = async (id: string) => {
  const s = await reviewStore.byIdPublic(id); if (!s) return undefined;
  const r = s.review as { scope?: string; period?: { start?: string } };
  return readoutFor(r.scope ?? '', r.period?.start ?? '');
};
app.get('/api/public/review/:id/readout', wrap(async (req, res) => {
  const id = String(req.params.id); if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).json({ error: 'Not found' });
  const r = blobConfigured() ? await readoutOf(id) : undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ clips: r ? r.clips.map(([bid, hash, , sec]) => [bid, hash, sec]) : [] });
}));
app.get('/api/public/review/:id/readout/:block', (req, res) => {
  const id = String(req.params.id); const block = String(req.params.block);
  if (!/^rv_[a-z0-9-]{6,}$/i.test(id) || !/^[a-z]+-[a-z]+-\d{2,3}$/.test(block)) return res.status(404).end();
  readoutOf(id).then((r) => {
    const clip = r?.clips.find((c) => c[0] === block);
    if (!r || !clip || !blobConfigured()) { res.status(404).end(); return; }
    return firstExisting([r.root, ...(r.alt ?? [])].map((root) => `${root}/${clip[2]}`)).then((key) => {
      if (!key) { log.warn({ block, file: clip[2] }, 'readout clip not found in Blomp'); res.status(404).end(); return; }
      return streamTo(key, req.headers.range, res, 'audio/mpeg');
    });
  }).catch((e) => { log.warn({ err: (e as Error).message }, 'readout stream failed'); if (!res.headersSent) res.status(502).end(); });
});
/* Extra report videos (music-icon playlist, Blomp). Public with the review link; playback sync is owner-driven via the live channel. */
const mediaOf = async (id: string) => {
  const s = await reviewStore.byIdPublic(id); if (!s) return undefined;
  const r = s.review as { scope?: string; period?: { start?: string } };
  return mediaFor(r.scope ?? '', r.period?.start ?? '');
};
app.get('/api/public/review/:id/media', wrap(async (req, res) => {
  const id = String(req.params.id); if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).json({ error: 'Not found' });
  const m = blobConfigured() ? await mediaOf(id) : undefined;
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: m ? m.items.map((x) => ({ title: x.title })) : [] });
}));
app.get('/api/public/review/:id/media/:n', (req, res) => {
  const id = String(req.params.id); const n = Number(req.params.n);
  if (!/^rv_[a-z0-9-]{6,}$/i.test(id) || !Number.isInteger(n) || n < 0) return res.status(404).end();
  mediaOf(id).then((m) => {
    const item = m?.items[n];
    if (!item || !blobConfigured()) { res.status(404).end(); return; }
    return streamTo(item.key, req.headers.range, res, 'video/mp4');
  }).catch((e) => { log.warn({ err: (e as Error).message }, 'media stream failed'); if (!res.headersSent) res.status(502).end(); });
});
/* Public, read-only review by direct link: no sign-in. Everything else (AI, drill-down, editing, the app) stays behind auth. */
app.get('/api/public/review/:id', wrap(async (req, res) => {
  const id = String(req.params.id);
  if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).json({ error: 'Review not found' });
  const s = await reviewStore.byIdPublic(id);
  if (!s) return res.status(404).json({ error: 'Review not found' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ...s, ...withoutRemoved(s.review, s.ai), public: true, definitions: reviewDefinitions(s.review) });
}));
/* Live presenter channel: the review's owner broadcasts what they do (video, scroll, clicks, inputs, pointer,
 * annotations) and every open copy of the report follows over SSE. In-memory, single instance. */
type LiveEv = { t: string; at: number; seq: number; [k: string]: unknown };
const LIVE_TYPES = new Set(['video', 'narr', 'media', 'live', 'scroll', 'click', 'input', 'ptr', 'extras', 'key']);
const SNAPSHOT = new Set(['video', 'narr', 'media', 'live', 'scroll', 'extras', 'ptr']);   // replayed to late joiners
const liveSnap = new Map<string, Map<string, LiveEv>>();
const liveSeq = new Map<string, number>();
const vidSubs = new Map<string, Set<Response>>();
// `sent` (server clock, like `at`) lets a client work out how old a replayed event is: media sync uses it
const pushLive = (id: string, ev: LiveEv) => { const d = `data: ${JSON.stringify({ ...ev, sent: Date.now() })}\n\n`; for (const r of vidSubs.get(id) ?? []) r.write(d); };
app.get('/api/public/review/:id/live', (req, res) => {
  const id = String(req.params.id); if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).end();
  res.setHeader('Content-Type', 'text/event-stream'); res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive'); res.setHeader('X-Accel-Buffering', 'no'); res.flushHeaders();
  const set = vidSubs.get(id) ?? new Set<Response>(); set.add(res); vidSubs.set(id, set);
  const snap = liveSnap.get(id);
  if (snap) for (const t of ['live', 'extras', 'scroll', 'ptr', 'video', 'narr', 'media']) { const ev = snap.get(t); if (ev) res.write(`data: ${JSON.stringify({ ...ev, sent: Date.now() })}\n\n`); }
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  req.on('close', () => { clearInterval(ping); set.delete(res); if (!set.size) vidSubs.delete(id); });
});
app.use('/api', auth);

/* ── chat ─────────────────────────────────────────────────────────────── */
app.post('/api/chat', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  const emit = (e: StreamEvent) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 15000);
  try {
    let context: string | undefined;
    if (typeof req.body.reviewId === 'string') { const sv = await (req.user!.role === 'admin' ? reviewStore.byIdPublic(req.body.reviewId) : reviewStore.byId(req.user!.id, req.body.reviewId)); if (sv) context = reviewContext(sv.review, sv.ai); }
    await answer({ conversationId: req.body.conversationId, userId: req.user!.id, role: req.user!.role, question: String(req.body.question ?? '').slice(0, 4000), emit,
      controls: req.body.controls, domain: req.body.domain && domainById.has(currentDomainId(req.body.domain)) ? currentDomainId(req.body.domain) : undefined, context });
  } catch (e) { emit({ type: 'error', message: (e as Error).message }); }
  clearInterval(ping);
  res.end();
});

app.get('/api/conversations', wrap(async (req, res) => {
  const db = await appDb();
  const ids = typeof req.query.domain === 'string' && req.query.domain ? domainIds(currentDomainId(req.query.domain)) : [];
  res.json(await db.all(`select id, title, pinned, domain, created_at::varchar created_at, updated_at::varchar updated_at from conversations where user_id = ? ${ids.length ? `and domain in (${ids.map(() => '?').join(', ')})` : ''} order by pinned desc, updated_at desc limit 200`, [req.user!.id, ...ids]));
}));
app.get('/api/conversations/:id', wrap(async (req, res) => {
  const db = await appDb();
  const c = await db.one(`select id, title, pinned, user_id, domain from conversations where id = ?`, [req.params.id]);
  if (!c || (c.user_id !== req.user!.id && req.user!.role !== 'admin')) return res.status(404).json({ error: 'Not found' });
  const msgs = await db.all<{ id: string; role: string; display: string; created_at: string }>(`select id, role, display, created_at::varchar created_at from messages where conversation_id = ? order by created_at`, [req.params.id]);
  const out = [];
  for (const m of msgs) out.push({ id: m.id, role: m.role, created_at: m.created_at, ...(await hydrateMessage(parseJson(m.display))) });
  res.json({ ...c, messages: out });
}));
app.patch('/api/conversations/:id', wrap(async (req, res) => {
  const db = await appDb();
  if (req.body.title !== undefined) await db.all(`update conversations set title = ? where id = ? and user_id = ?`, [String(req.body.title).slice(0, 120), req.params.id, req.user!.id]);
  if (req.body.pinned !== undefined) await db.all(`update conversations set pinned = ? where id = ? and user_id = ?`, [!!req.body.pinned, req.params.id, req.user!.id]);
  res.json({ ok: true });
}));
app.delete('/api/conversations/:id', wrap(async (req, res) => {
  const db = await appDb();
  const c = await db.one(`select id from conversations where id = ? and user_id = ?`, [req.params.id, req.user!.id]);
  if (!c) return res.status(404).json({ error: 'Not found' });
  await db.all(`delete from messages where conversation_id = ?`, [req.params.id]);
  await db.all(`delete from conversations where id = ?`, [req.params.id]);
  res.json({ ok: true });
}));

/* ── results / direct queries ─────────────────────────────────────────── */
app.get('/api/results/:id', wrap(async (req, res) => { const r = await getResult(String(req.params.id)); r ? res.json(r) : res.status(404).json({ error: 'Not found' }); }));
app.get('/api/results/:id/csv', wrap(async (req, res) => {
  const r = await getResult(String(req.params.id));
  if (!r) return res.status(404).end();
  const cols = r.columns as { key: string; label: string }[];
  const esc = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [cols.map((c) => esc(c.label)).join(','), ...(r.rows as Record<string, unknown>[]).map((row) => cols.map((c) => esc(row[c.key])).join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${(r.title ?? r.id).replace(/[^\w\- ]+/g, '').slice(0, 60) || 'result'}.csv"`);
  res.send('﻿' + csv);
}));
app.post('/api/query', (req, res, next) => (namesClients(req.body) ? analystUp(req, res, next) : next()), wrap(async (req, res) => res.json(await runMetricsQuery(req.body))));
/* ── SQL console: read-only queries over curated models (same guard as the assistant's run_sql) ── */
app.use('/api/sql', analystUp);
app.get('/api/sql/schema', wrap(async (_req, res) => {
  const db = await warehouse();
  const rows = await db.all<{ table_name: string; column_name: string; data_type: string }>(
    `select table_name, column_name, data_type from information_schema.columns where regexp_matches(table_name, '^(fct|dim|stg)_') order by table_name, ordinal_position`);
  const tables: Record<string, { name: string; type: string }[]> = {};
  for (const r of rows) (tables[r.table_name] ??= []).push({ name: r.column_name, type: r.data_type });
  res.json(Object.entries(tables).map(([name, columns]) => ({ name, columns })));
}));
app.post('/api/sql/assist', wrap(async (req, res) => {
  const { sqlHelper } = await import('./ai/sqlHelper.js');
  const out = await sqlHelper({ request: String(req.body?.request ?? ''), currentSql: req.body?.currentSql ? String(req.body.currentSql) : undefined, history: Array.isArray(req.body?.history) ? req.body.history : [] });
  log.info({ user: req.user?.email, tested: out.tested }, 'sql helper query');
  res.json(out);
}));
app.post('/api/sql', wrap(async (req, res) => {
  const sql = String(req.body?.sql ?? '');
  if (!sql.trim()) return res.status(400).json({ error: 'Enter a query.' });
  if (sql.length > 20_000) return res.status(400).json({ error: 'Query is too long (20,000 characters max).' });
  const t0 = Date.now();
  try {
    const r = await runSql({ sql, purpose: String(req.body?.title ?? '') || 'Custom query', author: 'user' });
    log.info({ user: req.user?.email, rows: r.rowCount, ms: Date.now() - t0 }, 'sql console query');
    res.json({ ...r, ms: Date.now() - t0 });
  } catch (e) {
    if (e instanceof QueryError) throw e;
    // DuckDB parse/binder errors are the user's to fix: return them as 400 with the engine's message.
    res.status(Number((e as { status?: number })?.status) || 400).json({ error: String((e as Error)?.message ?? e).replace(/^Error:\s*/, '') });
  }
}));
app.get('/api/catalog', wrap(async (_req, res) => { const c = catalog(); res.json({ ...c, metrics: c.metrics.filter((m) => !appConfig().metrics?.[m.id]?.hidden), rules: loadRules() }); }));

/* ── insights overview (cached) ───────────────────────────────────────── */
let insightsCache: { at: number; data: unknown } | null = null;
app.get('/api/insights', wrap(async (req, res) => {
  if (insightsCache && Date.now() - insightsCache.at < 30 * 60e3 && !req.query.refresh) return res.json(insightsCache.data);
  const now = new Date(Date.now() + 5.5 * 3600e3);
  const lmStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
  const lmEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
  const safe = async <T,>(f: () => Promise<T>) => { try { return await f(); } catch (e) { return { error: (e as Error).message }; } };
  const data = {
    period: { start: lmStart, end: lmEnd },
    kpis: await safe(() => runMetricsQuery({ metrics: ['revenue', 'paying_clients', 'visits', 'visiting_clients', 'new_clients', 'conversion_rate', 'fill_rate', 'leads'], start: lmStart, end: lmEnd, compare: 'previous_year' })),
    byLocation: await safe(() => runMetricsQuery({ metrics: ['revenue', 'visits', 'new_clients', 'conversion_rate'], dimensions: ['location'], start: lmStart, end: lmEnd, compare: 'previous_year', filters: [{ dimension: 'location', op: 'not_in', values: ['(blank)'] }] })),
    trend: await safe(() => runMetricsQuery({ metrics: ['revenue'], grain: 'month', compare: 'previous_year' })),
    revenueForecast: await safe(() => forecast({ metric: 'revenue', horizon: 3 })),
    anomalies: await safe(() => detectAnomalies({ split_by: 'location' })),
  };
  insightsCache = { at: Date.now(), data };
  res.json(data);
}));

/* ── domain workspaces ────────────────────────────────────────────────── */
app.get('/api/domains', (_req, res) => res.json(visibleDomains().map(({ expert, ...d }) => d)));
const domainCache = new Map<string, { at: number; data: unknown }>();
/** Workspace dashboards: memory first, then the database (survives restarts), then computed and stored. Cleared on data refresh. */
async function domainHandler(req: Request, res: Response) {
  const d = domainById.get(currentDomainId(String(req.params.id)));
  if (!d) return res.status(404).json({ error: 'Unknown workspace' });
  const filters = req.method === 'POST' ? (req.body?.filters ?? {}) : {};
  // the widget setup is part of the key, so a changed workspace is never answered from a dashboard stored before the change
  const key = `${d.id}:${crypto.createHash('sha1').update(JSON.stringify(d.widgets)).digest('hex').slice(0, 10)}${JSON.stringify(filters)}`;
  const fresh = !!req.query.refresh || !!req.body?.refresh;
  const hit = domainCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 12 * 3600e3) return res.json(hit.data);
  if (!fresh) { const stored = await cachedDashboard(key, 24 * 60).catch(() => null); if (stored) { domainCache.set(key, { at: Date.now(), data: stored }); while (domainCache.size > 40) domainCache.delete(domainCache.keys().next().value!); return res.json(stored); } }
  const data = await buildDashboard(d, filters);
  domainCache.set(key, { at: Date.now(), data });
  while (domainCache.size > 40) domainCache.delete(domainCache.keys().next().value!); // bounded memory
  storeDashboard(key, data).catch(() => {});
  res.json(data);
}
app.get('/api/domains/:id', wrap(domainHandler));
app.post('/api/domains/:id', wrap(domainHandler));

/* ── executive report ─────────────────────────────────────────────────── */
app.post('/api/report', wrap(async (req, res) => {
  const uid = req.user!.id; const fresh = !!req.body?.fresh;
  const rq = ReportRequestSchema.parse(req.body);
  if (!fresh) {
    const saved = await reportStore.findByRequest(uid, reportStore.reqKey(rq));
    // reuse a saved report only if it was computed on the current data — otherwise its numbers disagree with the live tabs
    if (saved && !isStale(saved.data.dataVersion, await dataVersion())) return res.json({ ...saved.data, id: saved.id, saved: { insights: saved.insights, layout: saved.layout, created_at: saved.created_at, reused: true, stale: false } });
  }
  const r = await buildReport(rq);
  const prev = await reportStore.latest(uid, rq.kind);     // carry the user's last layout forward (per report kind)
  await reportStore.saveNew(uid, r, req.body?.layout ?? prev?.layout ?? null);
  const { results, ...out } = r;
  res.json({ ...out, saved: { insights: null, layout: req.body?.layout ?? prev?.layout ?? null, created_at: r.generatedAt, reused: false, stale: false } });
}));
app.get('/api/report/topics', (_req, res) => { const o = appConfig().topics ?? {}; res.json(TOPICS.filter((t) => !o[t.id]?.hidden).map((t) => ({ ...t, title: o[t.id]?.title || t.title, blurb: o[t.id]?.blurb || t.blurb }))); });
app.get('/api/report/latest', wrap(async (req, res) => {
  const s = await reportStore.latest(req.user!.id, req.query.kind === 'custom' ? 'custom' : 'executive');
  res.json(s ? { ...s.data, id: s.id, saved: { insights: s.insights, layout: s.layout, created_at: s.created_at, reused: true, stale: isStale(s.data.dataVersion, await dataVersion()) } } : null);
}));
app.get('/api/report/saved', wrap(async (req, res) => res.json(await reportStore.list(req.user!.id, req.query.kind === 'custom' ? 'custom' : 'executive'))));
app.get('/api/report/:id', wrap(async (req, res) => {
  const s = await reportStore.byId(req.user!.id, String(req.params.id));
  if (!s) return res.status(404).json({ error: 'Report not found' });
  res.json({ ...s.data, id: s.id, saved: { insights: s.insights, layout: s.layout, created_at: s.created_at, reused: true, stale: isStale(s.data.dataVersion, await dataVersion()) } });
}));
app.put('/api/report/:id/layout', wrap(async (req, res) => { await reportStore.saveLayout(req.user!.id, String(req.params.id), req.body?.layout ?? null); res.json({ ok: true }); }));
app.delete('/api/report/:id', wrap(async (req, res) => { await reportStore.remove(req.user!.id, String(req.params.id)); res.json({ ok: true }); }));
/** AI commentary is generated once per saved report; a stored copy is always returned unless `fresh` is set. */
app.post('/api/report/:id/insights', wrap(async (req, res) => {
  const uid = req.user!.id; const id = String(req.params.id);
  const saved = await reportStore.byId(uid, id);
  if (saved?.insights && !req.body?.fresh) return res.json({ ...saved.insights, cached: true });
  let r = getReport(id);
  if (!r) {
    if (!saved) return res.status(404).json({ error: 'Report not found — generate it again.' });
    r = await buildReport(saved.data.request);           // server restarted: recompute the numbers behind the saved report
  }
  const tier = ['fast', 'balanced', 'deep'].includes(req.body?.tier) ? req.body.tier : 'balanced';
  const ins = req.body?.rules ? rulesInsights(r) : await generateInsights(r, tier);
  // don't keep a fallback written because the AI call failed — the next open can try again
  const failed = !req.body?.rules && ins.source !== 'ai' && /AI commentary unavailable/.test(ins.executive_summary);
  if (saved && !failed) await reportStore.saveInsights(id, ins);
  res.json(ins);
}));

/* ── executive performance review ─────────────────────────────────────── */
app.get('/api/review/sections', (_req, res) => res.json(REVIEW_SECTIONS));
app.post('/api/review', wrap(async (req, res) => {
  const uid = req.user!.id; const body = { start: req.body?.start, end: req.body?.end, locations: Array.isArray(req.body?.locations) ? req.body.locations : [] };
  const key = reviewStore.reviewKey(body);
  if (!req.body?.fresh) {
    const s = await reviewStore.findByKey(uid, key);
    // a saved review is reused only when computed on the current data; after a sync the numbers are rebuilt
    if (s && !isStale(s.review.dataVersion, await dataVersion())) { await reviewStore.touch(uid, s.review.id); return res.json({ ...s, reused: true, stale: false }); }
  }
  const rv = await buildReview(body);
  await reviewStore.saveNew(uid, key, rv);
  res.json({ review: rv, ai: { sections: {} }, created_at: rv.generatedAt, updated_at: rv.generatedAt, reused: false, stale: false });
}));
/** The landing review is always current: if the data has been refreshed since it was computed, it is rebuilt on the same request. */
app.get('/api/review/latest', wrap(async (req, res) => {
  const uid = req.user!.id; const s = await reviewStore.latest(uid);
  if (!s || !isStale(s.review.dataVersion, await dataVersion())) return res.json(s ? { ...s, stale: false } : null);
  const rv = await buildReview(s.review.request);
  await reviewStore.saveNew(uid, reviewStore.reviewKey(rv.request), rv);
  res.json({ review: rv, ai: { sections: {} }, created_at: rv.generatedAt, updated_at: rv.generatedAt, reused: false, stale: false, rebuiltFrom: s.review.id });
}));
app.get('/api/review/saved', wrap(async (req, res) => res.json(await reviewStore.list(req.user!.id))));
/* Text-based PDF (headless Chromium prints the review's own page) */
app.get('/api/review/:id/pdf', wrap(async (req, res) => {
  const id = String(req.params.id); if (!/^rv_[a-z0-9-]{6,}$/i.test(id)) return res.status(404).json({ error: 'Review not found' });
  const s = await reviewStore.byIdPublic(id); if (!s) return res.status(404).json({ error: 'Review not found' });
  const title = `Performance Review — ${(s.review as { scope?: string }).scope ?? ''} ${(s.review as { period?: { label?: string } }).period?.label ?? ''}`.trim();
  try {
    const brief = req.query.brief === '1';
    const docTitle = brief ? title.replace('Performance Review', 'Executive Brief') : title;
    const pdf = await reviewPdf(`http://127.0.0.1:${config.port}/review/${id}?pdf=1${brief ? '&brief=1' : ''}`, docTitle);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${docTitle.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-').slice(0, 80) || 'review'}.pdf"`);
    res.end(Buffer.from(pdf));
  } catch (e) { res.status(503).json({ error: (e as Error).message }); }
}));
/** Owners open and change their own reviews; admins any review. */
const myReview = (req: Request) => (req.user!.role === 'admin' ? reviewStore.byIdPublic(String(req.params.id)) : reviewStore.byId(req.user!.id, String(req.params.id)));
app.get('/api/review/:id', wrap(async (req, res) => {
  const s = await myReview(req);
  if (!s) return res.status(404).json({ error: 'Review not found' });
  await reviewStore.touch(req.user!.id, s.review.id);   // the last one opened is the one shown next time
  res.json({ ...s, definitions: reviewDefinitions(s.review), stale: isStale(s.review.dataVersion, await dataVersion()) });
}));
app.delete('/api/review/:id', wrap(async (req, res) => { await reviewStore.remove(req.user!.id, String(req.params.id)); res.json({ ok: true }); }));
/** AI commentary per part ('glance' or a section id): written once and reused; `fresh` rewrites that part only. */
const reviewLocks = reviewStore.reviewLocks;
app.post('/api/review/:id/explainers', wrap(async (req, res) => {
  const s = await reviewStore.byId(req.user!.id, String(req.params.id));
  if (!s) return res.status(404).json({ error: 'Review not found' });
  if (!(await explainersAvailable())) return res.status(503).json({ error: 'Video explainers are not set up on this server (install notebooklm-py and set NOTEBOOKLM_AUTH_JSON).' });
  const parts = (Array.isArray(req.body?.parts) ? req.body.parts : ['glance']).filter((p: unknown): p is string => typeof p === 'string' && /^[a-z0-9_-]+$/i.test(p));
  await enqueue(s.review.id, parts, !!req.body?.force);
  res.json({ ok: true, videos: await videoStates(s.review.id) });
}));
app.post('/api/review/:id/live', wrap(async (req, res) => {
  const s = await reviewStore.byId(req.user!.id, String(req.params.id));
  if (!s) return res.status(403).json({ error: 'Only the report owner can present' });
  const b = (req.body ?? {}) as Record<string, unknown>;
  // legacy video payload had no type
  const t = typeof b.t === 'string' ? b.t : 'video';
  if (!LIVE_TYPES.has(t)) return res.status(400).json({ error: 'Unknown event' });
  const id = s.review.id; const seq = (liveSeq.get(id) ?? 0) + 1; liveSeq.set(id, seq);
  const ev: LiveEv = { ...b, t, at: Date.now(), seq };
  if (t === 'video') Object.assign(ev, { part: /^[a-z0-9_-]+$/i.test(String(b.part)) ? String(b.part) : 'glance', open: !!b.open, playing: !!b.playing, t: 'video', time: Math.max(0, Number(b.time ?? 0) || 0) });
  const snap = liveSnap.get(id) ?? new Map<string, LiveEv>(); liveSnap.set(id, snap);
  if (t === 'live' && !b.on) { snap.clear(); }   // presenter stopped: late joiners start fresh
  if (SNAPSHOT.has(t)) snap.set(t, ev);
  pushLive(id, ev); res.json({ ok: true });
}));
/** Upload a ready-made video as the review's single top-of-report video (part 'glance' by default). */
app.post('/api/review/:id/video', upload.single('file'), wrap(async (req, res) => {
  const s = await reviewStore.byId(req.user!.id, String(req.params.id));
  if (!s) return res.status(404).json({ error: 'Review not found' });
  const part = String(req.query.part ?? 'glance');
  if (!/^[a-z0-9_-]+$/i.test(part)) return res.status(400).json({ error: 'Bad part' });
  if (!req.file || !/^video\/mp4$|\.mp4$/i.test(req.file.mimetype + ' ' + req.file.originalname)) return res.status(400).json({ error: 'Upload an MP4 file' });
  await attachVideo(s.review.id, part, req.file.buffer);
  res.json({ ok: true, videos: await videoStates(s.review.id) });
}));
/** Pins (assistant results added to chapters) and annotations — owned by the review's user. */
app.put('/api/review/:id/extras', wrap(async (req, res) => {
  const id = String(req.params.id); const ex = req.body?.extras;
  if (!ex || typeof ex !== 'object' || JSON.stringify(ex).length > 2_000_000) return res.status(400).json({ error: 'extras required (max 2 MB)' });
  const run = (reviewLocks.get(id) ?? Promise.resolve()).then(async () => {
    // any signed-in user can annotate a shared review; only the keys sent are replaced (older clients never wipe ink)
    const cur = await reviewStore.byIdPublic(id); if (!cur) return false;
    const next: Record<string, unknown> = { ...(cur.ai.extras ?? {}) };
    for (const k of ['pins', 'notes', 'ink'] as const) if (Array.isArray(ex[k])) next[k] = ex[k];
    if (ex.speaker && typeof ex.speaker === 'object') next.speaker = ex.speaker;
    await reviewStore.saveAi(id, { ...cur.ai, sections: cur.ai.sections ?? {}, extras: next as typeof cur.ai.extras }); return true;
  });
  reviewLocks.set(id, run.catch(() => {}));
  if (!(await run)) return res.status(404).json({ error: 'Review not found' });
  res.json({ ok: true });
}));
/** Admin inline edits: replace the edited content of one part (summary, document settings, a section, or a section the admin added). */
app.put('/api/review/:id/ai/:part', adminOnly, wrap(async (req, res) => {
  const id = String(req.params.id); const part = String(req.params.part); const content = req.body?.content;
  if (!content || typeof content !== 'object' || Array.isArray(content) || JSON.stringify(content).length > MAX_EDIT) return res.status(400).json({ error: 'content required (max 1 MB)' });
  const status = await reviewStore.locked(id, async () => {
    const cur = await reviewStore.byIdPublic(id); if (!cur) return 404;
    if (!editablePart(cur.review, part)) return 400;
    await reviewStore.saveAi(id, applyEdit(cur.ai, part, content, new Date().toISOString())); return 200;
  });
  if (status !== 200) return res.status(status).json({ error: status === 404 ? 'Review not found' : 'Unknown part' });
  res.json({ ok: true });
}));
app.post('/api/review/:id/ai', wrap(async (req, res) => {
  const id = String(req.params.id); const part = String(req.body?.part ?? '');
  const first = await myReview(req);
  if (!first) return res.status(404).json({ error: 'Review not found' });
  const have = part === 'glance' ? first.ai.glance : first.ai.sections?.[part];
  if (have && !req.body?.fresh && have.source === 'ai') return res.json({ part, content: have, cached: true });
  const cx = { glance: first.ai.glance, previous: await reviewStore.previousActions(first.review).catch(() => undefined) };
  const written = part === 'glance' ? await writeGlance(first.review, cx) : await writeSection(first.review, part, cx);
  // serialise writes per review: parts are generated in parallel but merged one at a time
  const content = await reviewStore.locked(id, async () => {
    const cur = (await reviewStore.byIdPublic(id))!; const ai: ReviewAI = { ...cur.ai, sections: cur.ai.sections ?? {} };
    const old = part === 'glance' ? ai.glance : ai.sections[part];
    if (written.source !== 'ai' && old) return old;   // the writer was unavailable: keep the text that is there
    const next = keepLayout(written, old);
    if (part === 'glance') ai.glance = next as ReviewAI['glance']; else ai.sections = { ...ai.sections, [part]: next as ReviewAI['sections'][string] };
    await reviewStore.saveAi(id, ai); return next;
  });
  res.json({ part, content, cached: false });
}));


/* ── drill-through: item-level records behind any number ──────────────── */
app.post('/api/drill', analystUp, wrap(async (req, res) => res.json(await runDrill(req.body))));
/* app configuration (admin can change every item; everyone gets the applied view) */
app.get('/api/app-config', (_req, res) => { const c = appConfig(); res.json({ nav: c.nav ?? {}, reportTemplates: c.reportTemplates ?? null, analystTemplates: c.analystTemplates ?? null, appName: c.appName ?? null }); });
app.get('/api/admin/config', adminOnly, (_req, res) => { const c = catalog(); res.json({ config: appConfig(), defaults: configDefaults(), topics: TOPICS, dimensions: c.dimensions, datasets: c.datasets }); });
app.put('/api/admin/config', adminOnly, wrap(async (req, res) => {
  await saveAppConfig((req.body?.config ?? {}) as AppConfig, req.user!.email);
  domainCache.clear(); await clearDashboards().catch(() => {});
  await audit(req.user!.id, 'app_config', {});
  res.json({ ok: true, config: appConfig() });
}));
/* every saved item across all users (admin) */
app.get('/api/admin/content', adminOnly, wrap(async (_req, res) => {
  const db = await appDb();
  const [reports, designs, conversations, saved, users] = await Promise.all([
    db.all(`select id, user_id, coalesce(kind, 'executive') kind, coalesce(json_extract_string(data, '$.request.title'), label) title, scope, created_at::varchar created_at from exec_reports order by created_at desc limit 500`).catch(() => []),
    db.all(`select id, user_id, title, updated_at::varchar created_at from report_designs order by updated_at desc limit 500`).catch(() => []),
    db.all(`select id, user_id, title, updated_at::varchar created_at from conversations order by updated_at desc limit 500`).catch(() => []),
    db.all(`select id, user_id, title, created_at::varchar created_at from saved_reports order by created_at desc limit 500`).catch(() => []),
    db.all(`select id, email from users`),
  ]);
  res.json({ reports, designs, conversations, saved, users });
}));
const CONTENT: Record<string, { table: string; title: string; extra?: string[] }> = {
  reports: { table: 'exec_reports', title: 'label' }, designs: { table: 'report_designs', title: 'title' },
  conversations: { table: 'conversations', title: 'title', extra: ['delete from messages where conversation_id = ?', 'delete from results where conversation_id = ?'] }, saved: { table: 'saved_reports', title: 'title' },
};
app.put('/api/admin/content/:type/:id', adminOnly, wrap(async (req, res) => {
  const c = CONTENT[String(req.params.type)]; if (!c) return res.status(404).json({ error: 'Unknown type' });
  await (await appDb()).all(`update ${c.table} set ${c.title} = ? where id = ?`, [String(req.body?.title ?? '').slice(0, 160), String(req.params.id)]);
  res.json({ ok: true });
}));
app.delete('/api/admin/content/:type/:id', adminOnly, wrap(async (req, res) => {
  const c = CONTENT[String(req.params.type)]; if (!c) return res.status(404).json({ error: 'Unknown type' });
  const db = await appDb(); const id = String(req.params.id);
  for (const q of c.extra ?? []) await db.all(q, [id]);
  await db.all(`delete from ${c.table} where id = ?`, [id]);
  await audit(req.user!.id, 'admin_delete', { type: req.params.type, id });
  res.json({ ok: true });
}));
/* users: edit and remove */
app.put('/api/users/:id', adminOnly, wrap(async (req, res) => {
  const db = await appDb(); const id = String(req.params.id); const b = req.body ?? {};
  if (b.role && !['admin', 'analyst', 'viewer'].includes(b.role)) return res.status(400).json({ error: 'Invalid role' });
  if (b.role && b.role !== 'admin' && id === req.user!.id) return res.status(400).json({ error: "You can't remove your own admin rights" });
  if (b.name) await db.all(`update users set name = ? where id = ?`, [String(b.name), id]);
  if (b.email) await db.all(`update users set email = ? where id = ?`, [String(b.email).toLowerCase(), id]);
  if (b.role) await db.all(`update users set role = ? where id = ?`, [b.role, id]);
  if (b.password) { if (String(b.password).length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' }); await db.all(`update users set password_hash = ? where id = ?`, [await bcrypt.hash(String(b.password), 10), id]); }
  userCache.delete(id);
  await audit(req.user!.id, 'user_update', { id, fields: Object.keys(b).filter((k) => k !== 'password') });
  res.json({ ok: true });
}));
app.delete('/api/users/:id', adminOnly, wrap(async (req, res) => {
  const id = String(req.params.id);
  if (id === req.user!.id) return res.status(400).json({ error: "You can't delete your own account" });
  await (await appDb()).all(`delete from users where id = ?`, [id]);
  userCache.delete(id);
  await audit(req.user!.id, 'user_delete', { id });
  res.json({ ok: true });
}));

/* report designer (wireframe reports) */
app.get('/api/designer/catalog', (_req, res) => res.json(designerCatalog()));
app.get('/api/designs', wrap(async (req, res) => { res.json(await listDesigns(req.user!.id)); }));
app.get('/api/designs/:id', wrap(async (req, res) => { const d = await getDesign(req.user!.id, String(req.params.id)); if (!d) return res.status(404).json({ error: 'Not found' }); res.json({ ...d, design: currentDesign(d.design) }); }));
app.post('/api/designs', wrap(async (req, res) => { const id = await saveDesign(req.user!.id, req.body?.id ?? null, req.body?.design ?? {}); res.json({ id }); }));
app.delete('/api/designs/:id', wrap(async (req, res) => { await deleteDesign(req.user!.id, String(req.params.id)); res.json({ ok: true }); }));
app.post('/api/designs/render', wrap(async (req, res) => {
  const r = await renderDesign(req.body?.design ?? {});
  const ai = req.body?.ai ? await fillAi(r, req.body?.tier === 'balanced' || req.body?.tier === 'deep' ? req.body.tier : 'fast') : (req.body?.keepAi ?? {});
  const out = { ...r, ai };
  if (req.body?.id) await saveRendered(req.user!.id, String(req.body.id), out);
  res.json(out);
}));
/* per-user preferences and drafts */
app.get('/api/prefs', wrap(async (req, res) => { res.json(await getPrefs(req.user!.id)); }));
app.put('/api/prefs/:key', wrap(async (req, res) => { await setPref(req.user!.id, String(req.params.key), req.body?.value); res.json({ ok: true }); }));
/* brand knowledge: house notes, data-learned facts and notes the team taught the analyst */
app.get('/api/knowledge', wrap(async (_req, res) => { res.json({ house: houseKnowledge(), learned: await learnedKnowledge(), notes: await listNotes() }); }));
app.put('/api/knowledge/house', adminOnly, wrap(async (req, res) => { saveHouseKnowledge(String(req.body?.markdown ?? '')); res.json({ ok: true }); }));
app.post('/api/knowledge/rebuild', adminOnly, wrap(async (_req, res) => { res.json({ learned: await learnedKnowledge(true) }); }));
app.post('/api/knowledge/notes', analystUp, wrap(async (req, res) => { res.json(await addNote(String(req.body?.text ?? ''), String(req.body?.category ?? 'general'), 'settings', req.user!.email ?? req.user!.id)); }));
app.delete('/api/knowledge/notes/:id', analystUp, wrap(async (req, res) => { await deleteNote(String(req.params.id)); res.json({ ok: true }); }));
app.get('/api/classes/explore/options', wrap(async (_req, res) => { res.json(explorerOptions()); }));
app.post('/api/classes/explore', wrap(async (req, res) => { res.json(await exploreClasses(req.body)); }));
app.get('/api/locations', wrap(async (_req, res) => {
  const r = await runMetricsQuery({ metrics: ['revenue'], dimensions: ['location'], filters: [{ dimension: 'location', op: 'not_in', values: ['(blank)'] }] });
  res.json(r.rows.map((x) => String(x.location)));
}));

/* ── saved reports ────────────────────────────────────────────────────── */
app.get('/api/reports', wrap(async (req, res) => {
  const db = await appDb();
  res.json(await db.all(`select id, title, question, conversation_id, created_at::varchar created_at from saved_reports where user_id = ? order by created_at desc`, [req.user!.id]));
}));
app.post('/api/reports', wrap(async (req, res) => {
  const db = await appDb();
  const m = await db.one<{ display: string; conversation_id: string }>(`select display, conversation_id from messages where id = ?`, [req.body.messageId]);
  if (!m) return res.status(404).json({ error: 'Message not found' });
  const q = await db.one<{ display: string }>(`select display from messages where conversation_id = ? and role = 'user' and created_at < (select created_at from messages where id = ?) order by created_at desc limit 1`, [m.conversation_id, req.body.messageId]);
  const id = newId('rep');
  await db.all(`insert into saved_reports(id, user_id, title, question, conversation_id, message_id, display) values (?, ?, ?, ?, ?, ?, ?)`,
    [id, req.user!.id, String(req.body.title ?? 'Saved report').slice(0, 120), q ? parseJson<{ text: string }>(q.display).text : '', m.conversation_id, req.body.messageId, m.display]);
  res.json({ id });
}));
app.get('/api/reports/:id', wrap(async (req, res) => {
  const db = await appDb();
  const r = await db.one<{ display: string }>(`select * from saved_reports where id = ? and user_id = ?`, [req.params.id, req.user!.id]);
  if (!r) return res.status(404).json({ error: 'Not found' });
  res.json({ ...r, display: await hydrateMessage(parseJson(r.display)) });
}));
/** Re-run every metrics block in a saved report against the latest data. */
app.post('/api/reports/:id/refresh', wrap(async (req, res) => {
  const db = await appDb();
  const r = await db.one<{ display: string }>(`select * from saved_reports where id = ? and user_id = ?`, [req.params.id, req.user!.id]);
  if (!r) return res.status(404).json({ error: 'Not found' });
  const display = await hydrateMessage(parseJson(r.display)) as { blocks?: { result?: { kind: string; spec: unknown; title?: string } }[] };
  let refreshed = 0;
  for (const b of display.blocks ?? []) {
    if (b.result?.kind === 'metrics') { const t = b.result.title; b.result = await runMetricsQuery(b.result.spec) as never; if (t) (b.result as { title?: string }).title = t; refreshed++; }
  }
  res.json({ ...r, display, refreshed });
}));
app.delete('/api/reports/:id', wrap(async (req, res) => {
  const db = await appDb();
  await db.all(`delete from saved_reports where id = ? and user_id = ?`, [req.params.id, req.user!.id]);
  res.json({ ok: true });
}));

/* ── data sources, dictionary, quality, sync ──────────────────────────── */
app.get('/api/sources', wrap(async (_req, res) => {
  const wh = await warehouse();
  const state = (await wh.tableExists('_tab_state')) ? await wh.all(`select raw_table, row_count, col_count, loaded_at::varchar loaded_at, drive_modified from _tab_state`) : [];
  const builds = (await wh.tableExists('_model_build')) ? await wh.all(`select model, status, rows, duplicates, error, built_at::varchar built_at from _model_build`) : [];
  const syncs = (await wh.tableExists('_sync_log')) ? await wh.all(`select id, started_at::varchar started_at, finished_at::varchar finished_at, mode, status from _sync_log order by started_at desc limit 20`) : [];
  res.json({
    sources: SOURCES.map((s) => ({ ...s, url: `https://docs.google.com/spreadsheets/d/${s.spreadsheetId}`, tabs: s.tabs.map((t) => ({ ...t, state: state.find((x) => x.raw_table === `raw_${t.table}`) ?? null })) })),
    models: MODELS.map((m) => ({ name: m.name, grain: m.grain, description: m.description, sourceOfTruth: m.sourceOfTruth, key: m.key, build: builds.find((b) => b.model === m.name) ?? null })),
    syncs, syncing: syncInProgress(), googleConfigured: fs.existsSync(config.googleCredentialsFile),
  });
}));
app.get('/api/dictionary', wrap(async (_req, res) => {
  const wh = await warehouse();
  if (!(await wh.tableExists('_dictionary'))) return res.json([]);
  const rows = await wh.all<{ profile: string }>(`select profile from _dictionary`);
  const raw = (await wh.tableExists('_meta_columns')) ? await wh.all(`select raw_table, position, column_name, original_header from _meta_columns order by raw_table, position`) : [];
  res.json({ models: rows.map((r) => parseJson(r.profile)), rawColumns: raw });
}));
app.get('/api/quality', wrap(async (_req, res) => {
  const wh = await warehouse();
  res.json((await wh.tableExists('_quality')) ? await wh.all(`select check_id, severity, area, value, detail, checked_at::varchar checked_at from _quality order by case severity when 'error' then 0 when 'warning' then 1 else 2 end, area`) : []);
}));
app.get('/api/sync/:id', wrap(async (req, res) => {
  const wh = await warehouse();
  const r = await wh.one<{ details: string }>(`select details from _sync_log where id = ?`, [req.params.id]);
  r ? res.json(parseJson(r.details)) : res.status(404).json({ error: 'Not found' });
}));
const afterSync = () => { resetDataVersion(); insightsCache = null; domainCache.clear(); clearDashboards().catch(() => {}); clearCoverageCache(); learnedKnowledge(true).catch(() => {}); restoreTargetsNow(); };
const restoreTargetsNow = () => { if (usingPostgres()) warehouse().then(async (wh) => { await wh.exec(`create table if not exists app_targets(month date, location varchar, metric varchar, target double)`); await restoreTargets(wh); }).catch(() => {}); };
restoreTargetsNow();
app.post('/api/sync', adminOnly, wrap(async (req, res) => { const r = await syncFromGoogle({ force: !!req.body.force }); afterSync(); await audit(req.user!.id, 'sync', { status: r.status }); res.json(r); }));
app.post('/api/sync/upload', adminOnly, upload.array('files', 10), wrap(async (req, res) => {
  const files = ((req.files as Express.Multer.File[]) ?? []).map((f) => ({ name: f.originalname, buffer: f.buffer }));
  const r = await syncFromFiles(files); afterSync(); await audit(req.user!.id, 'upload_sync', { files: files.map((f) => f.name), status: r.status }); res.json(r);
}));
app.post('/api/rebuild', adminOnly, wrap(async (req, res) => { const r = await rebuildOnly(); afterSync(); await audit(req.user!.id, 'rebuild', {}); res.json(r); }));
app.get('/api/rules', wrap(async (_req, res) => res.json(loadRules())));
app.put('/api/rules', adminOnly, wrap(async (req, res) => { saveRules(req.body); await audit(req.user!.id, 'rules_update', {}); res.json({ ok: true, note: 'Saved. Rebuild models to apply.' }); }));

/** Targets are durable in Neon; the warehouse copy (used by analytics joins) is refilled from it when empty. */
async function restoreTargets(wh: Awaited<ReturnType<typeof warehouse>>) {
  if (!usingPostgres()) return;
  if (Number((await wh.one<{ n: number }>(`select count(*)::int n from app_targets`))?.n)) return;
  const rows = await (await appDb()).all<{ m: string; location: string; metric: string; target: number }>(`select month::varchar m, location, metric, target from app_targets`);
  for (const r of rows) await wh.all(`insert into app_targets values (?::date, ?, ?, ?)`, [r.m, r.location, r.metric, r.target]);
}
/* ── targets ──────────────────────────────────────────────────────────── */
app.get('/api/targets', wrap(async (_req, res) => {
  const wh = await warehouse();
  await wh.exec(`create table if not exists app_targets(month date, location varchar, metric varchar, target double)`);
  await restoreTargets(wh);
  res.json(await wh.all(`select month::varchar as "month", location, metric, target from app_targets order by 1 desc, location, metric`));
}));
app.post('/api/targets', adminOnly, wrap(async (req, res) => {
  const wh = await warehouse();
  await wh.exec(`create table if not exists app_targets(month date, location varchar, metric varchar, target double)`);
  const { rows, skipped } = parseTargets(String(req.body?.csv ?? ''));
  const store = usingPostgres() ? await appDb() : null;
  for (const r of rows) {
    const key = [r.month, r.location, r.metric];
    for (const db of store ? [wh, store] : [wh]) {
      await db.all(`delete from app_targets where month = ?::date and location = ? and metric = ?`, key);
      await db.all(`insert into app_targets values (?::date, ?, ?, ?)`, [...key, r.target]);
    }
  }
  await audit(req.user!.id, 'targets_upload', { rows: rows.length, skipped: skipped.length });
  res.json({ saved: rows.length, skipped });
}));

/* ── users ────────────────────────────────────────────────────────────── */
app.get('/api/users', adminOnly, wrap(async (_req, res) => { const db = await appDb(); res.json(await db.all(`select id, email, name, role, created_at::varchar created_at from users order by created_at`)); }));
app.post('/api/users', adminOnly, wrap(async (req, res) => {
  const { email, name, role, password } = req.body;
  if (!email || !password || String(password).length < 8) return res.status(400).json({ error: 'Email and a password of at least 8 characters are required' });
  res.json({ id: await createUser({ email, name: name ?? email, role: ['admin', 'analyst', 'viewer'].includes(role) ? role : 'analyst', password }) });
}));

/* ── static web app ───────────────────────────────────────────────────── */
if (fs.existsSync(config.webDist)) {
  // hashed build assets never change → let browsers cache them for a year; index.html always revalidates
  app.use('/assets', express.static(path.join(config.webDist, 'assets'), { immutable: true, maxAge: '365d' }));
  app.use(express.static(config.webDist, { maxAge: '1h', setHeaders: (res, p) => { if (p.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache'); } }));
  // Review links get their own metadata (title, description, logo / social card, icon) so shared links preview properly.
  let indexHtml: string | null = null;
  const escAttr = (x: string) => x.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  app.get(/^\/review\/(rv_[a-z0-9-]{6,})\/?$/i, async (req, res, next) => {
    try {
      const id = String(req.params[0]);
      const s = await reviewStore.byIdPublic(id); if (!s) return next();
      indexHtml ??= fs.readFileSync(path.join(config.webDist, 'index.html'), 'utf8');
      const r = s.review as { scope?: string; period?: { label?: string }; generatedAt?: string };
      const gl = (s.ai as { glance?: { headline?: string; tagline?: string } } | undefined)?.glance;
      const brief = 'brief' in req.query;
      const title = `${r.scope ?? 'Studio'} · ${r.period?.label ?? ''} — ${brief ? 'Executive Brief' : 'Performance Review'} | Physique 57`;
      const desc = (gl?.headline ?? gl?.tagline ?? `${r.period?.label ?? ''} performance review for ${r.scope ?? 'the studio'}: key metrics, findings and actions.`).slice(0, 300);
      const origin = `${String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0]}://${req.get('host')}`;
      const url = `${origin}/review/${id}${brief ? '?brief=1' : ''}`;
      const meta = [
        `<title>${escAttr(title)}</title>`,
        `<meta name="description" content="${escAttr(desc)}" />`,
        `<meta name="author" content="Physique 57 India" />`,
        `<meta name="application-name" content="Physique 57 Performance Review" />`,
        `<meta name="robots" content="noindex, nofollow" />`,
        `<meta property="og:type" content="article" />`, `<meta property="og:site_name" content="Physique 57 India" />`,
        `<meta property="og:title" content="${escAttr(title)}" />`, `<meta property="og:description" content="${escAttr(desc)}" />`,
        `<meta property="og:url" content="${escAttr(url)}" />`,
        `<meta property="og:image" content="${origin}/brand/review-og.png" />`, `<meta property="og:image:width" content="1200" />`, `<meta property="og:image:height" content="630" />`,
        `<meta property="og:image:alt" content="Physique 57 Performance Review" />`,
        r.generatedAt ? `<meta property="article:published_time" content="${escAttr(r.generatedAt)}" />` : '',
        `<meta name="twitter:card" content="summary_large_image" />`, `<meta name="twitter:title" content="${escAttr(title)}" />`,
        `<meta name="twitter:description" content="${escAttr(desc)}" />`, `<meta name="twitter:image" content="${origin}/brand/review-og.png" />`,
        `<link rel="icon" type="image/png" sizes="64x64" href="/brand/review-mark-64.png" />`, `<link rel="apple-touch-icon" href="/brand/review-mark-180.png" />`,
        `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'Report', name: title, description: desc, datePublished: r.generatedAt, publisher: { '@type': 'Organization', name: 'Physique 57 India', logo: `${origin}/brand/review-mark-512.png` }, image: `${origin}/brand/review-og.png` }).replace(/</g, '\\u003c')}</script>`,
      ].filter(Boolean).join('\n    ');
      res.setHeader('Cache-Control', 'no-cache');
      res.type('html').send(indexHtml.replace(/<title>[\s\S]*?<\/title>/, meta));
    } catch (e) { next(e); }
  });
  app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(config.webDist, 'index.html')));
}

/* ── start ────────────────────────────────────────────────────────────── */
try {
  await appDb();
  await warehouse();
} catch (e) {
  const m = (e as Error).message;
  const pid = m.match(/PID (\d+)/)?.[1];
  if (/Could not set lock/.test(m)) {
    console.error(`\n  Another copy of the server is already running${pid ? ` (process ${pid})` : ''} and holds the database.\n  Stop it first${pid ? ` with:  kill ${pid}` : ' (Ctrl+C in its terminal)'}  — then run npm start again.\n`);
    process.exit(1);
  }
  throw e;
}
if (jwtSecretProblem) log.error(`${jwtSecretProblem}. Using a generated secret; set JWT_SECRET to a long random value so sign-ins survive redeploys.`);
app.listen(config.port, () => log.info(`Physique 57 BI listening on http://localhost:${config.port}`));

/**
 * Self-heal after an update: if a model gained columns the stored warehouse doesn't have yet,
 * rebuild the models from the already-synced raw sheets (no re-download) so no one has to
 * remember Settings → Rebuild models.
 */
loadAppConfig().catch((e) => log.warn({ err: (e as Error).message }, 'app config not loaded'));
const REQUIRED_COLUMNS: Record<string, string[]> = { fct_new_clients: ['is_trial', 'is_new_client'], fct_sessions: ['session_title'], fct_sales: ['is_first_purchase'] };
(async () => {
  try {
    const db = await warehouse();
    const missing: string[] = [];
    for (const [table, cols] of Object.entries(REQUIRED_COLUMNS)) {
      if (!(await db.tableExists(table))) continue;
      const have = new Set((await db.columns(table)).map((c) => c.name));
      missing.push(...cols.filter((c) => !have.has(c)).map((c) => `${table}.${c}`));
    }
    missing.push(...(await outdatedModels(db)));
    if (!missing.length || syncInProgress()) return;
    log.info({ missing }, 'warehouse is older than the models — rebuilding from synced data');
    const r = await rebuildOnly();
    afterSync();
    log.info({ status: r.status }, 'automatic model rebuild finished');
  } catch (e) { log.warn({ err: (e as Error).message }, 'automatic model rebuild failed — use Settings → Rebuild models'); }
  finally { learnedKnowledge().then((k) => log.info({ chars: k.length }, 'brand knowledge ready')).catch(() => {}); }
})();

const minutes = Number(config.syncCron);
const changedSomething = (r: { models?: unknown[]; tabs?: { changed?: boolean }[] }) => (r.models?.length ?? 0) > 0 || (r.tabs ?? []).some((t) => t.changed);
if (minutes > 0 && fs.existsSync(config.googleCredentialsFile)) {
  // Unchanged spreadsheets are skipped cheaply; caches and the brand brain are only rebuilt when data actually changed.
  setInterval(() => { syncFromGoogle().then((r) => { if (changedSomething(r)) afterSync(); }).catch((e) => log.error({ err: e.message }, 'scheduled sync failed')); }, minutes * 60e3);
  log.info(`Scheduled Google Sheets sync every ${minutes} minutes`);
  // On start (first deploy, or waking from sleep): sync now if there's no data yet or the last sync is older than the interval.
  (async () => {
    try {
      const db = await warehouse();
      const empty = !(await db.tableExists('fct_sales'));
      const last = empty ? null : await db.one<{ age: number }>(`select date_diff('minute', max(finished_at)::timestamp, now()::timestamp)::int age from _sync_log`).catch(() => null);
      // a source added in an update has no table yet: fetch it now instead of waiting for the next interval
      let newSource = false;
      for (const s of SOURCES) for (const t of s.tabs) if (!(await db.tableExists(`raw_${t.table}`))) newSource = true;
      if (!empty && !newSource && last?.age !== undefined && last.age !== null && last.age < minutes) return;
      log.info({ empty, newSource, minutesSinceLastSync: last?.age ?? null }, 'data missing or stale — syncing now');
      const r = await syncFromGoogle({ force: empty });
      if (empty || changedSomething(r)) afterSync();
      log.info({ status: r.status }, 'start-up sync finished');
    } catch (e) { log.error({ err: (e as Error).message }, 'start-up sync failed — use Settings → Sync from Google Sheets'); }
  })();
}
