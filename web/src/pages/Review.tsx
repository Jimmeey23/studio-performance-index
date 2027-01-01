/**
 * Executive Performance Review — a live, studio-level senior-management review.
 * Pick a period and studio(s); the numbers are computed instantly and the AI
 * writes each part (summary + every section) once. Saved reviews reopen
 * as they were, and the most recently opened review is shown by default.
 *
 * Every chapter reads the same way: the conclusion, four numbers, what the data says next
 * to what to do, and at most two visuals. Everything else stays in one closed block.
 * Admins can change, add, move or remove any element in place.
 */
import { createPortal } from 'react-dom';
import { GuideOverlay, showAnn } from '../components/report/GuideOverlay';
import { ReadoutIcons } from '../components/report/ReadoutIcons';
import { MediaPlaylist, type MediaSync } from '../components/report/MediaPlaylist';
import { describe, interactive, locate, sectionPoint, sectionToViewport, setValue, type ElDesc } from '../lib/live';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import clsx from 'clsx';
import * as EX from '../lib/exportReport';
import { collectReadouts, readoutCsv, readoutJson, readoutMarkdown } from '../lib/readout';
import {
  AlertTriangle, ArrowDownRight, ArrowUpRight, Check,
  Link2, Loader2, Play, ChevronDown, MessageSquare, Pin, Plus, ScrollText, SlidersHorizontal, ArrowLeft, Pencil, PenLine, Printer, Download, Copy, FileText, Minus, RefreshCw, Sparkles, Target, Trash2, TrendingDown, TrendingUp, Undo2, Wand2, X, Headphones, ShieldCheck, SkipBack, SkipForward,
} from 'lucide-react';
import { api } from '../lib/api';
import { useMe } from '../App';
import { IS_PDF } from '../lib/echarts';
import { ClassExplorer } from '../components/ClassExplorer';
import { fmt } from '../lib/format';
import type { Format, Result } from '../lib/types';
import { PRESETS, lastMonthValue, range } from '../lib/periods';
import { fmtDelta, fmtK, tone, type Kpi, type ReportPeriod } from '../lib/report';
import { BRAND } from '../lib/brand';
import { InteractiveChart } from '../components/blocks/Charts';
import { AdvancedTable } from '../components/blocks/AdvancedTable';
import { cardSpans, MAX_CARDS, packRows } from '../lib/layout';
import { CountUp, Sparkline } from '../components/Animated';
import { useDrill, type DrillFilter } from '../lib/drill';
import { TrainerAvatar } from '../lib/trainers';
import { ROLES, normaliseOwner } from '../lib/roles';
import { PinCtx } from '../lib/pin';
import type { Block } from '../lib/types';
import { BlockView } from '../components/blocks/Blocks';
import Analyst from './Analyst';
import { SpeakerPanel, type SpeakerChapter } from '../components/report/Speaker';
import { ChapterNotes, InkLayer, NotesCtx, NotesPanel, NOTE_KINDS, PointerFx, PresenterBar, SaveChip, type InkStroke, type NoteKind, type ReviewNote, type Tool } from '../components/report/Presenter';
import { autosave, pendingBody, useSaveState } from '../lib/autosave';
import { AddMenu, CustomBlocks, CustomMetric, Ed, EditList, REdit, Recs, Tools, WHEN, addBlock, blank, useEdit, type AddOption, type EditApi, type Path, type Rec } from '../components/report/ReviewEdit';
import { hide, label, move, newId, put, shownIds, sortSections, take, unhide, type CustomBlock, type DocEdits, type Layout } from '../lib/reviewLayout';
import '../review.css';
import '../reviewDoc.css';

/* ── types (mirror server/src/report/review.ts) ── */
type Chart = { id: string; title: string; chart: string; seriesBy?: string; y?: string[]; result: Result };
type Table = { id: string; title: string; result: Result; note?: string; /** the computed title, when an admin renamed the table */ was?: string };
type List = { id: string; title: string; metric: string; format: Format; dimension: string; dimKey?: string; metricKey?: string; top: { name: string; value: number | null; sub?: string }[]; bottom: { name: string; value: number | null; sub?: string }[] };
type Section = {
  id: string; title: string; icon: string; lead: string; kicker: string; kpis: Kpi[]; charts: Chart[]; tables: Table[];
  funnels?: { title: string; steps: { label: string; value: number | null }[] }[];
  heatmap?: { rows: string[]; cols: string[]; cells: Record<string, { fill: number | null; classes: number }> };
  formats?: { format: string; kpis: Kpi[] }[];
  spotlight?: { name: string; classes: number; checkins: number; avg: number | null; fill: number | null }[];
  discounts?: { verdict: string; kpis: { label: string; value: number | null; compare?: number | null; format: Format }[] };
  index?: { value: number | null; parts: { label: string; value: number | null; weight: number }[]; note: string };
  notes: Record<string, string>; ruleFindings: string[];
  verdict?: Verdict; takeaways?: { kind: string; text: string }[]; ruleActions?: Rec[];
  investigate?: { title: string; finding: string; check: string }[]; name?: string; custom?: boolean;
};
type Verdict = { tone: 'up' | 'down' | 'mixed' | 'flat'; label: string; why: string; pending?: boolean };
type Verification = { checked: number; unmatched: string[] };
type Integrity = { label: string; a: { label: string; value: number | null }; b: { label: string; value: number | null }; format: string; gap: number | null; ok: boolean; note: string };
type Review = { id: string; generatedAt: string; request: { start: string; end: string; locations: string[] }; period: ReportPeriod; scope: string; cover: { photo: number; headlineKpis: Kpi[] };
  glance: { cards: Kpi[]; tables: Table[]; charts: Chart[]; lists: List[]; notes: Record<string, string> }; sections: Section[]; scorecard: Kpi[]; studios?: Table;
  brief?: { conclusions: { section: string; area: string; status: 'on' | 'watch' | 'off'; text: string }[]; decisions: { section: string; area: string; priority: 'high' | 'medium'; decision: string; because: string; target: string; metric: string }[] };
  dataVersion?: string; dataThrough?: { sales: string | null; classes: string | null }; integrity?: Integrity[]; caveats?: string[] };
type SectionAI = { title?: string; lead?: string; edited?: boolean; headline: string; summary: string; takeaways?: string[]; verdict?: Verdict; verification?: Verification; insights: string[]; findings: string[]; recommendations: Rec[]; notes: Record<string, string>; show?: string[]; investigate?: string[]; layout?: Layout; model?: string; source: 'ai' | 'rules'; at: string };
type GlanceAI = { edited?: boolean; headline: string; tagline: string; summary: string; takeaways?: string[]; verification?: Verification; insights: string[]; highlights: { section: string; text: string }[]; watch: string[]; notes: Record<string, string>; show?: string[]; investigate?: string[]; layout?: Layout; model?: string; source: 'ai' | 'rules'; at: string };
type PinItem = { id: string; part: string; block: Block; at: string };
type Extras = { pins: PinItem[]; notes: ReviewNote[]; speaker?: Record<string, string>; ink?: InkStroke[] };
type AI = { doc?: DocEdits; glance?: GlanceAI; sections: Record<string, SectionAI>; extras?: Partial<Extras> };
/** Assistant results the user pinned into a chapter. */
const PinsCtx = createContext<{ pins: PinItem[]; remove: (id: string) => void } | null>(null);
function Pins({ part }: { part: string }) {
  const c = useContext(PinsCtx); const mine = c?.pins.filter((p) => p.part === part) ?? [];
  if (!c || !mine.length) return null;
  return <>
    <Head title="Added to this report" note={`${mine.length} item${mine.length === 1 ? '' : 's'}`} />
    <div className="epr-pins">{mine.map((p) => (
      <div key={p.id} className="epr-pin">
        <div className="epr-pin-h"><Pin size={12} /><span>Added {new Date(p.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span><button className="no-print" onClick={() => c.remove(p.id)} title="Remove from report"><Trash2 size={13} /></button></div>
        <BlockView block={p.block} />
      </div>
    ))}</div>
  </>;
}
type Def = { id: string; label: string; description: string; formula: string; format: string; dataset: string; source: string; rule: string; caveat: string; direction: string };
type Saved = { review: Review; ai: AI; created_at: string; updated_at: string; reused?: boolean; stale?: boolean; rebuiltFrom?: string; definitions?: Def[] };
type HistoryItem = { id: string; label: string; scope: string; created_at: string; updated_at: string; ai_parts: number };

type Base = 'prev' | 'ytd' | 'ly';

/* ── baseline (vs prev / YTD / LY) shared by every number in the report ── */
const RBase = createContext<{ base: Base; P: ReportPeriod } | null>(null);
function useChg() {
  const c = useContext(RBase); const base = c?.base ?? 'prev';
  const chg = (k: Kpi) => (base === 'prev' ? k.chg : base === 'ytd' ? k.chgYtd : k.chgLy);
  const label = c ? (base === 'prev' ? c.P.prevLabel : base === 'ytd' ? c.P.ytdLabel : c.P.lyLabel) : '';
  return { chg, label };
}

/* ── chapter video explainers (NotebookLM): status per chapter, player when ready ── */
type VideoState = { status: 'queued' | 'processing' | 'ready' | 'failed'; step?: string; progress: number; startedAt?: string; error?: string };
const RVideo = createContext<{ rid: string; available: boolean; videos: Record<string, VideoState>; retry: ((part: string) => void) | null; upload: ((part: string, f: File) => Promise<void>) | null;
  presenter: boolean; send: (st: { part: string; open: boolean; playing: boolean; time: number }) => void; remote: LiveSync | null } | null>(null);
type LiveSync = { part: string; open: boolean; playing: boolean; time: number; at: number; seq: number };
/* ── pre-recorded narration (Blomp): one Listen button at the top, a docked player with a section playlist ── */
type NarrCue = { at: number; sec: string; terms: string[]; nums: { v: number; u: '' | '%' | 'pp' }[]; text: string; dir: '' | 'up' | 'down' };
type NarrTrack = { id: string; title: string; clips: { id: string; section: string; seconds: number; home: string; cues: NarrCue[] }[] };
/* guided focus: bring the metric / table row being discussed into view and highlight it.
 * Spoken numbers are matched against the numbers shown on screen (₹33.9L, 18.8%, 11,076 …) — the strongest signal;
 * keywords break ties and cover sentences without numbers. */
const GUIDE_SEL = '.epr-kpi, .epr-card, tr, .epr-spot, .epr-hero-lead, .epr-sum, li, p';
const CLOSED = '.pr-panel:not(.on), .pr-fold:not(.open) > .pr-fold-b';
/** Opens the tab or fold an element sits in; false when it was already showing. */
function openFor(el: HTMLElement): boolean {
  const box = el.closest<HTMLElement>(CLOSED); if (!box) return false;
  document.querySelector<HTMLElement>(`[aria-controls="${box.id}"]`)?.click(); return true;
}
const clearGuide = () => { document.querySelectorAll('.epr-guide').forEach((x) => x.classList.remove('epr-guide')); showAnn(null); lastGuide = null; };
const SCALE: Record<string, number> = { k: 1e3, l: 1e5, cr: 1e7, m: 1e6 };
function shownNums(txt: string): { v: number; u: string }[] {
  const out: { v: number; u: string }[] = [];
  for (const m of txt.matchAll(/(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(%|pp|cr|k|l|m)?(?![a-z])/gi)) {
    const v = parseFloat(m[1].replace(/,/g, '')); const s = (m[2] ?? '').toLowerCase();
    out.push(s === '%' || s === 'pp' ? { v, u: s } : { v: v * (SCALE[s] ?? 1), u: '' });
  }
  return out;
}
const numHit = (a: { v: number; u: string }, b: { v: number; u: string }) =>
  (a.u === '' ? b.u === '' : b.u === '%' || b.u === 'pp') && (a.u ? Math.abs(Math.abs(a.v) - Math.abs(b.v)) < 0.051 : Math.abs(a.v - b.v) <= Math.max(0.5, Math.abs(a.v) * 0.006));
/* score one element against a cue (or a single spoken number of it) */
function scoreEl(el: HTMLElement, cue: NarrCue, nums: NarrCue['nums'], home: HTMLElement) {
  const raw = el.textContent ?? ''; if (!raw || raw.length > 1500 || el.closest('.epr-narr, .epr-cover')) return 0;
  const txt = raw.toLowerCase();
  const head = (el.querySelector('.epr-kpi-l, .epr-card-t, .epr-card-h, th, td')?.textContent ?? '').toLowerCase();
  let sc = 0;
  if (nums.length) { const shown = shownNums(raw); sc += 10 * nums.filter((n) => shown.some((s) => numHit(n, s))).length; if (!sc && cue.nums.length) return 0; }
  cue.terms.forEach((t, i) => { const w = cue.terms.length - i; const lt = t.toLowerCase(); if (head.includes(lt)) sc += 3 * w; else if (txt.includes(lt)) sc += w; });
  if (sc <= 0) return 0;
  if (home.contains(el)) sc += 2;
  if (el.closest(CLOSED)) sc *= 0.7;                  // prefer what is already on screen
  if (el.matches('.epr-kpi, tr')) sc *= 1.6; else if (nums.length && el.matches('p, li')) sc *= 0.6;   // numbers belong on metrics and rows, not prose
  return sc - raw.length / 2000;                     // prefer the tightest element (a KPI or one row over a whole card)
}
let lastGuide: { sec: string; at: number } | null = null;
function guideTo(cue: NarrCue, opened = false) {
  const home = document.getElementById(`epr-${cue.sec}`); if (!home) return;
  const scope = cue.nums.length ? document : home;   // a spoken number can live in any chapter
  const cands = cue.terms.length || cue.nums.length ? [...scope.querySelectorAll<HTMLElement>(GUIDE_SEL)] : [];
  const pick = (nums: NarrCue['nums']) => { let best: HTMLElement | null = null, score = 0; for (const el of cands) { const sc = scoreEl(el, cue, nums, home); if (sc > score) { score = sc; best = el; } } return best; };
  // each spoken number gets its own target (a metric card or table row); prose only when nothing else shows it
  const targets: HTMLElement[] = [];
  for (const n of cue.nums) {
    const el = pick([n]); if (!el || targets.some((t) => t === el || t.contains(el) || el.contains(t))) continue;
    targets.push(el);
  }
  const best = targets[0] ?? pick(cue.nums);
  if (best && !targets.length) targets.push(best);
  if (best && !opened && openFor(best)) { setTimeout(() => guideTo(cue, true), 120); return; }
  // keep only what fits on one screen together with the main target (no vertical scrolling between them)
  const vh = window.innerHeight; const room = vh - 230;
  const group: HTMLElement[] = [];
  if (best) { let top = best.getBoundingClientRect().top, bot = best.getBoundingClientRect().bottom;
    for (const t of targets) { if (t.closest(CLOSED)) continue; const r = t.getBoundingClientRect(); const nt = Math.min(top, r.top), nb = Math.max(bot, r.bottom); if (nb - nt <= room) { group.push(t); top = nt; bot = nb; } } }
  document.querySelectorAll('.epr-guide').forEach((x) => x.classList.remove('epr-guide'));
  group.forEach((t) => t.classList.add('epr-guide'));
  // scroll only when the group is not already comfortably on screen; then centre the whole group
  let moved = false;
  if (group.length) {
    const rs = group.map((t) => t.getBoundingClientRect()); const top = Math.min(...rs.map((r) => r.top)), bot = Math.max(...rs.map((r) => r.bottom));
    if (top < 70 || bot > vh - 150) { moved = true; const sc = document.querySelector<HTMLElement>('.epr-scroll') ?? document.scrollingElement as HTMLElement;
      const mid = (top + bot) / 2; sc.scrollBy({ top: mid - (vh - 80) / 2, behavior: 'smooth' }); }
  } else { const r = home.getBoundingClientRect(); if (r.top > vh * 0.5 || r.bottom < vh * 0.3) { moved = true; home.scrollIntoView({ behavior: 'smooth', block: 'start' }); } }
  // marks from earlier cues stay while the reader is still on the same screen of the same chapter
  const add = !moved && !!lastGuide && lastGuide.sec === cue.sec;
  lastGuide = { sec: cue.sec, at: Date.now() };
  const key = Date.now();
  if (!group.length) { if (moved) showAnn(null); return; }
  setTimeout(() => showAnn({ els: group, cue, key, add }), moved ? 450 : 50);
}
const RMedia = createContext<{ rid: string; items: { title: string }[]; presenter: boolean; send: (st: { open: boolean; idx: number; playing: boolean; time: number }) => void; remote: MediaSync | null } | null>(null);
function MediaButton() { const c = useContext(RMedia); return c ? <MediaPlaylist {...c} /> : null; }
type NarrSync = { open: boolean; track: string; n: number; playing: boolean; time: number; at: number; seq: number };
const RNarr = createContext<{ rid: string; tracks: NarrTrack[]; presenter: boolean; send: (st: Omit<NarrSync, 'at' | 'seq'>) => void; remote: NarrSync | null } | null>(null);
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
/** Small headphones icon that starts the narration at the first clip about this chapter. */
function NarrIcon({ sec }: { sec: string }) {
  const c = useContext(RNarr);
  const hit = c?.tracks.flatMap((t) => t.clips.map((x, n) => ({ t: t.id, n, x }))).filter((q) => q.x.home === sec) ?? [];
  if (!hit.length) return null;
  const secs = hit.reduce((a, q) => a + q.x.seconds, 0);
  return <button className="epr-narr-ic no-print" title={`Listen to this chapter (${mmss(secs)})`}
    onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('narr:play', { detail: { track: hit[0].t, n: hit[0].n } })); }}>
    <Headphones size={13} /></button>;
}
function NarrationPlayer() {
  const c = useContext(RNarr);
  const [open, setOpen] = useState(false); const [ti, setTi] = useState(0); const [n, setN] = useState(0);
  const [list, setList] = useState(false); const [blocked, setBlocked] = useState(false);
  const [guide, setGuide] = useState(true); const cueRef = useRef(-1);
  const aref = useRef<HTMLAudioElement>(null); const autoNext = useRef(false);
  const presenter = !!c?.presenter; const tracks = c?.tracks ?? [];
  const track = tracks[ti];
  const send = (o = open, t = ti, i = n) => { const el = aref.current; if (presenter && c && tracks[t]) c.send({ open: o, track: tracks[t].id, n: i, playing: o && !!el && !el.paused, time: el?.currentTime ?? 0 }); };
  const go = (t: number, i: number, play = true) => { setTi(t); setN(i); autoNext.current = play; cueRef.current = -1; };
  // chapter icons start playback here
  useEffect(() => {
    const on = (e: Event) => { const d = (e as CustomEvent<{ track: string; n: number }>).detail;
      if (!presenter && c?.remote?.open) return;
      setOpen(true); go(Math.max(0, tracks.findIndex((x) => x.id === d.track)), d.n); };
    window.addEventListener('narr:play', on); return () => window.removeEventListener('narr:play', on);
  });
  useEffect(() => clearGuide, []);
  const onTime = (el: HTMLAudioElement) => {
    const cues = tracks[ti]?.clips[n]?.cues ?? []; if (!guide || !cues.length) return;
    let i = 0; for (let k = 0; k < cues.length; k++) if (el.currentTime >= cues[k].at) i = k;
    if (i !== cueRef.current) { cueRef.current = i; guideTo(cues[i]); }
  };
  // presenter: announce clip changes
  useEffect(() => { if (open) send(); }, [ti, n]); // eslint-disable-line react-hooks/exhaustive-deps
  // viewers: follow the presenter
  const r = c?.remote;
  useEffect(() => {
    if (presenter || !r) return;
    setOpen(r.open); if (!r.open) { aref.current?.pause(); return; }
    const t = Math.max(0, tracks.findIndex((x) => x.id === r.track));
    if (t !== ti || r.n !== n) { setTi(t); setN(r.n); }
  }, [r?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  const syncViewer = () => {
    const el = aref.current; if (presenter || !r || !r.open || !el) return;
    if (tracks[ti]?.id !== r.track || n !== r.n) return;
    const target = r.time + (r.playing ? (Date.now() - r.at) / 1000 : 0);
    if (Math.abs(el.currentTime - target) > 1.2) el.currentTime = target;
    if (r.playing && el.paused) el.play().then(() => setBlocked(false)).catch(() => setBlocked(true));
    if (!r.playing && !el.paused) el.pause();
  };
  useEffect(syncViewer, [r?.seq, ti, n, open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c || !tracks.length || !track) return null;
  const clip = track.clips[n];
  const total = track.clips.reduce((a, x) => a + x.seconds, 0);
  const done = track.clips.slice(0, n).reduce((a, x) => a + x.seconds, 0);
  const sections = [...new Set(track.clips.map((x) => x.section))];
  const close = () => { aref.current?.pause(); setOpen(false); send(false); clearGuide(); };
  return <>
    <button className="epr-vid ready no-print" onClick={() => { setOpen(true); autoNext.current = presenter; setTimeout(() => send(true), 0); }} title="Listen to the narrated report">
      <span className="ic"><Headphones size={12} /></span>Listen · {mmss(total)}</button>
    {open && guide && <GuideOverlay />}
    {open && createPortal(<div className="epr-narr no-print" data-live-skip>
      <div className="epr-narr-top">
        <Headphones size={15} />
        <div className="epr-narr-t">
          <b>{clip?.section}</b>
          <span>{track.title} · part {n + 1} of {track.clips.length} · {mmss(done)} / {mmss(total)}</span>
        </div>
        {tracks.length > 1 && <div className="epr-narr-tabs">{tracks.map((t, i) => <button key={t.id} className={clsx(i === ti && 'on')} disabled={!presenter && !!r?.open} onClick={() => go(i, 0)}>{t.id === 'recs' ? 'Actions' : 'Report'}</button>)}</div>}
        <button className={clsx(guide && 'on')} onClick={() => { setGuide((v) => !v); clearGuide(); cueRef.current = -1; }} title={guide ? 'Guided focus on: the report follows the narration' : 'Guided focus off'}><Target size={15} /></button>
        <button onClick={() => setList((v) => !v)} title="Sections"><ScrollText size={15} /></button>
        <button onClick={close} title="Close"><X size={15} /></button>
      </div>
      <div className="epr-narr-ctl">
        <button disabled={n === 0} onClick={() => go(ti, n - 1)} title="Previous part"><SkipBack size={15} /></button>
        <audio ref={aref} key={`${track.id}-${n}`} src={`/api/public/review/${c.rid}/narration/${track.id}/${n}`} controls preload="auto"
          onLoadedMetadata={(e) => { if (presenter && autoNext.current) e.currentTarget.play().catch(() => {}); else syncViewer(); }}
          onPlay={(e) => { send(); onTime(e.currentTarget); }} onPause={() => send()} onSeeked={(e) => { send(); cueRef.current = -1; onTime(e.currentTarget); }} onTimeUpdate={(e) => onTime(e.currentTarget)}
          onEnded={() => { if (presenter || !r?.open) { if (n + 1 < track.clips.length) go(ti, n + 1); else send(); } }} />
        <button disabled={n + 1 >= track.clips.length} onClick={() => go(ti, n + 1)} title="Next part"><SkipForward size={15} /></button>
      </div>
      {blocked && <button className="epr-small" onClick={() => aref.current?.play().then(() => setBlocked(false)).catch(() => {})}>🔈 Tap to hear the presenter</button>}
      {!presenter && r?.open && <span className="epr-small">Following the presenter</span>}
      {list && <div className="epr-narr-list">{sections.map((sec) => <div key={sec}><div className="epr-narr-sec">{sec}</div>
        {track.clips.map((x, i) => x.section === sec && <button key={x.id} className={clsx(i === n && 'on')} disabled={!presenter && !!r?.open} onClick={() => go(ti, i)}>
          <span>Part {i + 1}</span><span>{mmss(x.seconds)}</span></button>)}</div>)}</div>}
    </div>, document.body)}
  </>;
}
function VideoExplainer({ part, title }: { part: string; title: string }) {
  const c = useContext(RVideo); const [open, setOpenRaw] = useState(false); const [up, setUp] = useState(false);
  const vref = useRef<HTMLVideoElement>(null); const [muted, setMuted] = useState(false);
  const presenter = !!c?.presenter;
  const send = (o: boolean) => { const el = vref.current; if (presenter) c!.send({ part, open: o, playing: o && !!el && !el.paused, time: el?.currentTime ?? 0 }); };
  const setOpen = (o: boolean) => { setOpenRaw(o); if (!o) send(false); };
  // viewers: follow the presenter
  const r = c?.remote;
  useEffect(() => {
    if (presenter || !r || r.part !== part) return;
    setOpenRaw(r.open);
  }, [r?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (presenter || !r || r.part !== part || !r.open || !open) return;
    const el = vref.current; if (!el) return;
    const target = r.time + (r.playing ? (Date.now() - r.at) / 1000 : 0);
    if (Math.abs(el.currentTime - target) > 1) el.currentTime = target;
    if (r.playing && el.paused) el.play().catch(() => { el.muted = true; setMuted(true); el.play().catch(() => {}); });
    if (!r.playing && !el.paused) el.pause();
  }, [r?.seq, open]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!c) return null;
  const v = c.videos[part];
  const uploader = c.upload && (v?.status !== 'ready') ? <label className="epr-vid ready no-print" title="Attach an MP4 as this report's video" style={{ cursor: 'pointer' }}>
    <span className="ic">{up ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />}</span>{up ? 'Uploading…' : 'Upload video'}
    <input type="file" accept="video/mp4" hidden disabled={up} onChange={(e) => { const f = e.target.files?.[0]; if (f) { setUp(true); c.upload!(part, f).finally(() => setUp(false)); } }} />
  </label> : null;
  if (!v || (!c.available && v.status !== 'ready')) return uploader;
  if (v.status === 'ready') return <>
    <button className="epr-vid ready no-print" onClick={() => setOpen(true)} title="Play the video explainer for this chapter"><span className="ic"><Play size={12} /></span>Video explainer</button>
    {open && createPortal(<div className="epr-modal epr-vid-modal no-print" onClick={() => setOpen(false)}><div className="epr-vid-player" onClick={(e) => e.stopPropagation()}>
      <div className="epr-modal-h"><Play size={15} /><b>{title}</b><button onClick={() => setOpen(false)}><X size={15} /></button></div>
      <video ref={vref} src={`/api/public/review/${c.rid}/video/${part}`} controls autoPlay={presenter} playsInline preload="metadata"
        onPlay={() => send(true)} onPause={() => send(true)} onSeeked={() => send(true)} />
      {muted && <button className="epr-small" onClick={() => { const el = vref.current; if (el) el.muted = false; setMuted(false); }}>🔇 Tap to unmute</button>}
      {!presenter && c.remote?.open && <span className="epr-small">Following the presenter</span>}
      <a className="epr-small" href={`/api/public/review/${c.rid}/video/${part}`} download={`${title}.mp4`}>Download MP4</a>
    </div></div>, document.body)}
  </>;
  if (v.status === 'failed' && uploader) return uploader;
  if (v.status === 'failed') return <span className="epr-vid failed no-print" title={v.error}>Video unavailable{c.retry && <button onClick={() => c.retry!(part)}>Retry</button>}</span>;
  const pct = Math.max(2, Math.min(99, v.progress));
  return (
    <span className="epr-vid busy no-print" title={v.step}>
      <svg viewBox="0 0 20 20" aria-hidden><circle cx="10" cy="10" r="8" className="t" /><circle cx="10" cy="10" r="8" className="v" strokeDasharray={`${(pct / 100) * 50.3} 50.3`} /></svg>
      {v.status === 'queued' ? 'Video queued' : `Video processing · ${pct}%`}<em>{v.step}</em>
    </span>
  );
}

/* ── drill-down: every number in the review opens the records behind it ── */
type DrillApi = { kpi: (k: Kpi, extra?: DrillFilter[], ctx?: string[]) => void; slice: (metric: string, filters: DrillFilter[], ctx: string[], expected?: number | null) => void };
const RDrill = createContext<DrillApi | null>(null);
const useRD = () => useContext(RDrill);
const clickable = (fn?: () => void) => fn ? { onClick: fn, role: 'button' as const, tabIndex: 0, onKeyDown: (e: React.KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } }, 'data-drill': '' } : {};

/* ── small building blocks ── */

const Shimmer = ({ lines = 3 }: { lines?: number }) => <div className="epr-shimmer">{Array.from({ length: lines }, (_, i) => <i key={i} style={{ width: `${92 - i * 11}%` }} />)}</div>;
const AUTHOR = 'Jimmeey G.';
const VERDICTS: Record<Verdict['tone'], string> = { up: 'Improving', mixed: 'Mixed', down: 'Under pressure', flat: 'Holding steady' };
const VERDICT_CLS: Record<string, string> = { up: 'good', down: 'bad', mixed: 'mixed', flat: 'flat' };
function VerdictChip({ v }: { v?: Verdict }) {
  if (!v) return null;
  return <span className={clsx('pr-verdict', VERDICT_CLS[v.tone])} title={v.why}><i />{v.label}</span>;
}
/** Every figure in the AI text is checked against the computed data; anything that doesn't match is shown, never hidden. */
function VerifyTag({ v }: { v?: Verification }) {
  if (!v || !v.checked) return null;
  return v.unmatched.length
    ? <span className="epr-verify warn" title={`Figures not found in the computed data: ${v.unmatched.join(', ')}. Treat them with caution.`}><AlertTriangle size={11} />{v.unmatched.length} of {v.checked} figures unverified</span>
    : <span className="epr-verify ok" title="Every figure in this commentary matches the computed data."><ShieldCheck size={11} />{v.checked} figures verified</span>;
}
const norm = (t: string) => t.toLowerCase().replace(/^(mixed|under pressure|improving|stable|steady|too early to judge)\s*[:—-]\s*/, '').replace(/[^a-z0-9%₹.]+/g, ' ').trim();
/** Keeps only statements the reader has not already met (`seen` = text shown above). */
function unsaid(items: string[], seen: (string | undefined)[]): string[] {
  const said = seen.filter((x): x is string => !!x).map(norm); const out: string[] = [];
  for (const t of items) { const n = norm(t); if (!n || said.some((x) => x.includes(n) || n.includes(x))) continue; said.push(n); out.push(t); }
  return out;
}
/** First sentence reads as the point, the rest as its support. */
function Point({ text }: { text: string }) {
  const [a, ...rest] = sentences(text);
  return rest.length ? <p><b>{a}</b> {rest.join(' ')}</p> : <p className="one">{a}</p>;
}
/** A short list; anything past `n` waits behind one button (and always prints). */
function Points({ items, n = 3 }: { items: string[]; n?: number }) {
  const [all, setAll] = useState(IS_PDF);
  return <>
    <ul className="pr-points">{items.map((t, i) => <li key={i} className={clsx(i >= n && !all && 'pr-later')}><Point text={t} /></li>)}</ul>
    {items.length > n && !IS_PDF && <button className="pr-more no-print" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `${items.length - n} more`}</button>}
  </>;
}
const Head = ({ title, note, right }: { title: string; note?: string; right?: ReactNode }) => <div className="pr-head"><h3>{title}</h3>{note && <em>{note}</em>}{right && <span className="r">{right}</span>}</div>;
/** Supporting material, closed until asked for. Always open in print. */
function Fold({ id, title, note, children }: { id: string; title: string; note?: string; children: ReactNode }) {
  const [open, setO] = useState(IS_PDF);
  return (
    <div className={clsx('pr-fold', open && 'open')}>
      <button className="pr-fold-h" aria-expanded={open} aria-controls={id} onClick={() => setO((x) => !x)}><b>{title}</b>{note && <em>{note}</em>}<ChevronDown size={16} /></button>
      <div className="pr-fold-b" id={id}><h3 className="pr-xh">{title}</h3>{children}</div>
    </div>
  );
}
type PanelDef = { id: string; title: string; node: ReactNode; lazy?: boolean; /** needs the full page width */ wide?: boolean; /** has a title an admin can change */ renames?: boolean; /** rows that can be turned into an editable table */ data?: Result; /** simpler form for the page itself */ plain?: ReactNode };
/** Every table and breakdown of a chapter in one place: a list on the left, one panel on the right.
 *  All panels stay in the document so exports, print and the readout script still contain them. */
function Evidence({ part, panels }: { part: string; panels: PanelDef[] }) {
  const [on, setOn] = useState(0); const [seen, setSeen] = useState<Set<number>>(new Set([0]));
  const [printing, setPrinting] = useState(IS_PDF);
  useEffect(() => {
    const a = () => setPrinting(true), b = () => setPrinting(IS_PDF);
    window.addEventListener('beforeprint', a); window.addEventListener('afterprint', b);
    return () => { window.removeEventListener('beforeprint', a); window.removeEventListener('afterprint', b); };
  }, []);
  if (!panels.length) return null;
  const every = printing; const cur = Math.min(on, panels.length - 1);
  const pick = (i: number) => { setOn(i); setSeen((x) => new Set(x).add(i)); };
  const key = (ev: React.KeyboardEvent) => {
    const d = ev.key === 'ArrowDown' || ev.key === 'ArrowRight' ? 1 : ev.key === 'ArrowUp' || ev.key === 'ArrowLeft' ? -1 : 0; if (!d) return;
    ev.preventDefault(); ev.stopPropagation(); const i = (cur + d + panels.length) % panels.length; pick(i); document.getElementById(`ev-${part}-t${i}`)?.focus();
  };
  return (
    <div className="pr-block">
      <div className={clsx('pr-ev', every && 'all')}>
        <div className="pr-ev-tabs no-print" role="tablist" aria-label="Evidence" onKeyDown={key}>{panels.map((p, i) => (
          <button key={p.id} id={`ev-${part}-t${i}`} role="tab" aria-selected={i === cur} aria-controls={`ev-${part}-${i}`} tabIndex={i === cur ? 0 : -1} onClick={() => pick(i)}>{p.title}</button>))}</div>
        <div className="pr-ev-body">{panels.map((p, i) => (
          <div key={p.id} id={`ev-${part}-${i}`} role="tabpanel" className={clsx('pr-panel', (i === cur || every) && 'on')}>{!p.lazy || every || seen.has(i) ? p.node : null}</div>))}</div>
      </div>
    </div>
  );
}
function DataIntegrity({ rv }: { rv: Review }) {
  const checks = rv.integrity ?? []; const cav = rv.caveats ?? [];
  if (!checks.length && !cav.length && !rv.dataThrough) return null;
  return (
    <div className="epr-integrity">
      {rv.dataThrough && <p className="epr-small">Data through: sales {rv.dataThrough.sales ?? 'no records'} · class attendance {rv.dataThrough.classes ?? 'no records'} (period ends {rv.request.end}).</p>}
      {checks.length > 0 && <table><thead><tr><th>Cross-check</th><th>Source A</th><th>Source B</th><th>Gap</th><th /></tr></thead><tbody>{checks.map((c) => (
        <tr key={c.label} title={c.note}><td>{c.label}</td><td>{c.a.label} <b>{fmt(c.a.value, c.format as never)}</b></td><td>{c.b.label} <b>{fmt(c.b.value, c.format as never)}</b></td>
          <td>{c.gap === null ? '—' : c.format === 'percent' ? `${(c.gap * 100).toFixed(1)} pp` : `${(c.gap * 100).toFixed(1)}%`}</td><td className={c.ok ? 'good' : 'bad'}>{c.ok ? 'Reconciles' : 'Check'}</td></tr>))}</tbody></table>}
      {cav.length > 0 && <ul>{cav.map((c, i) => <li key={i}>{c}</li>)}</ul>}
    </div>
  );
}
function AiTag({ ai, loading }: { ai?: { source: string; model?: string }; loading?: boolean }) {
  if (loading) return <span className="epr-aitag busy"><Loader2 size={11} className="animate-spin" />Writing…</span>;
  if (!ai) return null;
  return <span className="epr-aitag"><PenLine size={11} />{AUTHOR}</span>;
}
function Delta({ k, base }: { k: Kpi; base: Base }) {
  const c = base === 'prev' ? k.chg : base === 'ytd' ? k.chgYtd : k.chgLy;
  const t = tone(k, c); const I = c === null || c === 0 ? Minus : c > 0 ? ArrowUpRight : ArrowDownRight;
  return <span className={clsx('kpi-chg', t > 0 ? 'good' : t < 0 ? 'bad' : 'flat')}><I size={13} strokeWidth={2.4} />{fmtDelta(c, k.format)}</span>;
}
/** The barre: a line from the lowest to the highest month on record, a dot where this period sits, a tick for the comparison. */
function Barre({ k, P, refv, ends = true }: { k: Kpi; P: ReportPeriod; refv?: number | null; ends?: boolean }) {
  const vals = k.series.filter((v): v is number => v !== null && isFinite(v)); if (vals.length < 4) return null;
  const single = P.start.slice(0, 7) === P.end.slice(0, 7);
  const now = single && k.value !== null ? k.value : vals[vals.length - 1];
  const lo = Math.min(now, ...vals), hi = Math.max(now, ...vals); if (hi === lo) return null;
  const at = (v: number) => `${((v - lo) / (hi - lo)) * 100}%`;
  const showRef = single && refv !== null && refv !== undefined && refv >= lo && refv <= hi;
  return (
    <div className="pr-barre" role="img" aria-label={`${single ? 'This period' : 'Latest month'}: ${fmtK(now, k.format)}. Lowest month ${fmtK(lo, k.format)}, highest ${fmtK(hi, k.format)}, over ${vals.length} months.`}>
      <div className="trk"><u style={{ width: at(now) }} />{showRef && <s style={{ left: at(refv) }} />}<i style={{ left: at(now) }} /></div>
      {ends && <div className="ends" aria-hidden="true"><span>{fmtK(lo, k.format)}</span><span>{fmtK(hi, k.format)}</span></div>}
    </div>
  );
}
function KpiCard({ k, base, P, part }: { k: Kpi; base: Base; P: ReportPeriod; part?: string }) {
  const e = useEdit();
  const vals = k.series.filter((v): v is number => v !== null);
  const refv = base === 'prev' ? k.prev : base === 'ytd' ? k.ytd : k.ly;
  const lab = base === 'prev' ? P.prevLabel : base === 'ytd' ? P.ytdLabel : P.lyLabel;
  const rd = useRD(); const d = k.drill === false || e ? null : rd;
  const single = P.start.slice(0, 7) === P.end.slice(0, 7);
  const last = k.series[k.series.length - 1];
  const ctx = vals.length > 3 && last !== null && last !== undefined ? context(vals, k, single, k.series.every((x) => x !== null) ? P.seriesLabels : []) : null;
  return (
    <div className={clsx('epr-kpi kpi-card', d && 'is-link')} title={[k.description, ctx?.text].filter(Boolean).join(' — ')} {...clickable(d ? () => d.kpi(k) : undefined)}>
      <div className="kpi-top">{e && part ? <Ed className="kpi-label epr-kpi-l" value={k.label} placeholder="Metric name" save={(v) => e.layout(part, (l) => label(l, `kpi:${k.id}`, v))} /> : <span className="kpi-label epr-kpi-l">{k.label}</span>}<Delta k={k} base={base} /></div>
      <div className="kpi-value">{k.value === null ? '—' : IS_PDF ? fmtK(k.value, k.format) : <CountUp value={k.value} format={(n) => fmtK(n, k.format)} />}</div>
      <div className="kpi-cmp"><span>{fmtK(refv, k.format)} in {lab}</span></div>
      <div className="kpi-spark"><Barre k={k} P={P} refv={refv} /></div>
    </div>
  );
}
/** Where the latest month sits in the trailing monthly series — a quick sense of "is this unusual?".
 *  The series is monthly, so for multi-month periods it describes the latest month, and says so. */
function context(vals: number[], k: Kpi, single: boolean, labels: string[] = []): { text: string; t: string } | null {
  const v = vals[vals.length - 1]; const hist = vals.slice(0, -1); if (hist.length < 3) return null;
  const span = labels.length >= hist.length + 1 ? `${labels[labels.length - 1 - hist.length]}–${labels[labels.length - 2]}` : `previous ${hist.length} months`;
  const hi = Math.max(...hist), lo = Math.min(...hist), n = hist.length + 1; const pre = single ? '' : 'Latest month ';
  const good = k.higherIsBetter === false ? 'bad' : k.higherIsBetter === true ? 'good' : 'flat', bad = good === 'good' ? 'bad' : good === 'bad' ? 'good' : 'flat';
  if (v > hi) return { text: `${pre}highest in ${n} months`.replace(/^h/, 'H'), t: good };
  if (v < lo) return { text: `${pre}lowest in ${n} months`.replace(/^l/, 'L'), t: bad };
  const avg = hist.reduce((a, b) => a + b, 0) / hist.length;
  if (!avg) return null;
  const p = (v - avg) / Math.abs(avg);
  if (Math.abs(p) < 0.03) return { text: `${pre}in line with the ${span} average`.replace(/^i/, 'I'), t: 'flat' };
  return { text: `${pre}${p > 0 ? 'above' : 'below'} the ${span} average by ${Math.abs(p * 100).toFixed(0)}%`.replace(/^([ab])/, (m) => m.toUpperCase()), t: p > 0 ? good : bad };
}
/** Words rise in one after another — used when AI text arrives live. */
function Words({ text, live }: { text: string; live?: boolean }) {
  if (!live) return <>{text}</>;
  return <span className="epr-words" aria-label={text}>{text.split(/(\s+)/).map((w, i) => (/\s+/.test(w) ? w : <span key={i} aria-hidden style={{ animationDelay: `${Math.min(i, 120) * 18}ms` }}>{w}</span>))}</span>;
}
const sentences = (t: string) => t.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z₹0-9"“(])/).filter(Boolean);
/** The reading under a visual; its first sentence is already the heading. */
function Note({ text }: { text?: string }) {
  return text ? <div className="epr-note"><p>{text}</p></div> : null;
}
/** Shape AI prose for reading: a short standfirst (first 1–2 sentences), then paragraphs of ~2 sentences. */
function shape(text: string): string[] {
  const paras = text.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const all = paras.flatMap((p) => sentences(p));
  if (all.length < 3) return paras;
  const leadN = all[0].length < 90 && all.length > 3 ? 2 : 1;
  const out = [all.slice(0, leadN).join(' ')];
  const rest = all.slice(leadN);
  for (let i = 0; i < rest.length; i += 2) out.push(rest.slice(i, i + 2).join(' '));
  return out;
}
/** What the data says, in one short paragraph. Older, longer texts show their opening and keep the rest behind one button. */
function Prose({ text, part, live }: { text?: string; part: string; live?: boolean }) {
  const e = useEdit(); const [all, setAll] = useState(false);
  if (e) return <Ed as="div" className="epr-prose-ed" part={part} path={['summary']} value={text} placeholder="What the data says" />;
  if (!text) return <Shimmer lines={4} />;
  const paras = shape(text); const long = text.split(/\s+/).length > 170; const shown = long && !all ? paras.slice(0, 2) : paras;
  return <>{shown.map((p, i) => <p key={i} className={i === 0 ? 'lead' : ''}><Words text={p} live={live && i === 0} /></p>)}
    {long && !IS_PDF && <button className="pr-more no-print" aria-expanded={all} onClick={() => setAll((x) => !x)}>{all ? 'Show less' : 'Read more'}</button>}</>;
}
function ChartCard({ c, h = 280 }: { c: Chart; h?: number }) {
  return (
    <figure className="epr-card">
      <figcaption className="epr-card-h"><span className="epr-card-t">{c.title}</span></figcaption>
      <InteractiveChart result={c.result} chart={c.chart} seriesBy={c.seriesBy} y={c.y} height={h} minimal />
    </figure>
  );
}
type Row = Record<string, unknown>;
const VERDICT_TONE: Record<string, string> = { 'Strong improvement': 'g2', 'Good change': 'g1', Neutral: 'n', Weaker: 'b1', 'Poor change': 'b2', 'Too early to call': 'n' };
/** Permanent trainer changes: before → after for every metric, with a verdict. */
function TrainerChanges({ t }: { t: Table }) {
  const rows = t.result.rows as Row[];
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 8);
  const cnt = (re: RegExp) => rows.filter((r) => re.test(String(r.verdict))).length;
  const M: [string, string, Format, boolean][] = [['classes', 'Classes', 'number', true], ['avg', 'Avg attendance', 'decimal', true], ['fill', 'Fill', 'percent', true], ['rev', 'Revenue / class', 'currency', true], ['empty', 'Empty classes', 'percent', false], ['showup', 'Show-up', 'percent', true], ['lcr', 'Late cancels', 'percent', false]];
  return (
    <div className="epr-card epr-card-wide epr-tch">
      <div className="epr-card-h"><span className="epr-card-t">{t.title}</span><span className="epr-card-tag">{rows.length} changes · <b className="g">{cnt(/improvement|Good/)} good</b> · <b className="b">{cnt(/Weaker|Poor/)} weaker</b> · {cnt(/Neutral|early/)} neutral / early</span></div>
      <div className="epr-tch-list">{shown.map((r, i) => { const [from, to] = String(r.change).split(' → '); return (
        <div key={i} className="epr-tch-row">
          <div className="hd"><div className="min-w-0"><div className="slot">{String(r.slot)}</div><div className="who"><span>{from}</span><i>→</i><b>{to}</b><em>from {String(r.changed_on)}</em></div></div>
            <span className={clsx('vd', VERDICT_TONE[String(r.verdict)] ?? 'n')}>{String(r.verdict)}<small>{Number(r.score) > 0 ? '+' : ''}{Number(r.score).toFixed(1)}</small></span></div>
          <div className="mx">{M.map(([k, label, f, up]) => { const b = r[`${k}_before`] as number | null, a = r[`${k}_after`] as number | null;
            const d = b === null || a === null ? null : a - b; const good = d === null || Math.abs(d) < 1e-9 || k === 'classes' ? 0 : (d > 0) === up ? 1 : -1;
            return <div key={k}><span>{label}</span><div className="ba"><em>{fmt(b, f)}</em><i>→</i><b>{fmt(a, f)}</b></div><small className={good > 0 ? 'g' : good < 0 ? 'b' : ''}>{d === null || k === 'classes' ? '\u00a0' : `${d > 0 ? '▲' : d < 0 ? '▼' : '•'} ${f === 'percent' ? `${Math.abs(d * 100).toFixed(1)} pp` : fmt(Math.abs(d), f)}`}</small></div>; })}</div>
        </div>); })}</div>
      {rows.length > 8 && <button className="epr-tch-more" onClick={() => setAll((x) => !x)}>{all ? 'Show fewer' : `Show all ${rows.length} changes`}</button>}
      <Note text={t.note} />
    </div>
  );
}
/** Trainer × format as a heat matrix: avg attendance per cell, fill and classes beneath, best format marked. */
function TrainerFormat({ t }: { t: Table }) {
  const rows = t.result.rows as Row[];
  const fk = (r: Row) => String(r.format), tk = (r: Row) => String(r.teacher);
  const formats = [...new Set(rows.map(fk))].filter((f) => f !== 'Other').sort();
  const byT = new Map<string, Map<string, Row>>();
  for (const r of rows) { if (!byT.has(tk(r))) byT.set(tk(r), new Map()); byT.get(tk(r))!.set(fk(r), r); }
  const trainers = [...byT.keys()].sort((a, b) => [...byT.get(b)!.values()].reduce((x, r) => x + Number(r.classes ?? 0), 0) - [...byT.get(a)!.values()].reduce((x, r) => x + Number(r.classes ?? 0), 0));
  const avgs = rows.map((r) => Number(r.class_average)).filter((x) => isFinite(x)); const lo = Math.min(...avgs), hi = Math.max(...avgs);
  return (
    <div className="epr-card epr-card-wide">
      <div className="epr-card-h"><span className="epr-card-t">Trainer × format</span><span className="epr-card-tag">{trainers.length} trainers · cell = avg attendance · ★ trainer's strongest format</span></div>
      <div className="epr-tf-wrap"><table className="epr-tf"><thead><tr><th>Trainer</th>{formats.map((f) => <th key={f}>{f}</th>)}<th>Total classes</th></tr></thead>
        <tbody>{trainers.map((tr) => { const m = byT.get(tr)!; const best = [...m.values()].filter((r) => Number(r.classes) >= 3).sort((a, b) => Number(b.class_average) - Number(a.class_average))[0];
          return <tr key={tr}><th>{tr}</th>{formats.map((f) => { const r = m.get(f); if (!r) return <td key={f} className="e">—</td>; const a = Number(r.class_average); const x = hi > lo ? (a - lo) / (hi - lo) : 0.5;
            return <td key={f} style={{ ['--h' as string]: x.toFixed(2) }}><b>{fmt(a, 'decimal')}{best === r && m.size > 1 ? <i>★</i> : null}</b><span>{fmt(r.fill_rate as number, 'percent')} fill · {String(r.classes)} cl</span></td>; })}
            <td className="tot">{[...m.values()].reduce((x, r) => x + Number(r.classes ?? 0), 0)}</td></tr>; })}</tbody></table></div>
      <Note text={t.note} />
    </div>
  );
}
/** Sales chapter: discount economics with a profitability verdict. */
function Discounts({ d }: { d: NonNullable<Section['discounts']> }) {
  const tone = /^Profitable/.test(d.verdict) ? 'g' : /^(Marginal|Too early|No discounted)/.test(d.verdict) ? 'n' : 'b';
  return (
    <div className="epr-card epr-disc">
      <div className="epr-card-h"><span className="epr-card-t">Discount economics</span><span className={clsx('epr-disc-v', tone)}>{d.verdict}</span></div>
      <div className="epr-disc-g">{d.kpis.map((k) => <div key={k.label}><span>{k.label}</span><b>{fmt(k.value, k.format)}</b>{k.compare !== undefined && <em>vs {fmt(k.compare ?? null, k.format)}</em>}</div>)}</div>
    </div>
  );
}
/** A table that only has to be read: no search box or buttons. The full tool opens when there are more rows or on request. */
function PlainTable({ t }: { t: Table }) {
  const [full, setFull] = useState(false); const special = (t.result as { kind?: string }).kind === 'trainer_changes' || /^Trainer × format/.test(t.was ?? t.title);
  const cols = t.result.columns; const rows = t.result.rows as Row[]; const d = useRD();
  if (special || full || cols.length > 9) return <TableCard t={t} rows={6} />;
  const show = (c: typeof cols[number], v: unknown) => (c.kind === 'dimension' || c.kind === 'period' ? String(v ?? '') : c.kind === 'change' ? fmtDelta(v as number | null, (c.format ?? 'percent') as Format) : fmt(v as number | null, c.format));
  const tot = rows.length <= 6 ? t.result.totals as Row | undefined : undefined;
  return (
    <div className="epr-card epr-card-wide">
      <div className="epr-card-h"><span className="epr-card-t">{t.title}</span></div>
      <div className="epr-table"><table className="pr-ctab pr-ptab"><thead><tr>{cols.map((c) => <th key={c.key}>{c.label}</th>)}</tr></thead>
        <tbody>{rows.slice(0, 6).map((r, i) => <tr key={i}>{cols.map((c) => <td key={c.key}>{show(c, r[c.key])}</td>)}</tr>)}</tbody>
        {tot && <tfoot><tr>{cols.map((c, i) => <td key={c.key}>{i === 0 ? 'All' : tot[c.key] === undefined ? '' : show(c, tot[c.key])}</td>)}</tr></tfoot>}</table></div>
      {(rows.length > 6 || d) && !IS_PDF && <button className="pr-more no-print" onClick={() => setFull(true)}>{rows.length > 6 ? `See all ${rows.length} rows` : 'Open as a full table'}</button>}
      <Note text={t.note} />
    </div>
  );
}
function TableCard({ t, rows = 10 }: { t: Table; rows?: number }) {
  if ((t.result as { kind?: string }).kind === 'trainer_changes') return <TrainerChanges t={t} />;
  if (/^Trainer × format/.test(t.was ?? t.title)) return <TrainerFormat t={t} />;
  const n = t.result.rows.length;
  return (
    <div className="epr-card epr-card-wide">
      <div className="epr-card-h"><span className="epr-card-t">{t.title}</span><span className="epr-card-tag">{IS_PDF && n > 15 ? `First 15 of ${n} rows` : `${n} row${n === 1 ? '' : 's'}`}</span></div>
      <div className="epr-table"><AdvancedTable result={t.result} compact pageSize={IS_PDF ? 15 : rows} /></div>
      <Note text={t.note} />
    </div>
  );
}
/** Metric cards, spread over full rows. An admin can rename, move, remove or add cards (up to eight) and write their own. */
function KpiGrid({ kpis, dflt, base, P, part, layout }: { kpis: Kpi[]; dflt: number; base: Base; P: ReportPeriod; part: string; layout?: Layout }) {
  const e = useEdit();
  const pool = kpis.filter((k) => k.value !== null); const own = (layout?.blocks ?? []).filter((b): b is Extract<CustomBlock, { kind: 'metric' }> => b.kind === 'metric');
  const ids = shownIds(pool.map((k) => k.id), pool.slice(0, dflt).map((k) => k.id), layout, 'kpis').slice(0, Math.max(0, MAX_CARDS - own.length));
  const ks = ids.map((id) => pool.find((k) => k.id === id)!); const n = ks.length + own.length;
  const at = (id: string) => `kpi:${id}`;
  const options: AddOption[] = n >= MAX_CARDS ? [] : [{ group: 'Your own', label: 'Metric with your own text', run: () => e?.layout(part, (l) => addBlock(l, blank.metric())) },
    ...pool.filter((k) => !ids.includes(k.id)).map((k) => ({ group: 'Computed metrics', label: k.label, run: () => e?.layout(part, (l) => put(l, 'kpis', ids, k.id)) }))];
  if (!n && !e) return null;
  const spans = cardSpans(n);
  return (
    <div>
      {n > 0 && <div className="kpi-wrap"><div className="kpi-grid">
        {ks.map((k, i) => <div key={k.id} className="pr-kslot pr-el" style={{ ['--s' as string]: spans[i] }}><KpiCard k={k} base={base} P={P} part={part} />
          <Tools what={k.label} first={!i} last={i === ks.length - 1} onMove={(d) => e?.layout(part, (l) => ({ ...l, kpis: move(ids, i, d) }))} onRemove={() => e?.layout(part, (l) => take(l, 'kpis', ids, k.id))}>
            <button type="button" title="Replace with a card you can write in" onClick={() => e?.layout(part, (l) => addBlock(take(l, 'kpis', ids, k.id), { id: newId('b'), kind: 'metric', label: l.labels?.[at(k.id)] ?? k.label, value: fmtK(k.value, k.format), note: `${fmtK(k.prev, k.format)} in ${P.prevLabel}` }))}>Edit value</button></Tools></div>)}
        {own.map((b, i) => <div key={b.id} className="pr-kslot" style={{ ['--s' as string]: spans[ks.length + i] }}><CustomMetric b={b} part={part} /></div>)}
      </div></div>}
      {e && (options.length ? <div className="pr-addrow" style={{ marginTop: 14 }}><AddMenu label="Add metric card" options={options} /></div> : <p className="epr-small no-print" style={{ marginTop: 10 }}>Eight cards is the most one section shows. Remove one to add another.</p>)}
    </div>
  );
}
/** Full board scorecard — every headline metric against all three baselines. */
function Scorecard({ kpis, P, title = 'All metrics' }: { kpis: Kpi[]; P: ReportPeriod; title?: string }) {
  const cell = (k: Kpi, ref: number | null, c: number | null) => { const t = tone(k, c); return (
    <td className="ref"><span>{fmtK(ref, k.format)}</span><em className={t > 0 ? 'good' : t < 0 ? 'bad' : ''}>{fmtDelta(c, k.format)}</em></td>
  ); };
  const status = (k: Kpi) => { const s = [k.chg, k.chgYtd, k.chgLy].map((c) => tone(k, c)).reduce<number>((a, b) => a + b, 0); return s >= 2 ? 'good' : s <= -2 ? 'bad' : 'mixed'; };
  const d = useRD();
  return (
    <div className="epr-card epr-card-wide">
      <div className="epr-card-h"><span className="epr-card-t">{title}</span><span className="epr-card-tag">{kpis.length} metrics</span></div>
      <div className="epr-score-wrap"><table className="epr-score">
        <thead><tr><th className="m">Metric</th><th>{P.label}</th><th>vs {P.prevLabel}</th><th>vs {P.ytdLabel}</th><th>vs {P.lyLabel}</th><th className="tr">Trend</th><th>Status</th></tr></thead>
        <tbody>{kpis.map((k) => { const vals = k.series.filter((v): v is number => v !== null); const st = status(k); return (
          <tr key={k.id} title={k.description} {...clickable(d && k.drill !== false ? () => d.kpi(k) : undefined)}>
            <td className="m">{k.label}</td>
            <td className="v">{fmtK(k.value, k.format)}</td>
            {cell(k, k.prev, k.chg)}{cell(k, k.ytd, k.chgYtd)}{cell(k, k.ly, k.chgLy)}
            <td className="tr">{vals.length > 2 ? <Sparkline values={vals} height={24} color={st === 'good' ? 'var(--epr-good)' : st === 'bad' ? 'var(--epr-bad)' : 'var(--accent)'} format={(x) => fmtK(x, k.format)} /> : '—'}</td>
            <td><span className={clsx('epr-pill', st)}>{st === 'good' ? 'On track' : st === 'bad' ? 'At risk' : 'Mixed'}</span></td>
          </tr>
        ); })}</tbody>
      </table></div>
    </div>
  );
}
function Funnel({ f }: { f: { title: string; steps: { label: string; value: number | null }[] } }) {
  const max = Math.max(...f.steps.map((s) => s.value ?? 0), 1);
  return (
    <div className="epr-card">
      <div className="epr-card-h"><span className="epr-card-t">{f.title}</span></div>
      <div className="epr-funnel">{f.steps.map((s, i) => {
        const prev = i ? f.steps[i - 1].value : null; const rate = prev && s.value !== null ? s.value / prev : null;
        return (
          <div key={s.label} className="epr-funnel-row" style={{ ['--w' as string]: `${Math.max(8, ((s.value ?? 0) / max) * 100)}%`, ['--d' as string]: `${i * 120}ms` }}>
            <div className="epr-funnel-bar"><b>{s.value === null ? '—' : fmt(s.value, 'number')}</b></div>
            <div className="epr-funnel-lab">{s.label}{rate !== null && <em>{(rate * 100).toFixed(1)}% of previous step</em>}</div>
          </div>
        );
      })}</div>
    </div>
  );
}
function Heat({ hm }: { hm: NonNullable<Section['heatmap']> }) {
  const d = useRD();
  const vals = Object.values(hm.cells).map((c) => c.fill).filter((v): v is number => v !== null);
  const max = Math.max(...vals, 0.01);
  return (
    <div className="epr-card epr-heat-card">
      <div className="epr-card-h"><span className="epr-card-t">Fill rate by weekday and hour</span><span className="epr-card-tag">% of capacity</span></div>
      <div className="epr-heat-wrap"><table className="epr-heat"><thead><tr><th />{hm.cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{hm.rows.map((r) => <tr key={r}><th>{r.slice(0, 3)}</th>{hm.cols.map((c) => { const cell = hm.cells[`${r}|${c}`]; if (!cell || cell.fill === null) return <td key={c} className="empty" />; const a = cell.fill / max;
          return <td key={c} {...clickable(d ? () => d.slice('fill_rate', [{ dimension: 'day_of_week', op: 'in', values: [r] }, { dimension: 'hour', op: 'in', values: [c] }], [r, c], cell.fill) : undefined)} title={`${r} ${c}: ${(cell.fill * 100).toFixed(0)}% fill · ${cell.classes} classes`} style={{ background: `color-mix(in srgb, var(--accent) ${Math.round(8 + a * 82)}%, transparent)`, color: a > 0.55 ? '#fff' : undefined }}>{Math.round(cell.fill * 100)}</td>; })}</tr>)}</tbody></table></div>
    </div>
  );
}
function Gauge({ v }: { v: number | null }) {
  const p = Math.max(0, Math.min(100, v ?? 0)); const C = 2 * Math.PI * 52;
  return (
    <svg viewBox="0 0 120 120" className="epr-gauge" aria-label={`Index ${v?.toFixed(1) ?? 'n/a'}`}>
      <circle cx="60" cy="60" r="52" className="trk" />
      <circle cx="60" cy="60" r="52" className="val" strokeDasharray={`${(p / 100) * C} ${C}`} />
      <text x="60" y="58" textAnchor="middle" className="n">{v === null ? '—' : v.toFixed(1)}</text>
      <text x="60" y="76" textAnchor="middle" className="l">of 100</text>
    </svg>
  );
}
function TopBottom({ lists }: { lists: List[] }) {
  const [i, setI] = useState(0); const [side, setSide] = useState<'top' | 'bottom'>('top');
  const d = useRD();
  const l = lists[i]; if (!l) return null;
  const items = side === 'top' ? l.top : l.bottom;
  const max = Math.max(...items.map((x) => Math.abs(x.value ?? 0)), 1e-9);
  return (
    <div className="epr-card epr-tb">
      <div className="epr-card-h"><span className="epr-card-t">Top and bottom performers</span></div>
      <div className="epr-tb-ctrl">
        <div className="epr-seg">{lists.map((x, j) => <button key={x.id} className={clsx(j === i && 'on')} onClick={() => setI(j)}>{x.title}</button>)}</div>
        <div className="epr-seg sm"><button className={clsx(side === 'top' && 'on')} onClick={() => setSide('top')}><TrendingUp size={12} />Top 5</button><button className={clsx(side === 'bottom' && 'on')} onClick={() => setSide('bottom')}><TrendingDown size={12} />Bottom 5</button></div>
      </div>
      <div className="epr-tb-sub">Ranked by {l.metric.toLowerCase()}</div>
      <ol className="epr-tb-list" key={`${i}-${side}`}>{items.map((x, j) => (
        <li key={x.name} style={{ ['--d' as string]: `${j * 70}ms` }} {...clickable(d && l.dimKey && l.metricKey ? () => d.slice(l.metricKey!, [{ dimension: l.dimKey!, op: 'in', values: [x.name] }], [x.name], x.value) : undefined)}>
          <span className={clsx('rk', side)}>{j + 1}</span>
          <div className="nm"><b className="flex items-center gap-2">{l.dimKey === 'teacher' && <TrainerAvatar name={x.name} size={24} />}{x.name}</b>{x.sub && <em>{x.sub}</em>}<div className="bar"><i className={side} style={{ width: `${(Math.abs(x.value ?? 0) / max) * 100}%` }} /></div></div>
          <span className="v">{fmtK(x.value, l.format)}</span>
        </li>
      ))}</ol>
    </div>
  );
}
/* ── deep set for edits ── */
function setIn<T>(obj: T, path: Path, v: unknown): T {
  const root = structuredClone(obj ?? {}) as Record<string | number, unknown>;
  let o = root;
  path.slice(0, -1).forEach((k, i) => { if (o[k] == null) o[k] = typeof path[i + 1] === 'number' ? [] : {}; o = o[k] as Record<string | number, unknown>; });
  o[path[path.length - 1]] = v;
  return root as T;
}

/* ── live build console: the AI plans first, then writes each section; the report assembles as parts land ── */
type Step = { id: string; label: string; state: 'done' | 'writing' | 'queued' };
function BuildConsole({ steps, hints, started }: { steps: Step[]; hints: string[]; started: number }) {
  const [now, setNow] = useState(Date.now());
  const [h, setH] = useState(0);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); const u = setInterval(() => setH((x) => x + 1), 2600); return () => { clearInterval(t); clearInterval(u); }; }, []);
  const done = steps.filter((s) => s.state === 'done').length;
  const cur = steps.find((s) => s.state === 'writing');
  return (
    <div className="epr-build">
      <div className="epr-build-h">
        <span className="epr-orb" aria-hidden><i /><i /><i /></span>
        <div className="min-w-0 flex-1">
          <div className="epr-eyebrow">Building your review · {Math.round((now - started) / 1000)}s</div>
          <div className="epr-build-t">{cur ? cur.label : 'Assembling…'}</div>
          {hints.length > 0 && <div className="epr-build-hint" key={h}>Looking at — {hints[h % hints.length]}</div>}
        </div>
        <div className="epr-build-pct">{Math.round((done / steps.length) * 100)}<small>%</small></div>
      </div>
      <div className="epr-build-bar"><i style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="epr-build-steps">{steps.map((s) => (
        <li key={s.id} className={s.state}><span className="dot">{s.state === 'done' ? <Check size={11} /> : s.state === 'writing' ? <Loader2 size={11} className="animate-spin" /> : null}</span>{s.label}</li>
      ))}</ol>
    </div>
  );
}

/* ═════════ landing (inside the app): set up a review, open past ones ═════════ */
function Landing() {
  const navigate = useNavigate();
  const [preset, setPreset] = useState('lm');
  const [month, setMonth] = useState(lastMonthValue());
  const [custom, setCustom] = useState(range('l3'));
  const [locs, setLocs] = useState<string[]>([]);
  const [allLocs, setAllLocs] = useState<string[]>([]);
  const [hist, setHist] = useState<HistoryItem[] | null>(null);
  const [building, setBuilding] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => { api<string[]>('/api/locations').then(setAllLocs).catch(() => {}); api<HistoryItem[]>('/api/review/saved').then(setHist).catch(() => setHist([])); }, []);
  const period = preset === 'custom' ? custom : preset === 'month' ? range('month', month) : range(preset);
  const chip = (on: boolean) => clsx('epr-chip', on && 'on');
  const generate = async () => {
    setBuilding(true); setErr(null);
    try { const s = await api<Saved>('/api/review', { method: 'POST', json: { ...period, locations: locs } }); navigate(`/review/${s.review.id}`); }
    catch (e) { setErr((e as Error).message); setBuilding(false); }
  };
  const del = async (id: string) => { if (!confirm('Delete this review? This cannot be undone.')) return; await api(`/api/review/${id}`, { method: 'DELETE' }); setHist((h) => h?.filter((x) => x.id !== id) ?? null); };
  const when = (d: string) => new Date(d.replace(' ', 'T')).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return (
    <div className="epr h-full overflow-y-auto">
      <div className="epr-land">
        <header className="epr-land-h epr-in">
          <div className="epr-eyebrow">Executive Performance Review</div>
          <h1>Prepare a review</h1>
          <p>Pick a period and studios. The numbers are computed, then the narrative is planned and the review is written section by section — it opens as its own page.</p>
        </header>
        <div className="epr-setup epr-in" style={{ animationDelay: '80ms' }}>
          <div className="epr-setup-row"><span className="epr-setup-l">Period</span><div className="flex flex-wrap gap-1.5">{PRESETS.map(([k, l]) => <button key={k} className={chip(preset === k)} onClick={() => setPreset(k)}>{l}</button>)}</div></div>
          {preset === 'month' && <div className="epr-setup-row"><span className="epr-setup-l">Month</span><input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="epr-input" /></div>}
          {preset === 'custom' && <div className="epr-setup-row"><span className="epr-setup-l">Range</span><input type="date" value={custom.start} onChange={(e) => setCustom({ ...custom, start: e.target.value })} className="epr-input" /><span className="text-ink-3">→</span><input type="date" value={custom.end} onChange={(e) => setCustom({ ...custom, end: e.target.value })} className="epr-input" /></div>}
          <div className="epr-setup-row"><span className="epr-setup-l">Studios</span><div className="flex flex-wrap gap-1.5"><button className={chip(!locs.length)} onClick={() => setLocs([])}>All studios</button>{allLocs.map((l) => <button key={l} className={chip(locs.includes(l))} onClick={() => setLocs((x) => (x.includes(l) ? x.filter((y) => y !== l) : [...x, l]))}>{l}</button>)}</div></div>
          <div className="epr-setup-row epr-setup-go">
            <span className="mr-auto text-xs text-ink-3">{period.start} → {period.end} · {locs.length ? locs.join(', ') : 'all studios'}</span>
            <button className="epr-go" disabled={building} onClick={generate}>{building ? <><Loader2 size={15} className="animate-spin" />Computing numbers…</> : <><Wand2 size={15} />Prepare review</>}</button>
          </div>
          {err && <div className="epr-err"><AlertTriangle size={14} />{err}</div>}
        </div>
        <section className="epr-land-list">
          <div className="epr-eyebrow">Past reviews</div>
          {!hist ? <Shimmer lines={3} /> : !hist.length ? <p className="epr-small">No reviews yet — prepare your first one above.</p> : (
            <div className="epr-land-grid">{hist.map((h, i) => (
              <div key={h.id} className="epr-land-c epr-in" style={{ animationDelay: `${120 + i * 40}ms` }} {...clickable(() => navigate(`/review/${h.id}`))}>
                <div className="epr-land-c-p">{h.label}</div>
                <div className="epr-land-c-s">{h.scope}</div>
                <div className="epr-land-c-f"><span>{when(h.updated_at)}</span><span>{h.ai_parts} parts written</span></div>
                <div className="epr-land-c-a" onClick={(e) => e.stopPropagation()}>
                  <a href={`/review/${h.id}`} target="_blank" rel="noreferrer" title="Open in a new tab"><ArrowUpRight size={14} /></a>
                  <button className="epr-x" title="Delete" onClick={() => del(h.id)}><Trash2 size={13} /></button>
                </div>
              </div>
            ))}</div>
          )}
        </section>
      </div>
    </div>
  );
}

/* ═════════ page ═════════ */
export default function Review({ standalone, publicView }: { embedded?: boolean; standalone?: boolean; publicView?: boolean }) {
  return standalone ? <ReviewDoc publicView={!!publicView} /> : <Landing />;
}

/** Short labels for the narrow chapter rail (full names stay on the chapter headers). */
const RAIL_SHORT: Record<string, string> = { cover: 'Cover', glance: 'Summary', sales: 'Revenue', attendance: 'Engagement', members: 'Members', funnel: 'Acquisition', classes: 'Schedule', trainers: 'Instructors', formats: 'Formats', churn: 'Retention', closing: 'Action plan' };

/** Board-level chapter names (applied to every review, including ones generated before the rename). */
const CHAPTER_TITLES: Record<string, string> = { sales: 'Revenue & Commercial Performance', attendance: 'Client Engagement & Attendance', members: 'Member Behaviour & Patterns', funnel: 'Client Acquisition & Conversion', classes: 'Schedule & Class Utilisation', trainers: 'Instructor Performance', formats: 'Format Portfolio & Economics', churn: 'Membership Retention & Renewals' };
const chTitle = (s: { id: string; title: string; name?: string }) => s.name ?? CHAPTER_TITLES[s.id] ?? s.title;
const railName = (s: { id: string; title: string; name?: string }) => s.name ?? RAIL_SHORT[s.id] ?? s.title;
const GLANCE_TITLE = 'Executive Summary'; const CLOSING_TITLE = 'Strategic Priorities & Action Plan';

const emptyAi = (s?: Section): SectionAI => ({ headline: '', summary: '', takeaways: (s?.takeaways ?? []).map((t) => t.text).slice(0, 3), insights: [], findings: [], recommendations: s?.ruleActions ?? [], notes: {}, source: 'rules', at: new Date().toISOString() });
/** The review with the admin's edits applied: order, names, removed sections and elements. Every view and export reads this. */
function applyEdits(rv: Review, ai: AI): { rv: Review; ai: AI } {
  const doc = ai.doc ?? {}; const gone = new Set(doc.hidden ?? []);
  const name = (l: Layout | undefined, key: string, was: string) => l?.labels?.[key] ?? was;
  const kp = (ks: Kpi[], l?: Layout) => { const h = new Set(l?.hidden ?? []); return ks.filter((k) => !h.has(`kpi:${k.id}`)).map((k) => ({ ...k, label: name(l, `kpi:${k.id}`, k.label) })); };
  const pn = <T extends { id: string; title: string }>(xs: T[], l?: Layout) => { const h = new Set(l?.hidden ?? []); return xs.filter((x) => !h.has(`panel:${x.id}`)).map((x) => ({ ...x, was: x.title, title: name(l, `panel:${x.id}`, x.title) })); };
  const own: Section[] = (doc.custom ?? []).map((c) => ({ id: c.id, title: c.title, icon: '', lead: '', kicker: '', kpis: [], charts: [], tables: [], notes: {}, ruleFindings: [], custom: true }));
  const sections = sortSections([...rv.sections, ...own], doc.order).filter((s) => !gone.has(s.id)).map((s) => {
    const a = ai.sections?.[s.id]; const l = a?.layout; const h = new Set(l?.hidden ?? []); const tone = l?.labels?.verdict as Verdict['tone'] | 'none' | undefined;
    const v = s.verdict ?? a?.verdict; const has = (k: string) => !h.has(`panel:${k}`);
    return { ...s, name: a?.title || undefined, kpis: kp(s.kpis, l), charts: pn(s.charts, l), tables: pn(s.tables, l),
      funnels: has('fn') ? s.funnels : undefined, heatmap: has('hm') ? s.heatmap : undefined, spotlight: has('sp') ? s.spotlight : undefined, formats: has('fm') ? s.formats : undefined, index: has('ix') ? s.index : undefined, discounts: has('dc') ? s.discounts : undefined,
      verdict: tone === 'none' ? undefined : tone ? { tone, label: VERDICTS[tone], why: v?.why ?? '' } : v,
      ...(h.has('takeaways') ? { takeaways: [], ruleFindings: [] } : {}), ...(h.has('actions') ? { ruleActions: [] } : {}), ...(h.has('investigate') ? { investigate: [] } : {}) };
  });
  const secAi = Object.fromEntries(sections.flatMap((s) => { const a = ai.sections?.[s.id] ?? (s.custom ? emptyAi() : undefined); if (!a) return []; const h = new Set(a.layout?.hidden ?? []);
    return [[s.id, { ...a, verdict: s.verdict, notes: a.notes ?? {}, insights: a.insights ?? [], findings: a.findings ?? [], recommendations: a.recommendations ?? [], ...(h.has('summary') ? { summary: '' } : {}), ...(h.has('takeaways') ? { takeaways: [], insights: [], findings: [] } : {}), ...(h.has('actions') ? { recommendations: [] } : {}), ...(h.has('investigate') ? { investigate: [] } : {}) }]]; }));
  const gl = ai.glance; const gh = new Set(gl?.layout?.hidden ?? []); const ids = new Set(sections.map((s) => s.id));
  return {
    rv: { ...rv, sections, scope: doc.labels?.scope ?? rv.scope, cover: { ...rv.cover, photo: doc.photo ?? rv.cover.photo, headlineKpis: kp(rv.cover.headlineKpis, gl?.layout) }, scorecard: kp(rv.scorecard, gl?.layout), studios: gh.has('panel:studios') ? undefined : rv.studios,
      glance: { ...rv.glance, cards: kp(rv.glance.cards, gl?.layout), charts: pn(rv.glance.charts, gl?.layout), tables: pn(rv.glance.tables, gl?.layout), lists: gh.has('panel:tb') ? [] : rv.glance.lists },
      ...(rv.brief ? { brief: { conclusions: rv.brief.conclusions.filter((c) => ids.has(c.section)), decisions: rv.brief.decisions.filter((c) => ids.has(c.section)) } } : {}) },
    ai: { ...ai, sections: secAi, glance: gl && { ...gl, notes: gl.notes ?? {}, insights: gh.has('takeaways') ? [] : gl.insights ?? [], takeaways: gh.has('takeaways') ? [] : gl.takeaways, watch: gh.has('watch') ? [] : gl.watch ?? [], summary: gh.has('summary') ? '' : gl.summary, highlights: (gl.highlights ?? []).filter((x) => ids.has(x.section) && !gh.has(`area:${x.section}`)) } },
  };
}

function ReviewDoc({ publicView }: { publicView: boolean }) {
  const me = useMe();
  const isAdmin = me?.role === 'admin';
  const { reviewId } = useParams();
  const navigate = useNavigate();
  const [saved, setSaved] = useState<Saved | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [failed, setFailed] = useState<Set<string>>(new Set());
  const [fresh, setFresh] = useState<Set<string>>(new Set());   // parts that arrived live this session (animate them)
  const [err, setErr] = useState<string | null>(null);
  const [base, setBase] = useState<Base>('prev');
  const [active, setActive] = useState('cover');
  const [copied, setCopied] = useState(false);
  const [editOn, setEditOn] = useState(false);
  const saveState = useSaveState();
  const [inkSize, setInkSize] = useState(4); const [noteKind, setNoteKind] = useState<NoteKind>('note'); const [notesOpen, setNotesOpen] = useState(false);
  const [brief, setBrief] = useState(() => typeof location !== 'undefined' && new URLSearchParams(location.search).has('brief'));
  const [scale, setScale] = useState(() => { try { return Number(localStorage.getItem('epr-scale')) || 1; } catch { return 1; } });
  const [progress, setProgress] = useState(0);
  const [startedAt] = useState(Date.now());
  const [askOpen, setAskOpen] = useState(false);
  const [spkOpen, setSpkOpen] = useState(false); const [viewOpen, setViewOpen] = useState(false); const [expOpen, setExpOpen] = useState(false); const [expMsg, setExpMsg] = useState<string | null>(null);
  const [spkNotes, setSpkNotes] = useState<Record<string, string>>({});
  const [narr, setNarr] = useState<NarrTrack[]>([]);
  const [roClips, setRoClips] = useState<[string, string, number][]>([]);
  const [media, setMedia] = useState<{ title: string }[]>([]);
  const [mediaRemote, setMediaRemote] = useState<MediaSync | null>(null);
  const [narrRemote, setNarrRemote] = useState<NarrSync | null>(null);
  const [vids, setVids] = useState<{ available: boolean; videos: Record<string, VideoState> }>({ available: false, videos: {} });
  const vidAsked = useRef<string | null>(null);
  const [tool, setTool] = useState<Tool>('none');
  const [ink, setInk] = useState('#e11d48');
  const [present, setPresent] = useState(false); const [pbar, setPbar] = useState(false);
  const [pinBlock, setPinBlock] = useState<Block | null>(null);
  const [extras, setExtras] = useState<Extras>({ pins: [], notes: [] });
  const rootRef = useRef<HTMLDivElement>(null); const mainRef = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const started = useRef<Set<string>>(new Set());
  const latestAi = useRef<AI | null>(null);
  latestAi.current = saved?.ai ?? null;

  useEffect(() => {
    setLoading(true); setSaved(null); started.current = new Set();
    api<Saved>(publicView ? `/api/public/review/${reviewId}` : `/api/review/${reviewId}`).then((sv) => {
      // replay any edit that had not reached the server yet (closed tab, offline, crash)
      const ai = { ...sv.ai, sections: { ...(sv.ai.sections ?? {}) } };
      const g = pendingBody<{ content: GlanceAI }>(`ai:${sv.review.id}:glance`); if (g?.content) ai.glance = g.content;
      const dc = pendingBody<{ content: DocEdits }>(`ai:${sv.review.id}:doc`); if (dc?.content) ai.doc = dc.content;
      for (const s of [...sv.review.sections, ...(ai.doc?.custom ?? [])]) { const p = pendingBody<{ content: SectionAI }>(`ai:${sv.review.id}:${s.id}`); if (p?.content) ai.sections[s.id] = p.content; }
      setSaved({ ...sv, ai });
    }).catch((e) => setErr((e as Error).message)).finally(() => setLoading(false));
  }, [reviewId]);
  useEffect(() => { try { localStorage.setItem('epr-scale', String(scale)); } catch { /* */ } }, [scale]);
  const loadedExtras = useRef<string | null>(null);
  useEffect(() => {
    if (!saved || loadedExtras.current === saved.review.id) return;
    loadedExtras.current = saved.review.id; const id = saved.review.id;
    const server = (saved.ai.extras ?? {}) as Partial<Extras>;
    let ex: Extras = { pins: (server.pins ?? []) as PinItem[], notes: (server.notes ?? []) as ReviewNote[], speaker: server.speaker ?? {}, ink: (server.ink ?? []) as InkStroke[] };
    const pend = pendingBody<{ extras: Extras }>(`extras:${id}`)?.extras; if (pend) ex = { ...ex, ...pend };
    if (publicView) { try { ex = { ...ex, ...JSON.parse(localStorage.getItem(`epr-extras-${id}`) ?? '{}') }; ex.speaker = { ...ex.speaker, ...JSON.parse(localStorage.getItem(`epr-spk-${id}`) ?? '{}') }; } catch { /* */ } }
    extrasRef.current = ex; setExtras(ex); setSpkNotes(ex.speaker ?? {});
  }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  const extrasRef = useRef<Extras>(extras);
  /** Every annotation change is saved at once: functional updates (no lost concurrent edits) → autosave queue. */
  const saveExtras = (fn: (e: Extras) => Extras) => {
    const next = fn(extrasRef.current); extrasRef.current = next; setExtras(next);
    if (liveRef.current) post(extrasEv(next));
    if (!saved) return; const id = saved.review.id;
    if (publicView) { try { localStorage.setItem(`epr-extras-${id}`, JSON.stringify({ notes: next.notes, ink: next.ink })); } catch { /* */ } return; }
    autosave().put(`extras:${id}`, `/api/review/${id}/extras`, { extras: next }, 250);
  };
  const addPin = (part: string) => { if (!pinBlock) return; saveExtras((ex) => ({ ...ex, pins: [...ex.pins, { id: `p${Date.now().toString(36)}`, part, block: pinBlock, at: new Date().toISOString() }] })); setPinBlock(null); setTimeout(() => document.getElementById(`epr-${part}`)?.querySelector('.epr-pins')?.lastElementChild?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 200); };
  const notesApi = { notes: extras.notes, update: (id: string, patch: Partial<ReviewNote>) => saveExtras((ex) => ({ ...ex, notes: ex.notes.map((n) => (n.id === id ? { ...n, ...patch } : n)) })), remove: (id: string) => saveExtras((ex) => ({ ...ex, notes: ex.notes.filter((n) => n.id !== id) })) };
  const placeNote = (e: React.MouseEvent) => {
    if (tool !== 'note') return;
    const sec = (e.target as HTMLElement).closest('[data-spy]') as HTMLElement | null; if (!sec || (e.target as HTMLElement).closest('.epr-sticky')) return;
    const r = sec.getBoundingClientRect();
    saveExtras((ex) => ({ ...ex, notes: [...ex.notes, { id: `n${Date.now().toString(36)}`, sec: sec.id.replace('epr-', ''), x: Math.min(0.82, (e.clientX - r.left) / r.width), y: (e.clientY - r.top) / r.height, text: '', color: NOTE_KINDS[noteKind].tint, kind: noteKind, by: me?.name, at: new Date().toISOString() }] }));
    setTool('none');
  };
  const togglePresent = () => { if (!document.fullscreenElement) { rootRef.current?.requestFullscreen?.().catch(() => {}); setPresent(true); setPbar(true); } else { document.exitFullscreen?.(); } };
  useEffect(() => { const h = () => { if (!document.fullscreenElement) setPresent(false); }; document.addEventListener('fullscreenchange', h); return () => document.removeEventListener('fullscreenchange', h); }, []);

  const writePart = useCallback(async (id: string, part: string, again = false) => {
    setBusy((b) => new Set(b).add(part));
    try {
      const r = await api<{ part: string; content: GlanceAI | SectionAI }>(`/api/review/${id}/ai`, { method: 'POST', json: { part, fresh: again } });
      setFresh((f) => new Set(f).add(part));
      setSaved((s) => (!s || s.review.id !== id ? s : { ...s, ai: part === 'glance' ? { ...s.ai, glance: r.content as GlanceAI } : { ...s.ai, sections: { ...s.ai.sections, [part]: r.content as SectionAI } } }));
    } catch (e) { setFailed((f) => new Set(f).add(part)); setErr(`Writing ${part} failed: ${(e as Error).message}`); }
    finally { setBusy((b) => { const n = new Set(b); n.delete(part); return n; }); }
  }, []);
  // plan first (the overview reads every section), then write the sections three at a time
  useEffect(() => {
    if (!saved || publicView) return;   // public viewers never trigger AI
    const id = saved.review.id;
    const missing = (p: string) => !(p === 'glance' ? saved.ai.glance : saved.ai.sections?.[p]) && !started.current.has(`${id}:${p}`);
    const secs = saved.review.sections.map((s) => s.id).filter(missing);
    const doGlance = missing('glance');
    if (!doGlance && !secs.length) return;
    [...(doGlance ? ['glance'] : []), ...secs].forEach((p) => started.current.add(`${id}:${p}`));
    (async () => {
      if (doGlance) await writePart(id, 'glance');
      let i = 0; const next = async (): Promise<void> => { const p = secs[i++]; if (!p) return; await writePart(id, p); return next(); };
      await Promise.all([next(), next(), next()]);
    })();
  }, [saved, writePart]);

  // scroll-spy + reading progress
  useEffect(() => {
    const root = scroller.current; if (!root || !saved) return;
    const io = new IntersectionObserver((es) => { const v = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (v) setActive(v.target.id.replace('epr-', '')); }, { root, rootMargin: '-30% 0px -60% 0px' });
    const scan = () => root.querySelectorAll('[data-spy]').forEach((el) => io.observe(el)); scan();
    const mo = new MutationObserver(scan); mo.observe(root, { childList: true, subtree: true });
    const onScroll = () => setProgress(root.scrollTop / Math.max(1, root.scrollHeight - root.clientHeight));
    root.addEventListener('scroll', onScroll, { passive: true });
    return () => { io.disconnect(); mo.disconnect(); root.removeEventListener('scroll', onScroll); };
  }, [saved]);
  useEffect(() => { document.querySelector('.epr-nav button.on')?.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' }); }, [active]);

  const editing = editOn && isAdmin && !publicView;
  const view = useMemo(() => (saved ? applyEdits(saved.review, saved.ai) : null), [saved]);
  const rv = view?.rv; const ai = view?.ai; const P = rv?.period; const doc = saved?.ai.doc ?? {};
  const gone = new Set(doc.hidden ?? []);
  const gl = ai?.glance;
  const order = useMemo(() => (rv ? ['glance', ...rv.sections.map((s) => s.id)] : []), [rv]);
  const has = (p: string) => publicView || p.startsWith('x_') || !!(p === 'glance' ? ai?.glance : ai?.sections?.[p]) || failed.has(p);
  // the report assembles in order: a part shows only once it and everything before it is written
  const shown = (() => { let n = 0; for (const p of order) { if (has(p)) n++; else break; } return n; })();
  const building = shown < order.length;
  const visible = new Set(order.slice(0, shown));
  const nav = useMemo(() => rv ? [{ id: 'cover', title: 'Cover' }, ...(gone.has('glance') ? [] : [{ id: 'glance', title: doc.labels?.glance ?? GLANCE_TITLE }]), ...rv.sections.map((s) => ({ id: s.id, title: chTitle(s), rail: railName(s) })), ...(gone.has('closing') ? [] : [{ id: 'closing', title: doc.labels?.closing ?? CLOSING_TITLE }])] as { id: string; title: string; rail?: string }[] : [], [rv, ai]); // eslint-disable-line react-hooks/exhaustive-deps
  const speakerChapters: SpeakerChapter[] = useMemo(() => {
    if (!rv) return [];
    const num = (k: Kpi) => { const c = base === 'prev' ? k.chg : base === 'ytd' ? k.chgYtd : k.chgLy; return { label: k.label, value: fmtK(k.value, k.format), delta: fmtDelta(c, k.format), tone: tone(k, c) }; };
    const recs = (r?: Rec[]) => (r ?? []).map((x) => `${x.title} — ${normaliseOwner(x.owner)}${x.timeline ? `, ${x.timeline}` : ''}`);
    return [
      { id: 'glance', n: '01', title: GLANCE_TITLE, headline: ai?.glance?.headline, summary: ai?.glance?.summary, points: ai?.glance?.takeaways?.length ? ai.glance.takeaways : ai?.glance?.insights ?? [], numbers: rv.cover.headlineKpis.map(num), actions: ai?.glance?.watch ?? [] },
      ...rv.sections.map((x, i) => { const a = ai?.sections[x.id]; return { id: x.id, n: String(i + 2).padStart(2, '0'), title: a?.title ?? x.title, headline: a?.headline, summary: a?.summary, points: a?.takeaways?.length ? a.takeaways : a?.insights?.length ? a.insights : x.ruleFindings.slice(0, 4), numbers: x.kpis.slice(0, 5).map(num), actions: recs(a?.recommendations) }; }),
      { id: 'closing', n: String(rv.sections.length + 2).padStart(2, '0'), title: 'Summary & action plan', headline: ai?.glance?.tagline, points: rv.sections.map((x) => ai?.sections[x.id]?.headline ?? '').filter(Boolean), numbers: [], actions: rv.sections.flatMap((x) => recs(ai?.sections[x.id]?.recommendations?.filter((r) => r.priority === 'high'))) },
    ];
  }, [rv, ai, base]);
  const jump = (id: string) => document.getElementById(`epr-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });

  // keyboard: j / k to move between sections
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement; if (t.isContentEditable || /INPUT|TEXTAREA|SELECT/.test(t.tagName) || e.metaKey || e.ctrlKey) return;
      const ids = nav.map((n) => n.id).filter((id) => document.getElementById(`epr-${id}`)); const i = ids.indexOf(active);
      const k = e.key;
      if (k === 'j' || (present && (k === 'ArrowRight' || k === 'PageDown'))) { e.preventDefault(); jump(ids[Math.min(ids.length - 1, i + 1)]); }
      else if (k === 'k' || (present && (k === 'ArrowLeft' || k === 'PageUp'))) { e.preventDefault(); jump(ids[Math.max(0, i - 1)]); }
      else if (k === 'Escape') setTool('none');
      else if (k === 'f') togglePresent();
      else if (k === '/') { e.preventDefault(); setAskOpen(true); }
      else if (k === '?') setPbar(true);
      else if (k === 'u') saveExtras((ex) => ({ ...ex, ink: (ex.ink ?? []).slice(0, -1) }));
      else if (k === 'c') { if ((extrasRef.current.ink ?? []).length && confirm('Clear all ink on this review?')) saveExtras((ex) => ({ ...ex, ink: [] })); }
      else { const t = ({ l: 'laser', s: 'spot', p: 'pen', h: 'hl', a: 'arrow', r: 'rect', e: 'erase', n: 'note' } as Record<string, Tool>)[k]; if (t) { setPbar(true); setTool((cur) => (cur === t ? 'none' : t)); } }
    };
    window.addEventListener('keydown', h); return () => window.removeEventListener('keydown', h);
  }, [nav, active, present]); // eslint-disable-line react-hooks/exhaustive-deps

  // video explainers: poll status while anything is queued/processing; once every chapter's text exists, queue them (signed-in only)
  const allWritten = !!saved && !!saved.ai.glance && saved.review.sections.every((x) => !!saved.ai.sections?.[x.id]);
  useEffect(() => {
    if (!rv) return; let live = true; let t: ReturnType<typeof setTimeout>;
    const load = async () => {
      try {
        const r = await api<{ available: boolean; videos: Record<string, VideoState> }>(`/api/public/review/${rv.id}/explainers`);
        if (!live) return; setVids(r);
        if (r.available && !publicView && allWritten && vidAsked.current !== rv.id) {
          const missing = ['glance'].filter((p) => !r.videos[p]);
          vidAsked.current = rv.id;
          if (missing.length) { const q = await api<{ videos: Record<string, VideoState> }>(`/api/review/${rv.id}/explainers`, { method: 'POST', json: { parts: missing } }).catch(() => null); if (q && live) setVids({ available: true, videos: q.videos }); }
        }
        const pending = Object.values(r.videos).some((v) => v.status === 'queued' || v.status === 'processing');
        if (live && (pending || (r.available && !allWritten))) t = setTimeout(load, 15_000);
      } catch { /* offline / not set up */ }
    };
    load(); return () => { live = false; clearTimeout(t); };
  }, [rv?.id, allWritten, publicView]); // eslint-disable-line react-hooks/exhaustive-deps
  // the review's own tab title and icon (the server sets the same for shared links / previews)
  useEffect(() => {
    if (!rv) return;
    const prev = document.title; document.title = `${rv.scope} · ${rv.period.label} — ${brief ? 'Executive Brief' : 'Performance Review'} | Physique 57`;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]'); const prevIcon = link?.href;
    if (link) link.href = '/brand/review-mark-64.png';
    return () => { document.title = prev; if (link && prevIcon) link.href = prevIcon; };
  }, [rv?.id, rv?.scope, rv?.period.label, brief]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!rv?.id) return; api<{ tracks: NarrTrack[] }>(`/api/public/review/${rv.id}/narration`).then((q) => setNarr(q.tracks)).catch(() => {});
    api<{ clips: [string, string, number][] }>(`/api/public/review/${rv.id}/readout`).then((q) => setRoClips(q.clips)).catch(() => {});
    api<{ items: { title: string }[] }>(`/api/public/review/${rv.id}/media`).then((q) => setMedia(q.items)).catch(() => {}); }, [rv?.id]);
  const retryVideo = publicView || !rv ? null : (part: string) => { api<{ videos: Record<string, VideoState> }>(`/api/review/${rv.id}/explainers`, { method: 'POST', json: { parts: [part], force: true } }).then((q) => setVids({ available: true, videos: q.videos })).catch((e) => setErr((e as Error).message)); };

  /* ── live presenter: the owner's screen drives every viewer's copy of this report ── */
  const [remote, setRemote] = useState<LiveSync | null>(null);
  const presenter = !publicView && !!rv;
  const [live, setLive] = useState(false);            // presenter: broadcasting
  const [following, setFollowing] = useState(false);  // viewer: presenter is live
  const [rPtr, setRPtr] = useState<{ tool: Tool; sec: string; fx: number; fy: number } | null>(null);
  const [, bump] = useState(0);
  const liveRef = useRef(false); liveRef.current = live && presenter;
  const post = (ev: Record<string, unknown>) => { if (rv) api(`/api/review/${rv.id}/live`, { method: 'POST', json: ev }).catch(() => {}); };
  const throttled = useRef<Record<string, { ev: Record<string, unknown>; timer: ReturnType<typeof setTimeout> | null }>>({});
  const emit = (ev: Record<string, unknown>, every = 0) => {
    if (!liveRef.current) return;
    if (!every) return post(ev);
    const k = String(ev.t); const slot = throttled.current[k] ?? (throttled.current[k] = { ev, timer: null });
    slot.ev = ev; if (slot.timer) return;
    slot.timer = setTimeout(() => { slot.timer = null; post(slot.ev); }, every);
  };
  const sendLive = (st: { part: string; open: boolean; playing: boolean; time: number }) => { if (rv && presenter) post({ t: 'video', ...st }); };
  const scrollEv = () => {
    const sc = scroller.current; if (!sc) return null;
    const top = sc.getBoundingClientRect().top;
    const secs = [...sc.querySelectorAll<HTMLElement>('[data-spy]')];
    const s = secs.find((x) => x.getBoundingClientRect().bottom > top + 1) ?? secs[0];
    if (!s) return { t: 'scroll', sec: null, off: sc.scrollTop };
    const r = s.getBoundingClientRect();
    return { t: 'scroll', sec: s.id, off: (top - r.top) / Math.max(1, r.height) };
  };
  const extrasEv = (ex: Extras) => ({ t: 'extras', extras: { notes: ex.notes, ink: ex.ink ?? [], pins: ex.pins } });
  const toggleLive = (on = !live) => {
    setLive(on); liveRef.current = on;
    post({ t: 'live', on });
    if (on) { post(extrasEv(extrasRef.current)); const se = scrollEv(); if (se) post(se); }
  };
  useEffect(() => { if (presenter && present && !live) toggleLive(true); }, [present]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => { if (liveRef.current && rv) navigator.sendBeacon?.(`/api/review/${rv.id}/live`, new Blob([JSON.stringify({ t: 'live', on: false })], { type: 'application/json' })); }, [rv?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // presenter: capture scroll, clicks, inputs, keyboard chapter jumps, pointer
  useEffect(() => {
    if (!presenter || !live) return;
    const sc = scroller.current;
    const onScroll = () => { const se = scrollEv(); if (se) emit(se, 120); };
    const skip = (el: Element) => !!el.closest('.epr-vid-player, .epr-askp, .epr-sticky, .epr-pbar2, .epr-pbar-fab, .epr-pbar-mini, .epr-exp, [data-live-skip]');
    const onClick = (e: MouseEvent) => {
      if (!e.isTrusted) return;
      const el = interactive(e.target); if (!el || skip(el)) return;
      if (el instanceof HTMLInputElement && el.type !== 'checkbox' && el.type !== 'radio') return;
      if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement || el.isContentEditable) return;
      emit({ t: 'click', d: describe(el) });
    };
    const onInput = (e: Event) => {
      if (!e.isTrusted) return;
      const el = e.target as HTMLElement;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) || skip(el)) return;
      if (el instanceof HTMLInputElement && (el.type === 'password' || el.type === 'file' || el.type === 'checkbox' || el.type === 'radio')) return;
      emit({ t: 'input', d: describe(el), v: el.value }, 150);
    };
    const onMove = (e: PointerEvent) => {
      if (tool !== 'laser' && tool !== 'spot') return;
      const p = sectionPoint(e.clientX, e.clientY); if (p) emit({ t: 'ptr', tool, ...p }, 50);
    };
    sc?.addEventListener('scroll', onScroll, { passive: true });
    document.addEventListener('click', onClick, true);
    document.addEventListener('input', onInput, true); document.addEventListener('change', onInput, true);
    window.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      sc?.removeEventListener('scroll', onScroll); document.removeEventListener('click', onClick, true);
      document.removeEventListener('input', onInput, true); document.removeEventListener('change', onInput, true);
      window.removeEventListener('pointermove', onMove);
    };
  }, [presenter, live, tool]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (presenter && live && tool !== 'laser' && tool !== 'spot') emit({ t: 'ptr', tool: 'none' }); }, [tool, live]); // eslint-disable-line react-hooks/exhaustive-deps
  // viewers: follow
  useEffect(() => {
    // the server-side PDF printer must not hold an open stream, or the page never goes network-idle
    if (!rv || presenter || IS_PDF) return;
    const es = new EventSource(`/api/public/review/${rv.id}/live`);
    es.onmessage = (m) => {
      let ev: Record<string, unknown>; try { ev = JSON.parse(m.data); } catch { return; }
      switch (ev.t) {
        case 'video': setRemote(ev as unknown as LiveSync); break;
        case 'narr': setNarrRemote(ev as unknown as NarrSync); break;
        case 'media': setMediaRemote({ ...(ev as unknown as MediaSync), rx: performance.now() }); break;
        case 'live': setFollowing(!!ev.on); if (!ev.on) setRPtr(null); break;
        case 'scroll': {
          const sc = scroller.current; if (!sc) break;
          const s = ev.sec ? document.getElementById(String(ev.sec)) : null;
          if (!s) { if (!ev.sec) sc.scrollTop = Number(ev.off) || 0; break; }
          const r = s.getBoundingClientRect();
          sc.scrollTop += r.top - sc.getBoundingClientRect().top + Number(ev.off) * r.height;
          break;
        }
        case 'click': { const el = locate(ev.d as ElDesc); el?.click(); break; }
        case 'input': { const el = locate(ev.d as ElDesc); if (el) setValue(el, ev.v as string); break; }
        case 'ptr': setRPtr(ev.tool === 'laser' || ev.tool === 'spot' ? { tool: ev.tool as Tool, sec: String(ev.sec), fx: Number(ev.fx), fy: Number(ev.fy) } : null); break;
        case 'extras': {
          const x = ev.extras as Partial<Extras>;
          const next = { ...extrasRef.current, notes: x.notes ?? [], ink: x.ink ?? [], pins: x.pins ?? extrasRef.current.pins };
          extrasRef.current = next; setExtras(next); break;
        }
      }
    };
    return () => es.close();
  }, [rv?.id, presenter]); // eslint-disable-line react-hooks/exhaustive-deps
  // viewer laser position tracks their own scroll
  useEffect(() => { const sc = scroller.current; if (!rPtr || !sc) return; const f = () => bump((x) => x + 1); sc.addEventListener('scroll', f, { passive: true }); return () => sc.removeEventListener('scroll', f); }, [rPtr]);
  const uploadVideo = publicView || !rv ? null : async (part: string, f: File) => {
    const fd = new FormData(); fd.append('file', f);
    try { const q = await api<{ videos: Record<string, VideoState> }>(`/api/review/${rv.id}/video?part=${part}`, { method: 'POST', body: fd }); setVids((o) => ({ ...o, videos: q.videos })); }
    catch (e) { setErr((e as Error).message); }
  };

  const openDrill = useDrill();
  const drillApi: DrillApi | null = rv && P && openDrill ? (() => {
    const loc: DrillFilter[] = rv.request.locations.length ? [{ dimension: 'location', op: 'in', values: rv.request.locations }] : [];
    const slice: DrillApi['slice'] = (metric, filters, ctx, expected = null) => openDrill({ metric, filters: [...loc, ...filters], start: rv.request.start, end: rv.request.end, context: [...ctx, rv.scope, P.label], expected });
    return { slice, kpi: (k, extra = [], ctx = []) => slice(k.id, extra, [k.label, ...ctx], k.value) };
  })() : null;

  /* every change replaces one part's content, is queued for saving at once and can be undone */
  const [undo, setUndo] = useState<{ part: string; was: object }[]>([]);
  const partOf = (a: AI, part: string): object | undefined => (part === 'glance' ? a.glance : part === 'doc' ? a.doc : a.sections?.[part]);
  const writeEdit = (part: string, next: object, record = true) => {
    const a0 = latestAi.current; if (!a0 || !saved) return;
    if (record) { const was = partOf(a0, part) ?? (part === 'doc' ? {} : emptyAi(saved.review.sections.find((s) => s.id === part))); setUndo((u) => [...u.slice(-49), { part, was }]); }
    const nextAi: AI = part === 'glance' ? { ...a0, glance: next as GlanceAI } : part === 'doc' ? { ...a0, doc: next as DocEdits } : { ...a0, sections: { ...a0.sections, [part]: next as SectionAI } };
    latestAi.current = nextAi;                                   // the next change builds on this one, even before re-render
    setSaved((s) => (s ? { ...s, ai: nextAi } : s));
    autosave().put(`ai:${saved.review.id}:${part}`, `/api/review/${saved.review.id}/ai/${part}`, { content: next }, 400);
  };
  const current = (part: string) => { const a = latestAi.current; return (a && partOf(a, part)) ?? (part === 'doc' ? {} : emptyAi(saved?.review.sections.find((s) => s.id === part))); };
  const editApi: EditApi = {
    on: editing,
    set: (part, path, value) => writeEdit(part, { ...setIn(current(part), path, value), ...(part === 'doc' ? {} : { edited: true }) }),
    layout: (part, fn) => { const c = current(part) as { layout?: Layout }; writeEdit(part, { ...c, layout: fn(c.layout ?? {}), edited: true }); },
  };
  const editDoc = (fn: (d: DocEdits) => DocEdits) => writeEdit('doc', fn(current('doc') as DocEdits));
  const undoLast = () => { const u = undo[undo.length - 1]; if (!u) return; setUndo((x) => x.slice(0, -1)); writeEdit(u.part, u.was, false); };
  const secTools = (id: string) => { const ids = rv?.sections.map((s) => s.id) ?? []; const i = ids.indexOf(id);
    return <Tools what="section" first={i <= 0} last={i === ids.length - 1} onMove={i < 0 ? undefined : (d) => editDoc((x) => ({ ...x, order: move(ids, i, d) }))} onRemove={() => editDoc((x) => hide(x, id))} />; };
  const addSection = () => { const id = newId('x'); const ids = rv?.sections.map((s) => s.id) ?? []; editDoc((x) => ({ ...x, custom: [...(x.custom ?? []), { id, title: 'New section' }], order: [...ids, id] })); setTimeout(() => jump(id), 200); };
  const removed = [...(saved?.review.sections ?? []), ...(doc.custom ?? []), { id: 'glance', title: GLANCE_TITLE }, { id: 'closing', title: CLOSING_TITLE }].filter((s) => gone.has(s.id));

  const downloadPdf = async (id: string, msg: (m: string | null) => void) => {
    msg('Preparing PDF… this takes 20–40 seconds');
    const r = await fetch(`/api/review/${id}/pdf${brief ? '?brief=1' : ''}`, { credentials: 'include' });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? `PDF failed (${r.status})`);
    const name = /filename="([^"]+)"/.exec(r.headers.get('Content-Disposition') ?? '')?.[1] ?? 'review.pdf';
    const url = URL.createObjectURL(await r.blob()); const a = document.createElement('a'); a.href = url; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(url), 5000);
  };
  const runExport = async (label: string, fn: (r: HTMLElement, t: string) => unknown, isCopy = false) => {
    const r = mainRef.current; if (!r || !rv) return;
    const title = `${rv.scope} — Performance Review — ${rv.period.label}`;
    try { await fn(r, title); setExpMsg(isCopy ? label : `${label} downloaded`); } catch (e) { setExpMsg(`Could not export: ${(e as Error).message}`); }
    setTimeout(() => setExpMsg(null), 2200);
  };
  const copyLink = async () => { if (!rv) return; try { await navigator.clipboard.writeText(`${location.origin}/review/${rv.id}`); setCopied(true); setTimeout(() => setCopied(false), 1600); } catch { /* */ } };
  const refresh = async () => {
    if (!rv || !confirm('Recompute every number from the latest data? A fresh review will be written.')) return;
    try { const s = await api<Saved>('/api/review', { method: 'POST', json: { ...rv.request, fresh: true } }); navigate(`/review/${s.review.id}`); } catch (e) { setErr((e as Error).message); }
  };

  const hints = useMemo(() => rv ? rv.sections.flatMap((s) => s.ruleFindings.slice(0, 2)).filter(Boolean) : [], [rv]);
  const steps: Step[] = rv ? [
    { id: 'data', label: `Computed ${rv.scorecard.length + rv.sections.reduce((a, s) => a + s.kpis.length, 0)} metrics across ${rv.sections.length} sections`, state: 'done' },
    { id: 'glance', label: 'Planning the narrative — reading every section before writing', state: has('glance') ? 'done' : busy.has('glance') ? 'writing' : 'queued' },
    ...rv.sections.map((s) => ({ id: s.id, label: `Analysing ${chTitle(s)}`, state: (has(s.id) ? 'done' : busy.has(s.id) ? 'writing' : 'queued') as Step['state'] })),
  ] : [];

  return (
    <REdit.Provider value={editApi}>
    <PinCtx.Provider value={setPinBlock}><NotesCtx.Provider value={notesApi}><PinsCtx.Provider value={{ pins: extras.pins, remove: (id) => saveExtras((ex) => ({ ...ex, pins: ex.pins.filter((p) => p.id !== id) })) }}>
    <div ref={rootRef} className={clsx('epr epr-standalone flex h-full flex-col', brief && 'brief', editApi.on && 'editing', present && 'presenting', tool !== 'none' && `tool-${tool}`)} style={{ ['--epr-scale' as string]: scale }}>
      <div className="epr-bar no-print">
        <div className="epr-bar-in">
          <button className="epr-ibtn" onClick={() => (publicView ? location.assign('/') : navigate('/review'))} title={publicView ? 'Sign in to the app' : 'Back to the app'}><ArrowLeft size={16} /></button>
          <div className="epr-bar-t"><b>Performance Review</b>{rv && P && <span>{P.label} · {rv.scope}</span>}</div>
          {rv && <div className="epr-tools">
            <div className="epr-seg sm" title="Baseline used on every comparison"><button className={clsx(base === 'prev' && 'on')} onClick={() => setBase('prev')}>Prev</button><button className={clsx(base === 'ytd' && 'on')} onClick={() => setBase('ytd')}>YTD</button><button className={clsx(base === 'ly' && 'on')} onClick={() => setBase('ly')}>LY</button></div>
            <div className="relative">
              <button className={clsx('epr-ibtn', viewOpen && 'on')} onClick={() => setViewOpen((o) => !o)} title="View — full or brief, text size"><SlidersHorizontal size={15} /></button>
              {viewOpen && <div className="epr-pop" onMouseLeave={() => setViewOpen(false)}>
                <div className="epr-pop-l">Content</div>
                <div className="epr-seg sm"><button className={clsx(!brief && 'on')} onClick={() => setBrief(false)}>Full report</button><button className={clsx(brief && 'on')} onClick={() => setBrief(true)}>Brief</button></div>
                <div className="epr-pop-l">Text size · {Math.round(scale * 100)}%</div>
                <div className="epr-seg sm"><button onClick={() => setScale((x) => Math.max(0.9, +(x - 0.05).toFixed(2)))}>A−</button><button onClick={() => setScale(1)}>Reset</button><button onClick={() => setScale((x) => Math.min(1.25, +(x + 0.05).toFixed(2)))}>A+</button></div>
              </div>}
            </div>
            <i className="epr-vsep" />
            {isAdmin && !publicView && <button className={clsx('epr-ibtn', editOn && 'on')} onClick={() => setEditOn((o) => !o)} title={editOn ? 'Done editing' : 'Edit the report: change, add, move or remove anything. Saves automatically.'}><Pencil size={15} /></button>}
            {editing && <button className="epr-ibtn" disabled={!undo.length} onClick={undoLast} title="Undo the last change"><Undo2 size={15} /></button>}
            {(editOn || saveState === 'saving' || saveState === 'offline' || saveState === 'error') && !publicView && <SaveChip state={saveState} canSave />}
            <div className="relative">
              <button className={clsx('epr-ibtn', expOpen && 'on')} onClick={() => setExpOpen((o) => !o)} title="Export or copy the report"><Download size={15} /></button>
              {expOpen && <div className="epr-pop epr-exp" onMouseLeave={() => setExpOpen(false)}>
                <div className="epr-pop-l">Download</div>
                {([
                  ['PDF', 'Text-searchable A4 document', () => downloadPdf(rv.id, setExpMsg), Printer],
                  ['Word', '.doc — editable document', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.doc`, EX.toWord(r, t), 'application/msword'), FileText],
                  ['Excel', '.xls — every table shown', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.xls`, EX.toExcel(r, t), 'application/vnd.ms-excel'), FileText],
                  ['CSV', 'Every table shown, one file', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.csv`, EX.toCsv(r), 'text/csv;charset=utf-8'), FileText],
                  ['HTML', 'Self-contained web page', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.html`, EX.toHtml(r, t), 'text/html'), FileText],
                  ['Markdown', '.md — for Notion, GitHub', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.md`, EX.toMarkdown(r, t), 'text/markdown'), FileText],
                  ['JSON', 'Raw data and commentary', (_r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.json`, JSON.stringify(saved, null, 2), 'application/json'), FileText],
                ] as const).map(([label, sub, fn, I]) => <button key={label} className="epr-exp-i" onClick={() => runExport(label, fn)}><I size={14} /><span><b>{label}</b><em>{sub}</em></span></button>)}
                <div className="epr-pop-l">Readout script (for recording clips)</div>
                {([
                  ['Script', '.md — every paragraph with its clip id', 'md'],
                  ['Spreadsheet', '.csv — id, chapter, file name, text', 'csv'],
                  ['JSON', 'Blocks with ids and text hashes', 'json'],
                ] as const).map(([label, sub, f]) => <button key={f} className="epr-exp-i" onClick={() => runExport(`Readout ${label}`, (r, t) => {
                  const rs = collectReadouts(r).map(({ el: _el, ...x }) => x); const name = `${EX.slug(t)}-readout`;
                  if (f === 'md') EX.download(`${name}.md`, readoutMarkdown(rs, t), 'text/markdown');
                  else if (f === 'csv') EX.download(`${name}.csv`, '\ufeff' + readoutCsv(rs), 'text/csv;charset=utf-8');
                  else EX.download(`${name}.json`, readoutJson(rs, { review: rv.id, scope: rv.scope, period: rv.period.label }), 'application/json');
                })}><Headphones size={14} /><span><b>{label}</b><em>{sub}</em></span></button>)}
                <div className="epr-pop-l">Copy</div>
                <button className="epr-exp-i" onClick={() => runExport('Copied — paste into Docs, Word or email', (r, t) => EX.copyRich(r, t), true)}><Copy size={14} /><span><b>Formatted</b><em>Rich text with tables</em></span></button>
                <button className="epr-exp-i" onClick={() => runExport('Copied as Markdown', (r, t) => EX.copyText(EX.toMarkdown(r, t)), true)}><Copy size={14} /><span><b>Markdown</b><em>For Notion, Slack, GitHub</em></span></button>
                <button className="epr-exp-i" onClick={() => runExport('Copied as plain text', (r, t) => EX.copyText(EX.toPlainText(r, t)), true)}><Copy size={14} /><span><b>Plain text</b><em>No formatting</em></span></button>
                <button className="epr-exp-i" onClick={() => { void copyLink(); setExpMsg('Link copied'); }}><Link2 size={14} /><span><b>Link</b><em>Public read-only link</em></span></button>
                {expMsg && <div className="epr-exp-msg"><Check size={13} />{expMsg}</div>}
              </div>}
            </div>
            <button className="epr-ibtn" onClick={copyLink} title="Copy the public link">{copied ? <Check size={15} /> : <Link2 size={15} />}</button>
            {!publicView && <button className="epr-ibtn" onClick={refresh} title="Recompute from the latest data"><RefreshCw size={15} /></button>}
            <i className="epr-vsep" />
            {presenter && <button data-live-skip className={clsx('epr-live', live && 'on')} onClick={() => toggleLive()} title={live ? 'Stop presenting live — viewers stop following your screen' : 'Present live — everyone viewing this report follows your screen, clicks and annotations'}><i />{live ? 'Live' : 'Go live'}</button>}
            <button className={clsx('epr-ibtn', pbar && 'on')} onClick={() => setPbar((x) => !x)} title="Presenter tools — laser, spotlight, pen, notes, timer"><PenLine size={15} /></button>
            <button className={clsx('epr-ibtn', spkOpen && 'on')} onClick={() => { setSpkOpen((x) => !x); setAskOpen(false); }} title="Speaker notes & teleprompter"><ScrollText size={15} /></button>
            {!publicView && <button className={clsx('epr-ask', askOpen && 'on')} onClick={() => { setAskOpen((x) => !x); setSpkOpen(false); }} title="Ask the assistant about this report ( / )"><MessageSquare size={14} /><span>Ask a question</span></button>}
          </div>}
        </div>
        <div className="epr-progress" style={{ transform: `scaleX(${progress})` }} />
        {err && <div className="epr-err"><AlertTriangle size={14} />{err}<button onClick={() => setErr(null)}><X size={13} /></button></div>}
      </div>

      <div className="flex min-h-0 flex-1">
      {rv && !brief && <nav className="pr-rail no-print" aria-label="Chapters">{nav.map((n) => {
        const part = n.id === 'cover' ? 'glance' : n.id; const ready = n.id === 'closing' ? !building : visible.has(part);
        const v = rv.sections.find((x) => x.id === n.id); const vd = v?.verdict ?? ai?.sections[n.id]?.verdict;
        return <button key={n.id} disabled={!ready} onClick={() => jump(n.id)} className={clsx(active === n.id && 'on')} aria-current={active === n.id ? 'true' : undefined} title={vd ? `${n.title}: ${vd.label}` : n.title}>
          <span>{n.rail ?? RAIL_SHORT[n.id] ?? n.title}</span>{busy.has(part) ? <Loader2 size={11} className="animate-spin" /> : vd ? <i className={VERDICT_CLS[vd.tone]} /> : null}</button>;
      })}</nav>}
      <div ref={scroller} className="epr-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div ref={mainRef} className="epr-wrap relative" onClick={placeNote}>
          {loading && <div className="epr-loading"><Loader2 className="animate-spin" />Opening review…</div>}
          {rv && P && (
            <RMedia.Provider value={{ rid: rv.id, items: media, presenter, send: (st) => { if (rv && presenter) post({ t: 'media', ...st }); }, remote: mediaRemote }}><RNarr.Provider value={{ rid: rv.id, tracks: narr, presenter, send: (st) => { if (rv && presenter) post({ t: 'narr', ...st }); }, remote: narrRemote }}><RVideo.Provider value={{ rid: rv.id, available: vids.available, videos: vids.videos, retry: retryVideo, upload: uploadVideo, presenter, send: sendLive, remote }}><RBase.Provider value={{ base, P }}><RDrill.Provider value={drillApi}>
              {!brief && !building && !!roClips.length && <ReadoutIcons rid={rv.id} clips={roClips} root={mainRef} />}
              <div className="epr-main">
                {saved?.stale && !publicView && <div className="epr-stale no-print"><AlertTriangle size={15} /><span>The studio data has been refreshed since this review was prepared, so its figures may differ from the live tabs.</span><button className="tool !h-8" onClick={refresh}><RefreshCw size={13} />Recompute on current data</button></div>}
                {brief && !building ? <ExecBrief rv={rv} ai={ai} P={P} /> : <>
                {visible.has('glance') && <Cover rv={rv} gl={gl} P={P} jump={jump} doc={doc} editDoc={editDoc} />}
                {visible.has('glance') && !gone.has('glance') && <Glance rv={rv} ai={ai} gl={gl} P={P} base={base} live={fresh.has('glance')} busy={busy.has('glance')} canAi={!!me?.aiConfigured && !publicView} onRewrite={() => writePart(rv.id, 'glance', true)} jump={jump} title={doc.labels?.glance ?? GLANCE_TITLE} editDoc={editDoc} tools={secTools('glance')} />}
                {rv.sections.map((s) => visible.has(s.id) && <ReviewSectionView key={s.id} req={publicView ? undefined : rv.request} s={s} raw={saved!.review.sections.find((x) => x.id === s.id) ?? s} ai={ai?.sections[s.id]} live={fresh.has(s.id)} busy={busy.has(s.id)} base={base} P={P} canAi={!!me?.aiConfigured && !publicView && !s.custom} onRewrite={() => writePart(rv.id, s.id, true)} tools={secTools(s.id)} />)}
                {editing && !building && <div className="pr-addrow"><button type="button" className="pr-addb no-print" onClick={addSection}><Plus size={14} />Add section</button><AddMenu label="Restore a removed section" options={removed.map((r) => ({ group: 'Removed', label: ai?.sections[r.id]?.title ?? CHAPTER_TITLES[r.id] ?? r.title, run: () => editDoc((x) => unhide(x, r.id)) }))} /></div>}
                {building && <BuildConsole steps={steps} hints={hints} started={startedAt} />}
                {!building && !gone.has('closing') && <Closing rv={rv} ai={ai} P={P} jump={jump} defs={saved?.definitions ?? []} doc={doc} editDoc={editDoc} tools={secTools('closing')} />}
                </>}
                {!building && <div className="epr-end"><Ed value={doc.labels?.end ?? `${rv.scope}, ${P.label}. Prepared by ${AUTHOR} on ${new Date(rv.generatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}. Confidential.`} save={(v) => editDoc((x) => label(x, 'end', v))} /></div>}
              </div>
            </RDrill.Provider></RBase.Provider></RVideo.Provider></RNarr.Provider></RMedia.Provider>
          )}
        </div>
      </div>
      {spkOpen && rv && P && <SpeakerPanel chapters={speakerChapters} active={active === 'cover' ? 'glance' : active} onJump={jump} notes={spkNotes} canSave={!publicView}
        onNote={(id, t) => { const nx = { ...spkNotes, [id]: t }; setSpkNotes(nx); if (!publicView) saveExtras((ex) => ({ ...ex, speaker: nx })); else try { localStorage.setItem(`epr-spk-${rv.id}`, JSON.stringify(nx)); } catch { /* */ } }} onClose={() => setSpkOpen(false)} />}
      {askOpen && rv && !publicView && (
        <aside className="epr-askp no-print">
          <div className="epr-askp-h"><Sparkles size={14} /><b>Ask about this report</b><button onClick={() => setAskOpen(false)} title="Close"><X size={15} /></button></div>
          <div className="min-h-0 flex-1"><Analyst embedded onConversationsChange={() => {}} reviewId={rv.id}
            intro="Ask anything about this review or any other data. Ask it to build a table, chart, comparison or summary — then add it to any chapter."
            prompts={['What are the three biggest risks in this review, and what should we do first?', 'Build a table of every trainer with class average, fill rate, new clients and conversion, ranked.', 'Compare this period with the same month last year across all headline metrics, as a table.', 'Chart weekly visits for the last 6 months by format.']} /></div>
        </aside>
      )}
      </div>
      <InkLayer scroller={scroller} tool={tool} color={ink} size={inkSize} strokes={extras.ink ?? []} onChange={(ink2) => saveExtras((ex) => ({ ...ex, ink: ink2 }))} />
      {notesOpen && rv && <NotesPanel chapters={nav.filter((n) => n.id !== 'cover')} onClose={() => setNotesOpen(false)} />}
      <PointerFx tool={tool} />
      {!presenter && rPtr && <PointerFx tool={rPtr.tool} at={sectionToViewport(rPtr)} />}
      {!presenter && following && <div className="epr-live-chip no-print"><i />Live — following the presenter</div>}
      <PresenterBar tool={tool} setTool={setTool} color={ink} setColor={setInk} size={inkSize} setSize={setInkSize} noteKind={noteKind} setNoteKind={setNoteKind}
        onClear={() => saveExtras((ex) => ({ ...ex, ink: [] }))} onUndo={() => saveExtras((ex) => ({ ...ex, ink: (ex.ink ?? []).slice(0, -1) }))}
        present={present} togglePresent={togglePresent} open={pbar} setOpen={setPbar} notesOpen={notesOpen} toggleNotes={() => setNotesOpen((x) => !x)} noteCount={extras.notes.length} save={saveState} canSave={!publicView} />
      {pinBlock && rv && (
        <div className="epr-modal no-print" onClick={() => setPinBlock(null)}>
          <div className="epr-modal-c" onClick={(e) => e.stopPropagation()}>
            <div className="epr-modal-h"><Pin size={15} /><b>Add to which chapter?</b><button onClick={() => setPinBlock(null)}><X size={15} /></button></div>
            <p className="epr-small">“{pinBlock.title ?? pinBlock.result?.title ?? 'Assistant result'}” will appear in the chapter under “Added from the assistant” and is saved with this review.</p>
            <div className="epr-modal-list">
              <button onClick={() => addPin('glance')}><span>01</span>At a glance</button>
              {rv.sections.map((x, i) => <button key={x.id} onClick={() => addPin(x.id)}><span>{String(i + 2).padStart(2, '0')}</span>{ai?.sections[x.id]?.title ?? x.title}</button>)}
              <button onClick={() => addPin('closing')}><span>{String(rv.sections.length + 2).padStart(2, '0')}</span>Summary & action plan</button>
            </div>
          </div>
        </div>
      )}
    </div>
    </PinsCtx.Provider></NotesCtx.Provider></PinCtx.Provider>
    </REdit.Provider>
  );
}

/** Opening: the conclusion, and where each area of the business stands. */
function Cover({ rv, gl, P, jump, doc, editDoc }: { rv: Review; gl?: GlanceAI; P: ReportPeriod; jump: (id: string) => void; doc: DocEdits; editDoc: (fn: (d: DocEdits) => DocEdits) => void }) {
  const e = useEdit(); const tag = gl?.tagline && !/^executive performance review$/i.test(gl.tagline.trim()) ? gl.tagline : undefined;
  const areas = rv.sections.filter((s) => !s.custom); const n = BRAND.photos.length;
  return (
    <section id="epr-cover" data-spy className="pr-cover">
      <img className="pr-cover-img" src={BRAND.photos[rv.cover.photo % n]} alt="" />
      <div className="pr-cover-top"><img src={BRAND.logoOnDark} alt="Physique 57" /><span><Ed value={rv.scope} placeholder="Studios" save={(v) => editDoc((x) => label(x, 'scope', v))} /><br /><Ed value={doc.labels?.period ?? P.label} placeholder="Period" save={(v) => editDoc((x) => label(x, 'period', v))} /></span></div>
      <div className="pr-cover-mid">
        {gl && <Ed as="h1" part="glance" path={['headline']} value={gl.headline} placeholder="Headline" />}
        {(tag || (e && gl)) && <Ed as="p" part="glance" path={['tagline']} value={gl?.tagline} placeholder="Line under the headline" />}
      </div>
      {e && <div className="pr-photos no-print" role="group" aria-label="Cover photo">{BRAND.photos.map((src, i) => <button key={src} type="button" aria-pressed={i === rv.cover.photo % n} aria-label={`Cover photo ${i + 1}`} onClick={() => editDoc((x) => ({ ...x, photo: i }))}><img src={src} alt="" /></button>)}</div>}
      <div className="pr-stand" style={{ ['--n' as string]: areas.length }}>{areas.map((s) => { const v = s.verdict; return (
        <button key={s.id} className={v ? VERDICT_CLS[v.tone] : 'flat'} onClick={() => jump(s.id)} title={v?.why}><b>{railName(s)}</b><span>{v?.label ?? 'Not rated'}</span></button>); })}</div>
    </section>
  );
}

/** Heading of one block, renamed or removed in place. */
function BlockHead({ part, k, title, layout, note }: { part: string; k: string; title: string; layout?: Layout; note?: string }) {
  const e = useEdit();
  return <div className="pr-head"><Ed as="h3" value={layout?.labels?.[`h:${k}`] ?? title} save={(v) => e?.layout(part, (l) => label(l, `h:${k}`, v))} />{note && <em>{note}</em>}<Tools what={title.toLowerCase()} onRemove={() => e?.layout(part, (l) => hide(l, k))} /></div>;
}
/** The one or two visuals that carry the argument. The reading's first sentence is the heading, so the conclusion comes before the chart. */
function VisualGrid({ part, panels, ids, notes }: { part: string; panels: PanelDef[]; ids: string[]; notes: Record<string, string> }) {
  const e = useEdit();
  const shown = ids.map((id) => panels.find((p) => p.id === id)).filter((p): p is PanelDef => !!p); if (!shown.length) return null;
  return <div className="pr-visuals">{packRows(shown, (p) => !!p.wide).map(({ item: p, full }) => {
    const [first, ...rest] = sentences((notes[p.id] ?? '').replace(/\s*\|\s*/g, ' ').replace(/^Shows:\s*/i, '').replace(/Why it matters:\s*/i, '').replace(/Action:\s*/i, '')); const i = ids.indexOf(p.id);
    return (
      <div key={p.id} className={clsx('pr-vis pr-el', full && 'full', !first && 'bare')}>
        {e ? <><Ed as="p" className="pr-vl" part={part} path={['notes', p.id]} value={notes[p.id]} placeholder="What the reader should conclude from this" />
          {p.renames && <p className="epr-small">Title: <Ed value={p.title} placeholder="Title" save={(v) => e.layout(part, (l) => label(l, `panel:${p.id}`, v))} /></p>}</> : first && <p className="pr-vl">{first}</p>}
        {p.plain ?? p.node}
        {!e && rest.length > 0 && <Note text={rest.join(' ')} />}
        <Tools what={p.title} first={!i} last={i === ids.length - 1} onMove={(d) => e?.layout(part, (l) => ({ ...l, panels: move(ids, i, d) }))} onRemove={() => e?.layout(part, (l) => take(l, 'panels', ids, p.id))}>
          {p.data && <button type="button" title="Replace with a table you can edit cell by cell" onClick={() => e?.layout(part, (l) => addBlock(take(l, 'panels', ids, p.id), toTable(p.title, p.data!)))}>Edit cells</button>}</Tools>
      </div>);
  })}</div>;
}
const toTable = (title: string, r: Result): CustomBlock => ({ id: newId('b'), kind: 'table', title, cols: r.columns.map((c) => c.label), rows: [...r.rows.slice(0, 30), ...(r.totals && r.rows.length <= 30 ? [{ ...r.totals, [r.columns[0].key]: 'All' }] : [])].map((row) => r.columns.map((c) => { const v = (row as Row)[c.key]; return typeof v === 'number' ? fmt(v, c.format as Format) : String(v ?? ''); })) });
/** Everything computed for a section that is not on the page, closed until asked for. Never printed or exported. */
function Supporting({ part, panels }: { part: string; panels: PanelDef[] }) {
  const [open, setOpen] = useState(false); if (!panels.length || IS_PDF) return null;
  return (
    <div className={clsx('pr-fold no-print', open && 'open')}>
      <button className="pr-fold-h" aria-expanded={open} onClick={() => setOpen((x) => !x)}><b>Supporting data</b><em>{panels.length} more tables and charts</em><ChevronDown size={16} /></button>
      {open && <div className="pr-fold-b"><Evidence part={part} panels={panels} /></div>}
    </div>
  );
}
/** One menu per section: bring back what was removed, place any computed table or chart, or write something new. */
function PartMenu({ part, layout, blocks, panels, ids, raw }: { part: string; layout?: Layout; blocks: [string, string][]; panels: PanelDef[]; ids: string[]; raw: { id: string; title: string }[] }) {
  const e = useEdit(); if (!e) return null;
  const gone = new Set(layout?.hidden ?? []); const go = (fn: (l: Layout) => Layout) => () => e.layout(part, fn);
  const names = new Map([...raw, ...panels].map((p) => [p.id, p.title]));
  return <AddMenu label="Add to this section" options={[
    { group: 'New', label: 'Text', run: go((l) => addBlock(l, blank.text())) }, { group: 'New', label: 'Table', run: go((l) => addBlock(l, blank.table())) },
    ...blocks.filter(([k]) => gone.has(k)).map(([k, t]) => ({ group: 'Removed', label: t, run: go((l) => unhide(l, k)) })),
    ...[...names].filter(([id]) => !ids.includes(id)).map(([id, t]) => ({ group: 'Computed tables and charts', label: t, run: go((l) => put(l, 'panels', ids, id)) })),
  ]} />;
}

function Glance({ rv, ai, gl, P, base, live, busy, canAi, onRewrite, jump, title, editDoc, tools }: { rv: Review; ai?: AI; gl?: GlanceAI; P: ReportPeriod; base: Base; live: boolean; busy: boolean; canAi: boolean; onRewrite: () => void; jump: (id: string) => void; title: string; editDoc: (fn: (d: DocEdits) => DocEdits) => void; tools: ReactNode }) {
  const B = useChg(); const e = useEdit(); const L = gl?.layout; const off = new Set(L?.hidden ?? []);
  const areas = rv.sections.filter((s) => !s.custom && !off.has(`area:${s.id}`)); const names = areas.flatMap((s) => [chTitle(s), s.title]);
  // lines that only restate an area's verdict are left to the area table below
  const mine = (gl?.takeaways ?? []).filter((t) => !names.some((n) => t.startsWith(n)));
  const points = gl?.edited ? gl.takeaways ?? [] : unsaid(mine.length >= 2 ? mine : [...mine, ...(gl?.insights ?? [])], [gl?.headline]).slice(0, 5);
  const cards = [...rv.glance.cards, ...rv.scorecard.filter((k) => !rv.glance.cards.some((c) => c.id === k.id))];
  const panels: PanelDef[] = [
    ...rv.glance.charts.map((c) => ({ id: c.id, title: c.title, lazy: true, renames: true, data: c.result, node: <ChartCard c={c} /> })),
    ...(rv.studios && rv.studios.result.rows.length > 1 ? [{ id: 'studios', title: 'Studio comparison', wide: true, data: rv.studios.result, node: <TableCard t={{ ...rv.studios, title: rv.studios.title || 'Studio comparison' }} rows={6} /> }] : []),
    ...(rv.scorecard?.length ? [{ id: 'score', title: 'All metrics', wide: true, node: <Scorecard kpis={rv.scorecard} P={P} title="Executive scorecard" /> }] : []),
    ...(rv.glance.lists.length ? [{ id: 'tb', title: 'Top and bottom', wide: true, node: <TopBottom lists={rv.glance.lists} /> }] : []),
    ...rv.glance.tables.filter((t) => !rv.studios || t.title !== rv.studios.title).map((t) => ({ id: t.id, title: t.title, wide: true, renames: true, data: t.result, node: <TableCard t={t} rows={6} />, plain: <PlainTable t={t} /> })),
  ].filter((p) => !off.has(`panel:${p.id}`));
  const ids = shownIds(panels.map((p) => p.id), gl?.show ?? rv.glance.charts.slice(0, 1).map((c) => c.id), L, 'panels');
  return (
    <section id="epr-glance" data-spy className="epr-sec">
      <SectionHead title={title} part="glance" onTitle={(v) => editDoc((x) => label(x, 'glance', v))} right={<><VerifyTag v={gl?.verification} /><PartActions ai={gl} busy={busy} canAi={canAi} onRewrite={onRewrite} />{tools}</>} />
      <div className="pr-two">
        <div>
          {!off.has('summary') && (gl?.summary || !gl || e) && <div><BlockHead part="glance" k="summary" title="What the data says" layout={L} /><div className="pr-says"><Prose text={gl?.summary} part="glance" live={live} /></div></div>}
          {!off.has('takeaways') && <div><BlockHead part="glance" k="takeaways" title="What leadership needs to know" layout={L} />{!gl ? <Shimmer lines={5} /> : e ? <EditList items={gl.takeaways?.length ? gl.takeaways : points} part="glance" field="takeaways" what="takeaway" /> : <Points items={points} n={points.length} />}</div>}
        </div>
        {!off.has('watch') && (!!gl?.watch?.length || e) && <div className="pr-watch"><BlockHead part="glance" k="watch" title="Watch next" layout={L} />{e ? <EditList items={gl?.watch ?? []} part="glance" field="watch" what="signal" /> : <Points items={gl!.watch} n={3} />}</div>}
      </div>
      <div className="pr-block"><KpiGrid kpis={cards} dflt={MAX_CARDS} base={base} P={P} part="glance" layout={L} />
        <p className="pr-key"><span className="pr-barre" aria-hidden="true"><span className="trk"><s style={{ left: '34%' }} /><i style={{ left: '68%' }} /></span></span>Each line runs from the lowest to the highest month since {P.seriesLabels[0] ?? 'the first month shown'}. The dot is {P.start.slice(0, 7) === P.end.slice(0, 7) ? P.label : 'the latest month'}, the tick is {B.label}.</p></div>
      {!off.has('areas') && areas.length > 0 && <div className="pr-block"><BlockHead part="glance" k="areas" title="Where each area stands" layout={L} note={`Compared with ${B.label}`} />
        <div className="pr-areas-w"><table className="pr-areas"><thead><tr><th>Area</th><th>Verdict</th><th>Lead metric</th><th>What happened</th></tr></thead><tbody>{areas.map((s) => {
          const said = gl?.highlights.find((x) => x.section === s.id)?.text ?? ai?.sections[s.id]?.headline ?? s.ruleFindings[0] ?? ''; const k = s.kpis[0];
          // prefer a point the summary above has not already made
          const h = e || gl?.edited ? said : unsaid([said, ...(ai?.sections[s.id]?.takeaways ?? []), ...s.ruleFindings], points)[0] ?? said;
          return (
            <tr key={s.id} {...clickable(e ? undefined : () => jump(s.id))}>
              <th scope="row">{chTitle(s)}</th><td><VerdictChip v={s.verdict} /></td>
              <td className="k">{k && <><b>{fmtK(k.value, k.format)}</b> <Delta k={k} base={base} /><span>{k.label}</span></>}</td>
              <td className="pr-el">{e ? <><Ed as="p" value={h} save={(v) => e.set('glance', ['highlights'], [...(gl?.highlights ?? []).filter((x) => x.section !== s.id), { section: s.id, text: v }])} /><Tools what={`${chTitle(s)} row`} onRemove={() => e.layout('glance', (l) => hide(l, `area:${s.id}`))} /></> : <p>{sentences(h ?? '')[0]}</p>}</td>
            </tr>);
        })}</tbody></table></div></div>}
      <VisualGrid part="glance" panels={panels} ids={ids} notes={{ ...rv.glance.notes, ...(gl?.notes ?? {}) }} />
      <CustomBlocks part="glance" layout={L} />
      <PartMenu part="glance" layout={L} ids={ids} panels={panels} raw={[{ id: 'studios', title: 'Studio comparison' }, { id: 'tb', title: 'Top and bottom' }].filter((x) => off.has(`panel:${x.id}`))}
        blocks={[['summary', 'What the data says'], ['takeaways', 'What leadership needs to know'], ['watch', 'Watch next'], ['areas', 'Where each area stands'], ...rv.sections.map((s): [string, string] => [`area:${s.id}`, `${chTitle(s)} row`])]} />
      <ChapterNotes sec="glance" />
      <Supporting part="glance" panels={panels.filter((p) => !ids.includes(p.id))} />
      <Pins part="glance" />
    </section>
  );
}

/** Insights and findings that older reviews hold besides their takeaways. */
function Commentary({ ai, shown }: { ai: { summary: string; insights: string[]; findings?: string[] }; shown: string[] }) {
  const items = unsaid([...ai.insights, ...(ai.findings ?? [])], [...shown, ai.summary]);
  return <div className="epr-card pr-comm"><div className="epr-card-h"><span className="epr-card-t">Further findings</span></div><ul className="pr-points">{items.map((x, i) => <li key={i}><Point text={x} /></li>)}</ul></div>;
}

/** Chapter opener: title, verdict and the one-line conclusion. */
function SectionHead({ title, right, part, lead, verdict, headline, onTitle }: { title: string; right?: ReactNode; part?: string; lead?: string; verdict?: Verdict; headline?: ReactNode; onTitle?: (v: string) => void }) {
  const e = useEdit();
  return (
    <header className="pr-sh">
      <div className="pr-sh-top">
        {onTitle ? <Ed as="h2" value={title} placeholder="Title" save={onTitle} /> : part ? <Ed as="h2" part={part} path={['title']} value={title} placeholder="Title" /> : <h2>{title}</h2>}
        {e && part && part !== 'glance' ? <select className="no-print" aria-label="Verdict" value={verdict?.tone ?? 'none'} onChange={(ev) => e.layout(part, (l) => label(l, 'verdict', ev.target.value))}>{Object.entries(VERDICTS).map(([t, n]) => <option key={t} value={t}>{n}</option>)}<option value="none">No verdict</option></select> : <VerdictChip v={verdict} />}
        <NarrIcon sec={part ?? 'closing'} />
        <span className="r">{part === 'glance' && <><VideoExplainer part="glance" title={title} /><MediaButton /><NarrationPlayer /></>}{right}</span>
      </div>
      {headline}
      {part && (lead || (e && part !== 'glance')) && <Ed as="p" className="epr-hero-lead" part={part} path={['lead']} value={lead} placeholder="Introduction (optional)" />}
    </header>
  );
}
function PartActions({ ai, busy, canAi, onRewrite }: { ai?: { source: string; model?: string; edited?: boolean }; busy: boolean; canAi: boolean; onRewrite: () => void }) {
  return (
    <div className="epr-sh-act no-print">
      {ai?.edited && <span className="epr-aitag">Edited</span>}
      <AiTag ai={ai} loading={busy} />
      {canAi && ai && !busy && <button className="epr-rewrite" onClick={() => { if (confirm('Rewrite the commentary for this part? The current text, including edits to it, will be replaced. Elements you added, moved or removed stay as they are.')) onRewrite(); }} title="Rewrite this part's commentary"><RefreshCw size={12} />Rewrite</button>}
    </div>
  );
}

/** Visuals shown when the writer named none (older reviews, or commentary without the AI). */
const FIRST_PICK: Record<string, RegExp[]> = { members: [/^Client groups/, /time to second visit/], classes: [/^Weekday and hour/], trainers: [/^Top instructors/], formats: [/^Format by format/], funnel: [/^Funnels/] };
const SEC_BLOCKS: [string, string][] = [['summary', 'What the data says'], ['takeaways', 'Key takeaways'], ['actions', 'What to do'], ['investigate', 'Worth investigating']];

function ReviewSectionView({ req, s, raw, ai, live, busy, base, P, canAi, onRewrite, tools }: { req?: Review['request']; s: Section; raw: Section; ai?: SectionAI; live: boolean; busy: boolean; base: Base; P: ReportPeriod; canAi: boolean; onRewrite: () => void; tools: ReactNode }) {
  const d = useRD(); const e = useEdit(); const B = useChg(); const L = ai?.layout; const off = new Set(L?.hidden ?? []);
  const v = s.verdict;
  // the chip already says "Mixed"; the sentence does not need to repeat it
  const headline = ai && v && ai.headline.startsWith(`${v.label}: `) ? ai.headline.slice(v.label.length + 2) : ai?.headline;
  const [concl, ...rest] = sentences(headline ?? '');
  const allPoints = ai?.takeaways?.length ? ai.takeaways : ai?.edited ? [] : (s.takeaways ?? []).map((t) => t.text);
  // without the AI writer the summary is made of the same sentences, so they are not listed twice
  const points = ai?.edited ? allPoints : unsaid(allPoints, [headline, ai?.source === 'rules' ? ai.summary : undefined]).slice(0, 4);
  const recs = ai ? (ai.recommendations.length || ai.edited ? ai.recommendations : s.ruleActions ?? []) : [];
  const open = ai?.investigate?.length || ai?.edited ? ai?.investigate ?? [] : (s.investigate ?? []).map((x) => `${x.title}. ${x.finding} ${x.check}`);
  const extra = ai ? unsaid([...ai.insights, ...ai.findings], [headline, ...points, ai.summary]) : [];
  const panels: PanelDef[] = [
    ...(s.funnels?.length ? [{ id: 'fn', title: 'Funnels', wide: true, node: <div className="pr-charts">{s.funnels.map((f) => <Funnel key={f.title} f={f} />)}</div> }] : []),
    ...(s.heatmap && s.heatmap.rows.length > 0 ? [{ id: 'hm', title: 'Weekday and hour', wide: true, node: <Heat hm={s.heatmap} /> }] : []),
    ...(s.spotlight?.length ? [{ id: 'sp', title: 'Top instructors', wide: true, node: <div className="epr-card"><div className="epr-card-h"><span className="epr-card-t">Top instructors</span><span className="epr-card-tag">By class average</span></div><div className="epr-spot">{s.spotlight.map((t) => (
      <div key={t.name} className="epr-spot-c" {...clickable(d ? () => d.slice('class_average', [{ dimension: 'teacher', op: 'in', values: [t.name] }], [t.name], t.avg) : undefined)}><div className="epr-spot-who"><TrainerAvatar name={t.name} size={44} /><b>{t.name}</b></div>
        <div className="st"><span><i>{fmt(t.avg, 'decimal')}</i>class average</span><span><i>{fmt(t.fill, 'percent')}</i>fill</span><span><i>{t.classes}</i>classes</span><span><i>{fmt(t.checkins, 'number')}</i>check-ins</span></div></div>
    ))}</div></div> }] : []),
    ...(s.formats?.length ? [{ id: 'fm', title: 'Format by format', wide: true, node: <div className="epr-card"><div className="epr-card-h"><span className="epr-card-t">Format by format</span><span className="epr-card-tag">vs {B.label}</span></div><div className="epr-formats">{s.formats.map((f) => (
      <div key={f.format} className="epr-fmt"><h4>{f.format}</h4>
        <table><tbody>{f.kpis.map((k) => { const t = tone(k, B.chg(k)); return <tr key={k.id} {...clickable(d ? () => d.kpi(k, [{ dimension: 'format', op: 'in', values: [f.format] }], [f.format]) : undefined)}><td>{k.label}</td><td className="v">{fmtK(k.value, k.format)}</td><td className={clsx('c', t > 0 ? 'good' : t < 0 ? 'bad' : '')}>{fmtDelta(B.chg(k), k.format)}</td></tr>; })}</tbody></table></div>
    ))}</div></div> }] : []),
    ...(s.index ? [{ id: 'ix', title: 'Attendance health', wide: true, node: <div className="epr-card"><div className="epr-card-h"><span className="epr-card-t">Attendance health index</span></div><div className="epr-index"><Gauge v={s.index.value} />
      <div className="min-w-0 flex-1">{s.index.parts.map((p) => <div key={p.label} className="epr-index-r"><span>{p.label}<em>weight {Math.round(p.weight * 100)}%</em></span><div className="bar"><i style={{ width: `${(p.value ?? 0) * 100}%` }} /></div><b>{fmt(p.value, 'percent')}</b></div>)}<p className="epr-small">{s.index.note}</p></div></div></div> }] : []),
    ...(s.discounts ? [{ id: 'dc', title: 'Discount economics', wide: true, node: <Discounts d={s.discounts} /> }] : []),
    ...s.charts.map((c) => ({ id: c.id, title: c.title, lazy: true, renames: true, data: c.result, node: <ChartCard c={c} /> })),
    ...s.tables.map((t) => ({ id: t.id, title: t.title.replace(/ — full metric set| \(≥[^)]*\)/g, ''), wide: true, renames: true, data: t.result, node: <TableCard t={t} rows={6} />, plain: <PlainTable t={t} /> })),
    ...(s.kpis.length ? [{ id: 'all', title: 'All metrics', wide: true, node: <Scorecard kpis={s.kpis} P={P} /> }] : []),
  ];
  const pick = [...(FIRST_PICK[s.id] ?? []).map((re) => panels.find((p) => re.test(p.title))?.id), ...s.charts.slice(0, 2).map((c) => c.id), s.tables[0]?.id].filter((x): x is string => !!x).slice(0, 2);
  const ids = shownIds(panels.map((p) => p.id), ai?.show?.length ? ai.show : pick, L, 'panels');
  const more = [...panels.filter((p) => !ids.includes(p.id)), ...(extra.length && ai && !e ? [{ id: 'text', title: 'Further findings', node: <Commentary ai={ai} shown={[headline ?? '', ...points]} /> }] : [])];
  const says = !off.has('summary') && (!ai || ai.summary || e), takes = !off.has('takeaways') && (!ai || points.length > 0 || e), acts = !off.has('actions') && (!s.custom || recs.length > 0 || e);
  return (
    <section id={`epr-${s.id}`} data-spy className="epr-sec">
      <SectionHead title={chTitle(s)} part={s.id} verdict={v} lead={ai?.lead} right={<><VerifyTag v={ai?.verification} /><PartActions ai={ai} busy={busy} canAi={canAi} onRewrite={onRewrite} />{tools}</>}
        headline={ai ? (e ? <Ed as="p" className="pr-concl" part={s.id} path={['headline']} value={ai.headline} placeholder="The conclusion of this section" /> : concl ? <p className="pr-concl"><Words text={concl} live={live} />{rest.length > 0 && <span> {rest.join(' ')}</span>}</p> : undefined) : undefined} />
      <KpiGrid kpis={s.kpis} dflt={4} base={base} P={P} part={s.id} layout={L} />
      {(says || takes || acts) && <div className="pr-two even">
        {(says || takes) && <div>
          {says && <div><BlockHead part={s.id} k="summary" title="What the data says" layout={L} /><div className="pr-says"><Prose text={ai?.summary} part={s.id} live={live} /></div></div>}
          {takes && <div><BlockHead part={s.id} k="takeaways" title="Key takeaways" layout={L} />{!ai ? <Shimmer lines={4} /> : e ? <EditList items={allPoints} part={s.id} field="takeaways" what="takeaway" /> : <Points items={points} n={points.length} />}</div>}
        </div>}
        {acts && <div><div><BlockHead part={s.id} k="actions" title="What to do" layout={L} />{!ai ? <Shimmer lines={4} /> : recs.length || e ? <Recs recs={recs} part={s.id} /> : <p className="epr-small">{v?.pending ? 'These figures are still settling, so no action is flagged yet.' : 'No metric here is weak on two or more comparisons, so no corrective action is flagged.'}</p>}</div></div>}
      </div>}
      <VisualGrid part={s.id} panels={panels} ids={ids} notes={{ ...s.notes, ...(ai?.notes ?? {}) }} />
      {!off.has('investigate') && ai && (open.length > 0 || e) && <div className="pr-inv"><BlockHead part={s.id} k="investigate" title="Worth investigating" layout={L} />
        {e ? <EditList items={open} part={s.id} field="investigate" what="question" /> : <ul>{open.map((x, i) => { const q = sentences(x); return <li key={i}><b>{q[0]}</b>{q.slice(1).join(' ')}</li>; })}</ul>}</div>}
      <CustomBlocks part={s.id} layout={L} />
      <PartMenu part={s.id} layout={L} ids={ids} panels={panels} blocks={SEC_BLOCKS}
        raw={[...raw.charts, ...raw.tables, ...([['fn', 'Funnels'], ['hm', 'Weekday and hour'], ['sp', 'Top instructors'], ['fm', 'Format by format'], ['ix', 'Attendance health'], ['dc', 'Discount economics']].map(([id, title]) => ({ id, title })))].filter((x) => off.has(`panel:${x.id}`))} />
      <ChapterNotes sec={s.id} />
      <Supporting part={s.id} panels={more} />
      {s.id === 'classes' && req && !IS_PDF && <ClassTool req={req} />}
      <Pins part={s.id} />
    </section>
  );
}
function ClassTool({ req }: { req: Review['request'] }) {
  const [open, setOpen] = useState(false);
  return <div className={clsx('pr-fold no-print', open && 'open')}><button className="pr-fold-h" aria-expanded={open} onClick={() => setOpen((x) => !x)}><b>Class explorer</b><em>Rank every class by any grouping, measure and filter</em><ChevronDown size={16} /></button>
    {open && <div className="pr-fold-b epr-classx"><ClassExplorer start={req.start} end={req.end} locations={req.locations} /></div>}</div>;
}

/* ── Executive brief: the whole review as a two-page senior-management read ── */
/** Whole sentences up to ~max characters (always at least the first sentence); strips markdown emphasis. */
const trimTo = (t: string | undefined, max: number) => {
  const x = (t ?? '').replace(/\*\*|__|\*/g, '').replace(/\s+/g, ' ').trim(); if (x.length <= max) return x;
  const parts = x.split(/(?<=[.!?])\s+(?=[A-Z₹0-9])/); let out = parts[0];
  for (const p of parts.slice(1)) { if ((out + ' ' + p).length > max) break; out += ' ' + p; }
  return out;
};
const firstSentences = (t: string | undefined, n: number) => (t ?? '').replace(/\*\*|__|\*/g, '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z₹0-9])/).slice(0, n).join(' ');
const TONE_STATUS = { up: 'on', flat: 'on', mixed: 'watch', down: 'off' } as const;
function ExecBrief({ rv, ai, P }: { rv: Review; ai?: AI; P: ReportPeriod }) {
  const gl = ai?.glance;
  const all = (() => { const seen = new Set<string>(); return [...rv.cover.headlineKpis, ...rv.glance.cards, ...rv.scorecard, ...rv.sections.flatMap((s) => s.kpis)].filter((k) => k.value !== null && !seen.has(k.id) && seen.add(k.id)); })();
  const kpis = all.slice(0, MAX_CARDS);
  const delta = (k: Kpi, c: number | null) => <span className={clsx('xb-d', tone(k, c) > 0 ? 'good' : tone(k, c) < 0 ? 'bad' : 'flat')}>{c === null ? '—' : <>{c > 0 ? <ArrowUpRight size={11} /> : c < 0 ? <ArrowDownRight size={11} /> : null}{fmtDelta(c, k.format)}</>}</span>;
  // movers: biggest moves in the right / wrong direction vs the previous period (metrics with a known direction)
  const dir = all.filter((k) => k.chg !== null && k.higherIsBetter !== undefined && isFinite(k.chg));
  const gains = dir.filter((k) => tone(k, k.chg) > 0).sort((a, b) => Math.abs(b.chg!) - Math.abs(a.chg!)).slice(0, 4);
  const drops = dir.filter((k) => tone(k, k.chg) < 0).sort((a, b) => Math.abs(b.chg!) - Math.abs(a.chg!)).slice(0, 4);
  // sustained trends: three consecutive periods moving the wrong / right way
  const trend = (k: Kpi) => { const v = (k.series ?? []).filter((x): x is number => x !== null).slice(-3); if (v.length < 3) return 0; const up = v[2] > v[1] && v[1] > v[0], dn = v[2] < v[1] && v[1] < v[0]; return up ? (k.higherIsBetter ? 1 : -1) : dn ? (k.higherIsBetter ? -1 : 1) : 0; };
  const slipping = dir.filter((k) => !k.unsettled && trend(k) < 0).slice(0, 5);
  const rows = rv.sections.filter((s) => !s.custom).map((s) => {
    const ks = s.kpis.filter((k) => k.chg !== null && k.higherIsBetter !== undefined);
    const good = ks.filter((k) => tone(k, k.chg) > 0).length; const r = ks.length ? good / ks.length : 0.5;
    const v = rv.brief?.conclusions.find((c) => c.section === s.id);
    const a = ai?.sections[s.id];
    // the computed takeaways verdict leads; the older rule conclusion and the share of improving metrics are fallbacks
    const vd = s.verdict ?? a?.verdict;
    const status = vd ? (vd.pending ? 'watch' : TONE_STATUS[vd.tone]) : v?.status ?? (r >= 0.6 ? 'on' : r >= 0.4 ? 'watch' : 'off');
    const tk = (a?.takeaways?.length ? a.takeaways : (s.takeaways ?? []).filter((t) => t.kind !== 'caveat').map((t) => t.text));
    const evidence = (s.takeaways ?? []).filter((t) => t.kind === 'driver' || t.kind === 'trend' || t.kind === 'risk').map((t) => t.text);
    const caveat = (s.takeaways ?? []).find((t) => t.kind === 'caveat')?.text;
    return { s, a, status, vd, good, n: ks.length, verdict: vd ? `${vd.label} — ${vd.why}` : v?.text, headline: trimTo(a?.headline ?? gl?.highlights.find((x) => x.section === s.id)?.text ?? v?.text ?? s.ruleFindings[0], 200),
      summary: firstSentences(a?.summary, 2), points: (tk.length ? tk : a?.insights?.length ? a.insights : s.ruleFindings).slice(0, 3).map((x) => trimTo(x, 180)),
      evidence: (evidence.length ? evidence : s.ruleFindings).slice(0, 2).map((x) => trimTo(x, 190)), caveat: caveat && trimTo(caveat, 160),
      key: s.kpis.filter((k) => k.value !== null).slice(0, 4) };
  });
  const STATUS = { on: 'On track', watch: 'Watch', off: 'Needs action' } as const;
  // the bottom line: the AI's leadership takeaways when written, otherwise the computed area verdicts
  const bottom = (gl?.takeaways?.length ? gl.takeaways : rows.filter((r) => r.vd && r.vd.tone !== 'flat').map((r) => `${chTitle(r.s)}: ${r.vd!.label.toLowerCase()} — ${r.vd!.why}`)).slice(0, 4).map((x) => trimTo(x, 230));
  const ver = [gl?.verification, ...rv.sections.map((s) => ai?.sections[s.id]?.verification)].filter((v): v is Verification => !!v);
  const checked = ver.reduce((n, v) => n + v.checked, 0); const unmatched = [...new Set(ver.flatMap((v) => v.unmatched))];
  const insights = (gl?.insights?.length ? gl.insights : rows.map((r) => r.headline)).slice(0, 8).map((x) => trimTo(x, 240));
  const risks = (gl?.watch ?? []).slice(0, 6).map((x) => trimTo(x, 200));
  const order = { high: 0, medium: 1, low: 2 } as const;
  // decisions: the AI action plan where written; the data-backed rule decisions fill every area it has not covered
  const aiDec = rv.sections.flatMap((s) => (ai?.sections[s.id]?.recommendations ?? []).map((r) => ({ ...r, owner: normaliseOwner(r.owner), chapter: chTitle(s), section: s.id, because: r.detail as string | undefined })));
  const covered = new Set(aiDec.map((d) => d.section));
  const ruleDec = (rv.brief?.decisions ?? []).filter((d) => !covered.has(d.section as typeof rv.sections[number]['id'])).map((d) => {
    const sec = rv.sections.find((x) => x.id === d.section);
    return { title: d.decision, detail: d.because, because: d.because, owner: '', priority: d.priority as Rec['priority'], timeline: undefined as string | undefined, kpi: d.target, impact: undefined as string | undefined, chapter: sec ? chTitle(sec) : d.area, section: d.section };
  });
  const covered2 = new Set([...covered, ...ruleDec.map((d) => d.section)]);
  const tkDec = rv.sections.filter((s) => !covered2.has(s.id)).flatMap((s) => (s.ruleActions ?? []).map((r) => ({ ...r, owner: normaliseOwner(r.owner), timeline: undefined as string | undefined, kpi: undefined as string | undefined, impact: undefined as string | undefined, chapter: chTitle(s), section: s.id, because: r.detail as string | undefined })));
  const decisions = [...aiDec, ...ruleDec, ...tkDec].sort((a, b) => order[a.priority] - order[b.priority]).slice(0, 10);
  const counts = { on: rows.filter((r) => r.status === 'on').length, watch: rows.filter((r) => r.status === 'watch').length, off: rows.filter((r) => r.status === 'off').length };
  const verdictLine = counts.off ? `${counts.off} of ${rows.length} areas are off course and need a leadership decision now; ${counts.watch} more need watching.`
    : counts.watch ? `No area is off course, but ${counts.watch} of ${rows.length} show a weak spot to correct before it becomes a trend.` : `All ${rows.length} areas are on track — the priority is protecting and scaling what is working.`;
  const ranked = [...rows].sort((a, b) => ({ off: 0, watch: 1, on: 2 }[a.status as 'on'] - { off: 0, watch: 1, on: 2 }[b.status as 'on']));
  const matters = ranked.filter((r) => (r.vd ? r.vd.tone !== 'flat' : r.status !== 'on')).slice(0, 3);
  const pages = 4; let pg = 0;
  const Foot = ({ right }: { right?: string }) => <footer className="xb-foot"><span>Page {++pg} of {pages}</span><span>{right ?? `${rv.scope} · ${P.label}`}</span></footer>;
  const Mover = ({ k }: { k: Kpi }) => <li><span className="xb-ml">{k.label}</span><span className="xb-v">{fmtK(k.value, k.format)}</span>{delta(k, k.chg)}<span className="xb-from">{k.prev !== null ? `from ${fmtK(k.prev, k.format)}` : ''}</span></li>;
  return (
    <div className="xb">
      {/* ── page 1: the bottom line and the scorecard ── */}
      <section className="xb-page" id="epr-brief">
        <header className="xb-mast">
          <div><img className="xb-logo" src={BRAND.logoOnLight} alt="Physique 57" /><span className="xb-kick">Executive brief · Confidential</span><h1>{rv.scope}</h1><span className="xb-sub">{P.label} performance review · compared with {P.prevLabel}, {P.lyLabel} and {P.ytdLabel}</span></div>
          <div className="xb-meta"><span><i className="xb-dot on" />{counts.on} on track</span><span><i className="xb-dot watch" />{counts.watch} to watch</span><span><i className="xb-dot off" />{counts.off} need action</span></div>
        </header>
        <div className="xb-bl">
          <span className="xb-label">Bottom line</span>
          <p className="xb-head">{gl?.headline ?? verdictLine}</p>
          {bottom.length ? <ul className="xb-take">{bottom.map((t, i) => <li key={i}>{t}</li>)}</ul> : <p className="xb-sum">{verdictLine}</p>}
          {gl?.headline && bottom.length > 0 && <p className="xb-sum"><b>{verdictLine}</b></p>}
        </div>
        <span className="xb-label">What matters, and why</span>
        {!matters.length && <p className="xb-none">No area moved materially against the comparison periods.</p>}
        <ol className="xb-wm">{matters.map(({ s, status, vd, headline, evidence, caveat }, i) => (
          <li key={s.id}><span className="xb-wm-n">{i + 1}</span><div>
            <p className="xb-wm-h"><b>{chTitle(s)}</b> <span className={`xb-st ${status}`}>{vd?.label ?? STATUS[status as keyof typeof STATUS]}</span></p>
            <p className="xb-wm-c">{vd && headline.startsWith(`${vd.label}: `) ? headline.slice(vd.label.length + 2) : headline}</p>
            {evidence.filter((e) => !headline.includes(e)).slice(0, 1).map((e, j) => <p key={j} className="xb-wm-e"><em>Evidence</em>{e}</p>)}
            {caveat && <p className="xb-wm-e cv"><em>Caveat</em>{caveat}</p>}
          </div></li>))}
        </ol>
        <span className="xb-label">Decisions for leadership</span>
        {decisions.length ? <ol className="xb-ins xb-decide">{decisions.slice(0, 4).map((d, i) => (
          <li key={i}><span>{i + 1}</span><p><b>{trimTo(d.title, 150)}</b>{d.because ? <> — because {trimTo(d.because.replace(/^because\s+/i, ''), 170)}</> : null}{d.kpi ? <span className="xb-from"> Target: {trimTo(d.kpi, 110)}{d.owner ? ` · Owner: ${d.owner}` : ''} · By {d.timeline ?? WHEN[d.priority]}</span> : null}</p></li>))}
        </ol> : <p className="xb-none">No area moved materially the wrong way — no corrective decision required this period; hold course.</p>}
        <Foot />
      </section>

      {/* ── page 2: the numbers behind the verdict ── */}
      <section className="xb-page">
        <span className="xb-label">Key business metrics</span>
        <div className="xb-kpis">{kpis.map((k) => (
          <div key={k.id} className="xb-kpi">
            <span className="xb-kl" title={k.description}>{k.label}</span>
            <b className="xb-kv">{fmtK(k.value, k.format)}</b>
            <div className="xb-kc"><span>vs {P.prevLabel}</span>{delta(k, k.chg)}</div>
            <div className="xb-kc"><span>vs {P.lyLabel}</span>{delta(k, k.chgLy)}</div>
            <div className="xb-kc"><span>vs {/avg/i.test(P.ytdLabel) ? P.ytdLabel : `${P.ytdLabel} avg`}</span>{delta(k, k.chgYtd)}</div>
          </div>))}
        </div>
        <div className="xb-cols even">
          <div><span className="xb-label">Biggest gains vs {P.prevLabel}</span>{gains.length ? <ul className="xb-mov good">{gains.map((k) => <Mover key={k.id} k={k} />)}</ul> : <p className="xb-none">No material gains.</p>}</div>
          <div><span className="xb-label">Biggest setbacks vs {P.prevLabel}</span>{drops.length ? <ul className="xb-mov bad">{drops.map((k) => <Mover key={k.id} k={k} />)}</ul> : <p className="xb-none">No material setbacks.</p>}</div>
        </div>
        <span className="xb-label">Performance by area</span>
        <table className="xb-tbl">
          <thead><tr><th>Area</th><th>Status</th><th>Assessment</th><th>Key numbers</th></tr></thead>
          <tbody>{rows.map(({ s, status, headline, key, good, n }) => (
            <tr key={s.id}><td className="xb-area">{chTitle(s)}<span className="xb-from">{good} of {n} metrics improving</span></td><td><span className={`xb-st ${status}`}>{STATUS[status as keyof typeof STATUS]}</span></td><td>{headline}</td>
              <td className="xb-nums">{key.slice(0, 3).map((k) => <div key={k.id}><span className="xb-nl">{k.label}</span><span className="xb-v">{fmtK(k.value, k.format)}</span>{delta(k, k.chg)}</div>)}</td></tr>))}
          </tbody>
        </table>
        <Foot />
      </section>

      {/* ── page 3: area-by-area read ── */}
      <section className="xb-page">
        <span className="xb-label">Area-by-area read</span>
        <div className="xb-areas">{rows.map(({ s, status, vd, summary, points }) => (
          <article key={s.id} className="xb-ar">
            <header><b>{chTitle(s)}</b><span className={`xb-st ${status}`}>{vd?.label ?? STATUS[status as keyof typeof STATUS]}</span></header>
            {(vd?.why || summary) && <p className="xb-ar-sum">{trimTo(vd?.why ?? summary, 160)}</p>}
            {!!points.length && <ul>{points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
          </article>))}
        </div>
        <Foot />
      </section>

      {/* ── page 4: insight, risk, decisions ── */}
      <section className="xb-page">
        <div className="xb-cols">
          <div>
            <span className="xb-label">What leadership needs to know</span>
            <ol className="xb-ins">{insights.map((t, i) => <li key={i}><span>{i + 1}</span><p>{t}</p></li>)}</ol>
          </div>
          <div>
            <span className="xb-label">Risks to watch</span>
            {risks.length ? <ul className="xb-risk">{risks.map((t, i) => <li key={i}><AlertTriangle size={13} /><p>{t}</p></li>)}</ul> : <p className="xb-none">No material risks flagged this period.</p>}
            {!!slipping.length && <><span className="xb-label">Sustained slides (3 periods)</span><ul className="xb-mov bad sm">{slipping.map((k) => <Mover key={k.id} k={k} />)}</ul></>}
          </div>
        </div>
        <span className="xb-label">Full decision list — owners, deadlines, measures</span>
        {decisions.length ? <table className="xb-tbl xb-dec">
          <thead><tr><th>Priority</th><th>Action</th><th>Owner</th><th>By</th><th>Measure of success</th></tr></thead>
          <tbody>{decisions.map((d, i) => <tr key={i}><td><span className={`xb-pr ${d.priority}`}>{d.priority}</span></td><td><span className="xb-dt">{trimTo(d.title, 140)}</span><span className="xb-from">{d.chapter}{d.because ? ` · ${trimTo(d.because, 120)}` : ''}</span></td><td>{d.owner || '—'}</td><td>{d.timeline ?? WHEN[d.priority]}</td><td>{trimTo([d.kpi, d.impact].filter(Boolean).join(' · '), 130) || '—'}</td></tr>)}</tbody>
        </table> : <p className="xb-none">Action plan not yet written for this review.</p>}
        <ul className="xb-notes">
          <li>Data through: sales {rv.dataThrough?.sales ?? 'n/a'}, class attendance {rv.dataThrough?.classes ?? 'n/a'}; period ends {rv.request.end}.</li>
          {(rv.integrity?.length ?? 0) > 0 && <li className={rv.integrity!.some((c) => !c.ok) ? 'warn' : ''}>{rv.integrity!.some((c) => !c.ok) ? `Sources disagree on ${rv.integrity!.filter((c) => !c.ok).map((c) => c.label.toLowerCase()).join(', ')} — see the risks above.` : `Cross-source checks (${rv.integrity!.map((c) => c.label.toLowerCase()).join(', ')}) reconcile.`}</li>}
          {checked > 0 && <li className={unmatched.length ? 'warn' : ''}>{unmatched.length ? `${unmatched.length} of ${checked} figures in the commentary could not be traced to the computed data (${unmatched.slice(0, 5).join(', ')}); treat them with caution.` : `All ${checked} figures in the commentary trace to the computed data.`}</li>}
        </ul>
        <p className="xb-note">Figures are computed from synced studio data for {P.label}; deltas compare with {P.prevLabel}, {P.lyLabel} and the {P.ytdLabel} monthly average. Area verdicts are computed from each area's metrics against the previous period and last year; figures that are still settling are shown but not judged; a sustained run means three consecutive periods moving the same way. Switch to Full report for the analysis, charts and record-level detail behind every number.</p>
        <Foot right={`Prepared ${new Date(rv.generatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}`} />
      </section>
    </div>
  );
}

/* ── closing chapter: main findings in brief + the full action plan with owners and timelines ── */
function Closing({ rv, ai, P, jump, defs, doc, editDoc, tools }: { rv: Review; ai?: AI; P: ReportPeriod; jump: (id: string) => void; defs: Def[]; doc: DocEdits; editDoc: (fn: (d: DocEdits) => DocEdits) => void; tools: ReactNode }) {
  const e = useEdit();
  const [owner, setOwner] = useState<string>('all');
  const listOf = (s: Section) => { const a = ai?.sections[s.id]; return a && (a.recommendations.length || a.edited) ? a.recommendations : s.ruleActions ?? []; };
  const recs = rv.sections.flatMap((s) => listOf(s).map((r, i) => ({ ...r, owner: normaliseOwner(r.owner), sid: s.id, i, chapter: railName(s) })));
  /** an action edited here is the same action as in its section */
  const save = (sid: string, i: number, p: Partial<Rec> | null) => { const l = listOf(rv.sections.find((s) => s.id === sid)!); e?.set(sid, ['recommendations'], l.flatMap((r, j) => (j === i ? (p ? [{ ...r, ...p }] : []) : [r]))); };
  const owners = ROLES.filter((x) => recs.some((r) => r.owner === x));
  const shown = owner === 'all' ? recs : recs.filter((r) => r.owner === owner);
  const measured = recs.some((r) => r.kpi || r.impact);
  return (
    <section id="epr-closing" data-spy className="epr-sec">
      <SectionHead title={doc.labels?.closing ?? CLOSING_TITLE} onTitle={(v) => editDoc((x) => label(x, 'closing', v))} right={tools} headline={<Ed as="p" className="pr-concl" value={doc.labels?.closingLine ?? `${recs.length} actions from ${P.label}, ${recs.filter((r) => r.priority === 'high').length} of them high priority.`} save={(v) => editDoc((x) => label(x, 'closingLine', v))} />} />
      {owners.length > 1 && <div className="pr-owners no-print" role="group" aria-label="Filter by owner">{['all', ...owners].map((o) => <button key={o} aria-pressed={owner === o} onClick={() => setOwner(o)}>{o === 'all' ? 'Everyone' : o}<i>{o === 'all' ? recs.length : recs.filter((r) => r.owner === o).length}</i></button>)}</div>}
      {(['high', 'medium', 'low'] as const).map((p) => { const col = shown.filter((r) => r.priority === p); return col.length > 0 && (
        <div key={p} className="pr-block"><Head title={WHEN[p]} note={`${p[0].toUpperCase()}${p.slice(1)} priority`} />
          <table className={clsx('pr-plan', p, !measured && 'short')}><thead><tr><th>Action</th><th>Owner</th><th>By</th>{measured && <th>Measure</th>}</tr></thead><tbody>{col.map((r, i) => (
            <tr key={i} className="pr-el"><td><Ed as="b" value={r.title} placeholder="What to do" save={(v) => save(r.sid, r.i, { title: v })} /><br /><button className="pr-more no-print" onClick={() => jump(r.sid)}>{r.chapter}</button></td><td>{r.owner}</td><td><Ed value={r.timeline || WHEN[p]} placeholder="Deadline" save={(v) => save(r.sid, r.i, { timeline: v })} /></td>{measured && <td><Ed value={r.kpi || (e ? '' : r.impact || '—')} placeholder="Measure" save={(v) => save(r.sid, r.i, { kpi: v })} /><Tools what="action" onRemove={() => save(r.sid, r.i, null)} /></td>}</tr>))}</tbody></table>
        </div>); })}
      {!recs.length && <p className="epr-small">No corrective action is flagged for this period.</p>}
      <ChapterNotes sec="closing" />
      <Pins part="closing" />
      <div className="pr-block pr-appx">
        <Fold id="epr-integrity" title="About the data" note={rv.dataThrough?.sales ? `Sales through ${rv.dataThrough.sales}` : undefined}><DataIntegrity rv={rv} /></Fold>
        {defs.length > 0 && !IS_PDF && <Fold id="epr-definitions" title="Metric definitions" note={`${defs.length} metrics`}><Definitions defs={defs} /></Fold>}
      </div>
    </section>
  );
}
/* ── appendix: every metric used in the review, what it means and how it is calculated (collapsed by default) ── */
function Definitions({ defs }: { defs: Def[] }) {
  const [q, setQ] = useState('');
  const shown = defs.filter((d) => !q || `${d.label} ${d.description} ${d.dataset}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(shown.map((d) => d.dataset))];
  return (
    <div className="epr-defs-body">
        <input className="epr-input" placeholder="Search metrics…" value={q} onChange={(e) => setQ(e.target.value)} />
        {groups.map((g) => (
          <section key={g}><h4>{g}</h4>
            <dl>{shown.filter((d) => d.dataset === g).map((d) => (
              <div key={d.id} className="epr-def">
                <dt><b>{d.label}</b><span>{d.format}{d.direction !== 'Neutral' ? ` · ${d.direction.toLowerCase()}` : ''}</span></dt>
                <dd>
                  <p>{d.description}</p>
                  {d.formula && <p className="f"><span>Calculation</span><code>{d.formula}</code></p>}
                  <p className="m">{d.source}{d.rule ? ` · counts ${d.rule}` : ''}</p>
                  {d.caveat && <p className="c">Note: {d.caveat}</p>}
                </dd>
              </div>
            ))}</dl>
          </section>
        ))}
        <p className="epr-small">Comparisons: “Prev” is the previous period of equal length; “YTD” is the current-year monthly average from January to the month before the period, scaled to the period length for volume metrics; “LY” is the same period last year. Percentage-type metrics change in percentage points (pp).</p>
    </div>
  );
}

