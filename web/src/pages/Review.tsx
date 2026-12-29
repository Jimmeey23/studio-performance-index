/**
 * Executive Performance Review — a live, studio-level senior-management review.
 * Pick a period and studio(s); the numbers are computed instantly and the AI
 * writes each part (at a glance + every section) once. Saved reviews reopen
 * as they were, and the most recently opened review is shown by default.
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
  AlertTriangle, ArrowDownRight, ArrowUpRight, CalendarRange, Check, Filter, Flag, Lightbulb,
  Link2, Loader2, Play, ChevronDown, MessageSquare, Pin, ScrollText, SlidersHorizontal, BookOpenText, ArrowLeft, ArrowRight, Pencil, PenLine, Printer, Download, Copy, FileText, Minus, RefreshCw, Sparkles, Target, Trash2, TrendingDown, TrendingUp, Trophy, Wand2, X, Headphones, ShieldCheck, SkipBack, SkipForward,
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
import '../review.css';

/* ── types (mirror server/src/report/review.ts) ── */
type Chart = { id: string; title: string; chart: string; seriesBy?: string; y?: string[]; result: Result };
type Table = { id: string; title: string; result: Result; note?: string };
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
};
type Verdict = { tone: 'up' | 'down' | 'mixed' | 'flat'; label: string; why: string; pending?: boolean };
type Verification = { checked: number; unmatched: string[] };
type Integrity = { label: string; a: { label: string; value: number | null }; b: { label: string; value: number | null }; format: string; gap: number | null; ok: boolean; note: string };
type Review = { id: string; generatedAt: string; request: { start: string; end: string; locations: string[] }; period: ReportPeriod; scope: string; cover: { photo: number; headlineKpis: Kpi[] };
  glance: { cards: Kpi[]; tables: Table[]; charts: Chart[]; lists: List[]; notes: Record<string, string> }; sections: Section[]; scorecard: Kpi[]; studios?: Table;
  brief?: { conclusions: { section: string; area: string; status: 'on' | 'watch' | 'off'; text: string }[]; decisions: { section: string; area: string; priority: 'high' | 'medium'; decision: string; because: string; target: string; metric: string }[] };
  dataVersion?: string; dataThrough?: { sales: string | null; classes: string | null }; integrity?: Integrity[]; caveats?: string[] };
type Rec = { title: string; detail: string; owner: string; priority: 'high' | 'medium' | 'low'; timeline?: string; kpi?: string; impact?: string };
type SectionAI = { title?: string; lead?: string; edited?: boolean; headline: string; summary: string; takeaways?: string[]; verdict?: Verdict; verification?: Verification; insights: string[]; findings: string[]; recommendations: Rec[]; notes: Record<string, string>; model?: string; source: 'ai' | 'rules'; at: string };
type GlanceAI = { edited?: boolean; headline: string; tagline: string; summary: string; takeaways?: string[]; verification?: Verification; insights: string[]; highlights: { section: string; text: string }[]; watch: string[]; notes: Record<string, string>; model?: string; source: 'ai' | 'rules'; at: string };
type PinItem = { id: string; part: string; block: Block; at: string };
type Extras = { pins: PinItem[]; notes: ReviewNote[]; speaker?: Record<string, string>; ink?: InkStroke[] };
type AI = { glance?: GlanceAI; sections: Record<string, SectionAI>; extras?: Partial<Extras> };
/** Assistant results the user pinned into a chapter. */
const PinsCtx = createContext<{ pins: PinItem[]; remove: (id: string) => void } | null>(null);
function Pins({ part, n }: { part: string; n: string }) {
  const c = useContext(PinsCtx); const mine = c?.pins.filter((p) => p.part === part) ?? [];
  if (!c || !mine.length) return null;
  return <>
    <div className="epr-sub epr-rv in"><span>{n}</span><h3>Added to this report</h3><em>{mine.length} item{mine.length === 1 ? '' : 's'}</em></div>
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
  if (el.matches('.epr-kpi, tr')) sc *= 1.6; else if (nums.length && el.matches('p, li')) sc *= 0.6;   // numbers belong on metrics and rows, not prose
  return sc - raw.length / 2000;                     // prefer the tightest element (a KPI or one row over a whole card)
}
let lastGuide: { sec: string; at: number } | null = null;
function guideTo(cue: NarrCue) {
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
  // keep only what fits on one screen together with the main target (no vertical scrolling between them)
  const vh = window.innerHeight; const room = vh - 230;
  const group: HTMLElement[] = [];
  if (best) { let top = best.getBoundingClientRect().top, bot = best.getBoundingClientRect().bottom;
    for (const t of targets) { const r = t.getBoundingClientRect(); const nt = Math.min(top, r.top), nb = Math.max(bot, r.bottom); if (nb - nt <= room) { group.push(t); top = nt; bot = nb; } } }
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
function useReveal() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current; if (!root) return;
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } }), { threshold: 0.08 });
    const scan = () => root.querySelectorAll('.epr-rv:not(.in)').forEach((el) => io.observe(el));
    scan(); const mo = new MutationObserver(scan); mo.observe(root, { childList: true, subtree: true });
    return () => { io.disconnect(); mo.disconnect(); };
  }, []);
  return ref;
}
const Shimmer = ({ lines = 3 }: { lines?: number }) => <div className="epr-shimmer">{Array.from({ length: lines }, (_, i) => <i key={i} style={{ width: `${92 - i * 11}%` }} />)}</div>;
const AUTHOR = 'Jimmeey G.';
const VERDICT_CLS: Record<string, string> = { up: 'good', down: 'bad', mixed: 'mixed', flat: 'flat' };
function VerdictChip({ v }: { v?: Verdict }) {
  if (!v) return null;
  return <span className={clsx('epr-verdict', VERDICT_CLS[v.tone])} title={v.why}>{v.tone === 'up' ? <TrendingUp size={12} /> : v.tone === 'down' ? <TrendingDown size={12} /> : <Minus size={12} />}{v.label}</span>;
}
/** Every figure in the AI text is checked against the computed data; anything that doesn't match is shown, never hidden. */
function VerifyTag({ v }: { v?: Verification }) {
  if (!v || !v.checked) return null;
  return v.unmatched.length
    ? <span className="epr-verify warn" title={`Figures not found in the computed data: ${v.unmatched.join(', ')}. Treat them with caution.`}><AlertTriangle size={11} />{v.unmatched.length} of {v.checked} figures unverified</span>
    : <span className="epr-verify ok" title="Every figure in this commentary matches the computed data."><ShieldCheck size={11} />{v.checked} figures verified</span>;
}
function Takeaways({ items, title = 'Key takeaways', verify }: { items?: string[]; title?: string; verify?: Verification }) {
  if (!items?.length) return null;
  return <div className="epr-takeaways epr-rv"><div className="epr-card-h"><Target size={14} />{title}<span className="ml-auto"><VerifyTag v={verify} /></span></div><ol>{items.map((x, i) => <li key={i}>{x}</li>)}</ol></div>;
}
function DataIntegrity({ rv }: { rv: Review }) {
  const checks = rv.integrity ?? []; const cav = rv.caveats ?? [];
  if (!checks.length && !cav.length && !rv.dataThrough) return null;
  return (
    <div className="epr-integrity epr-rv">
      <div className="epr-card-h"><ShieldCheck size={14} />Data integrity</div>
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
function Delta({ k, base, P }: { k: Kpi; base: Base; P: ReportPeriod }) {
  const c = base === 'prev' ? k.chg : base === 'ytd' ? k.chgYtd : k.chgLy;
  const t = tone(k, c); const I = c === null || c === 0 ? Minus : c > 0 ? ArrowUpRight : ArrowDownRight;
  const lab = base === 'prev' ? P.prevLabel : base === 'ytd' ? P.ytdLabel : P.lyLabel;
  return <span className={clsx('epr-delta', t > 0 ? 'good' : t < 0 ? 'bad' : 'flat')}><I size={12} />{fmtDelta(c, k.format)}<em>vs {lab}</em></span>;
}
function KpiCard({ k, base, P, i = 0, big }: { k: Kpi; base: Base; P: ReportPeriod; i?: number; big?: boolean }) {
  const vals = k.series.filter((v): v is number => v !== null);
  const t = tone(k, k.chg);
  const ref = base === 'prev' ? k.prev : base === 'ytd' ? k.ytd : k.ly;
  const d = useRD();
  const single = P.start.slice(0, 7) === P.end.slice(0, 7);
  const last = k.series[k.series.length - 1];
  const ctx = vals.length > 3 && last !== null && last !== undefined ? context(vals, k, single, k.series.every((x) => x !== null) ? P.seriesLabels : []) : null;
  return (
    <div className={clsx('epr-kpi epr-rv', big && 'big')} style={{ transitionDelay: `${i * 45}ms` }} title={`${k.description}${d ? ' — click for the records behind this number' : ''}`} {...clickable(d ? () => d.kpi(k) : undefined)}>
      <div className="epr-kpi-l">{k.label}</div>
      <div className="epr-kpi-v">{k.value === null ? '—' : <CountUp value={k.value} format={(n) => fmtK(n, k.format)} />}</div>
      <Delta k={k} base={base} P={P} />
      <div className="epr-kpi-ref">{base === 'prev' ? P.prevLabel : base === 'ytd' ? P.ytdLabel : P.lyLabel}: <b>{fmtK(ref, k.format)}</b></div>
      {ctx && <div className={clsx('epr-kpi-ctx', ctx.t)}>{ctx.text}</div>}
      {vals.length > 2 && <div className="epr-kpi-spark"><Sparkline values={vals} height={28} color={t > 0 ? 'var(--epr-good)' : t < 0 ? 'var(--epr-bad)' : 'var(--accent)'} format={(n) => fmtK(n, k.format)} /></div>}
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
/* ── inline editing (admins): any AI-written text can be edited in place and autosaves ── */
type Path = (string | number)[];
type EditApi = { on: boolean; set: (part: string, path: Path, value: string) => void };
const REdit = createContext<EditApi | null>(null);
const useEdit = () => useContext(REdit);
function Ed({ part, path, value, as: Tag = 'span', className, placeholder }: { part: string; path: Path; value?: string; as?: 'span' | 'p' | 'div' | 'h1' | 'h2' | 'b'; className?: string; placeholder?: string }) {
  const e = useEdit();
  if (!e?.on) return <Tag className={className}>{value}</Tag>;
  return <Tag className={clsx(className, 'epr-ed')} data-ph={placeholder ?? 'Write…'} contentEditable suppressContentEditableWarning spellCheck
    onKeyDown={(ev: React.KeyboardEvent) => { if (ev.key === 'Escape') (ev.currentTarget as HTMLElement).blur(); }}
    onBlur={(ev: React.FocusEvent<HTMLElement>) => { const v = ev.currentTarget.innerText.replace(/\u00a0/g, ' ').trim(); if (v !== (value ?? '')) e.set(part, path, v); }}>{value}</Tag>;
}
/** Words rise in one after another — used when AI text arrives live. */
function Words({ text, live }: { text: string; live?: boolean }) {
  if (!live) return <>{text}</>;
  return <span className="epr-words" aria-label={text}>{text.split(/(\s+)/).map((w, i) => (/\s+/.test(w) ? w : <span key={i} aria-hidden style={{ animationDelay: `${Math.min(i, 120) * 18}ms` }}>{w}</span>))}</span>;
}
const sentences = (t: string) => t.replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s+(?=[A-Z₹0-9"“(])/).filter(Boolean);
function Note({ text, loading, part, id, label = 'What this tells us' }: { text?: string; loading?: boolean; part: string; id: string; label?: string }) {
  const e = useEdit();
  if (loading && !text) return <div className="epr-note"><Shimmer lines={2} /></div>;
  if (!text && !e?.on) return null;
  const parts = (text ?? '').split(/\s*\|\s*/).map((x) => x.match(/^(Shows|Why it matters|Action)\s*:\s*(.*)$/i)).filter(Boolean) as RegExpMatchArray[];
  const [lead, ...rest] = sentences(text ?? '');
  const rows = parts.length >= 2 ? parts.map((m) => ({ k: m[1], v: m[2] })) : [{ k: 'Shows', v: lead ?? '' }, ...(rest.length ? [{ k: 'Why it matters', v: rest.join(' ') }] : [])];
  return (
    <div className="epr-note">
      <div className="epr-note-h"><Lightbulb size={12} />{label}</div>
      {e?.on ? <Ed as="p" className="epr-note-lead" part={part} path={['notes', id]} value={text} placeholder="Shows: … | Why it matters: … | Action: …" /> : (
        <dl className="epr-note-grid">{rows.map((x) => <div key={x.k} className={clsx('epr-note-row', /action/i.test(x.k) && 'act')}><dt>{x.k}</dt><dd>{x.v}</dd></div>)}</dl>
      )}
    </div>
  );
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
function Prose({ text, part, live }: { text?: string; part: string; live?: boolean }) {
  const e = useEdit();
  if (!text && !e?.on) return <Shimmer lines={6} />;
  if (e?.on) return <Ed as="div" className="epr-prose-ed" part={part} path={['summary']} value={text} />;
  const paras = shape(text ?? '');
  return <>{paras.map((p, i) => <p key={i} className={i === 0 ? 'lead' : ''}><Words text={p} live={live && i === 0} /></p>)}</>;
}
function ChartCard({ c, note, loading, part, h = 300, i = 0 }: { c: Chart; note?: string; loading?: boolean; part: string; h?: number; i?: number }) {
  return (
    <figure className="epr-card epr-rv" style={{ transitionDelay: `${i * 60}ms` }}>
      <figcaption className="epr-card-h"><span className="epr-card-t">{c.title}</span><span className="epr-card-tag">Click any point to drill in</span></figcaption>
      <InteractiveChart result={c.result} chart={c.chart} seriesBy={c.seriesBy} y={c.y} height={h} minimal />
      <Note text={note} loading={loading} part={part} id={c.id} />
    </figure>
  );
}
type Row = Record<string, unknown>;
const VERDICT_TONE: Record<string, string> = { 'Strong improvement': 'g2', 'Good change': 'g1', Neutral: 'n', Weaker: 'b1', 'Poor change': 'b2', 'Too early to call': 'n' };
/** Permanent trainer changes: before → after for every metric, with a verdict. */
function TrainerChanges({ t, note, loading, part }: { t: Table; note?: string; loading?: boolean; part: string }) {
  const rows = t.result.rows as Row[];
  const [all, setAll] = useState(false);
  const shown = all ? rows : rows.slice(0, 8);
  const cnt = (re: RegExp) => rows.filter((r) => re.test(String(r.verdict))).length;
  const M: [string, string, Format, boolean][] = [['classes', 'Classes', 'number', true], ['avg', 'Avg attendance', 'decimal', true], ['fill', 'Fill', 'percent', true], ['rev', 'Revenue / class', 'currency', true], ['empty', 'Empty classes', 'percent', false], ['showup', 'Show-up', 'percent', true], ['lcr', 'Late cancels', 'percent', false]];
  return (
    <div className="epr-card epr-card-wide epr-rv epr-tch">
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
      <Note text={note ?? t.note} loading={loading} part={part} id={t.id} />
    </div>
  );
}
/** Trainer × format as a heat matrix: avg attendance per cell, fill and classes beneath, best format marked. */
function TrainerFormat({ t, note, loading, part }: { t: Table; note?: string; loading?: boolean; part: string }) {
  const rows = t.result.rows as Row[];
  const fk = (r: Row) => String(r.format), tk = (r: Row) => String(r.teacher);
  const formats = [...new Set(rows.map(fk))].filter((f) => f !== 'Other').sort();
  const byT = new Map<string, Map<string, Row>>();
  for (const r of rows) { if (!byT.has(tk(r))) byT.set(tk(r), new Map()); byT.get(tk(r))!.set(fk(r), r); }
  const trainers = [...byT.keys()].sort((a, b) => [...byT.get(b)!.values()].reduce((x, r) => x + Number(r.classes ?? 0), 0) - [...byT.get(a)!.values()].reduce((x, r) => x + Number(r.classes ?? 0), 0));
  const avgs = rows.map((r) => Number(r.class_average)).filter((x) => isFinite(x)); const lo = Math.min(...avgs), hi = Math.max(...avgs);
  return (
    <div className="epr-card epr-card-wide epr-rv">
      <div className="epr-card-h"><span className="epr-card-t">Trainer × format</span><span className="epr-card-tag">{trainers.length} trainers · cell = avg attendance · ★ trainer's strongest format</span></div>
      <div className="epr-tf-wrap"><table className="epr-tf"><thead><tr><th>Trainer</th>{formats.map((f) => <th key={f}>{f}</th>)}<th>Total classes</th></tr></thead>
        <tbody>{trainers.map((tr) => { const m = byT.get(tr)!; const best = [...m.values()].filter((r) => Number(r.classes) >= 3).sort((a, b) => Number(b.class_average) - Number(a.class_average))[0];
          return <tr key={tr}><th>{tr}</th>{formats.map((f) => { const r = m.get(f); if (!r) return <td key={f} className="e">—</td>; const a = Number(r.class_average); const x = hi > lo ? (a - lo) / (hi - lo) : 0.5;
            return <td key={f} style={{ ['--h' as string]: x.toFixed(2) }}><b>{fmt(a, 'decimal')}{best === r && m.size > 1 ? <i>★</i> : null}</b><span>{fmt(r.fill_rate as number, 'percent')} fill · {String(r.classes)} cl</span></td>; })}
            <td className="tot">{[...m.values()].reduce((x, r) => x + Number(r.classes ?? 0), 0)}</td></tr>; })}</tbody></table></div>
      <Note text={note ?? t.note} loading={loading} part={part} id={t.id} />
    </div>
  );
}
/** Sales chapter: discount economics with a profitability verdict. */
function Discounts({ d }: { d: NonNullable<Section['discounts']> }) {
  const tone = /^Profitable/.test(d.verdict) ? 'g' : /^(Marginal|Too early|No discounted)/.test(d.verdict) ? 'n' : 'b';
  return (
    <div className="epr-card epr-rv epr-disc">
      <div className="epr-card-h"><span className="epr-card-t">Discount economics</span><span className={clsx('epr-disc-v', tone)}>{d.verdict}</span></div>
      <div className="epr-disc-g">{d.kpis.map((k) => <div key={k.label}><span>{k.label}</span><b>{fmt(k.value, k.format)}</b>{k.compare !== undefined && <em>vs {fmt(k.compare ?? null, k.format)}</em>}</div>)}</div>
    </div>
  );
}
function TableCard({ t, note, loading, part, rows = 10 }: { t: Table; note?: string; loading?: boolean; part: string; rows?: number }) {
  if ((t.result as { kind?: string }).kind === 'trainer_changes') return <TrainerChanges t={t} note={note} loading={loading} part={part} />;
  if (/^Trainer × format/.test(t.title)) return <TrainerFormat t={t} note={note} loading={loading} part={part} />;
  const n = t.result.rows.length;
  return (
    <div className="epr-card epr-card-wide epr-rv">
      <div className="epr-card-h"><span className="epr-card-t">{t.title}</span><span className="epr-card-tag">{n} row{n === 1 ? '' : 's'} · click a value for its records</span></div>
      <div className="epr-table"><AdvancedTable result={t.result} compact pageSize={IS_PDF ? 40 : rows} /></div>
      <Note text={note ?? t.note} loading={loading} part={part} id={t.id} />
    </div>
  );
}
/** KPI grid that never leaves empty slots: picks a column count that divides evenly, otherwise stretches the last card. */
function KpiGrid({ kpis, base, P }: { kpis: Kpi[]; base: Base; P: ReportPeriod }) {
  const n = kpis.length; if (!n) return null;
  const cols = n <= 4 ? n : [4, 3, 5, 6].find((c) => n % c === 0 && n / c <= 3) ?? 4;
  const rem = n % cols; const span = rem ? cols - rem + 1 : 1;
  return (
    <div className={clsx('epr-grid-k', n % 2 && 'odd')} style={{ ['--cols' as string]: cols }}>
      {kpis.map((k, i) => <div key={k.id} className="epr-kslot" style={i === n - 1 && span > 1 ? { gridColumn: `span ${span}` } : undefined}><KpiCard k={k} base={base} P={P} i={i} /></div>)}
    </div>
  );
}
/** Full board scorecard — every headline metric against all three baselines. */
function Scorecard({ kpis, P }: { kpis: Kpi[]; P: ReportPeriod }) {
  const cell = (k: Kpi, ref: number | null, c: number | null) => { const t = tone(k, c); return (
    <td className="ref"><span>{fmtK(ref, k.format)}</span><em className={t > 0 ? 'good' : t < 0 ? 'bad' : ''}>{fmtDelta(c, k.format)}</em></td>
  ); };
  const status = (k: Kpi) => { const s = [k.chg, k.chgYtd, k.chgLy].map((c) => tone(k, c)).reduce<number>((a, b) => a + b, 0); return s >= 2 ? 'good' : s <= -2 ? 'bad' : 'mixed'; };
  const d = useRD();
  return (
    <div className="epr-card epr-card-wide epr-rv">
      <div className="epr-card-h"><span className="epr-card-ic"><Target size={13} /></span><span className="epr-card-t">Executive scorecard</span><span className="epr-card-tag">{kpis.length} metrics · 3 baselines</span></div>
      <div className="epr-score-wrap"><table className="epr-score">
        <thead><tr><th className="m">Metric</th><th>{P.label}</th><th>vs {P.prevLabel}</th><th>vs {P.ytdLabel}</th><th>vs {P.lyLabel}</th><th className="tr">Trend</th><th>Status</th></tr></thead>
        <tbody>{kpis.map((k) => { const vals = k.series.filter((v): v is number => v !== null); const st = status(k); return (
          <tr key={k.id} title={k.description} {...clickable(d ? () => d.kpi(k) : undefined)}>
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
    <div className="epr-card epr-rv">
      <div className="epr-card-h"><Filter size={14} />{f.title}</div>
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
    <div className="epr-card epr-rv epr-heat-card">
      <div className="epr-card-h"><CalendarRange size={14} />Fill rate by weekday & hour</div>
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
    <div className="epr-card epr-rv epr-tb">
      <div className="epr-card-h"><Trophy size={14} />Top & bottom performers</div>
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
/** Biggest movers across the scorecard — what improved and what slipped, ranked by size of the move. */
function Signals({ kpis, base, P }: { kpis: Kpi[]; base: Base; P: ReportPeriod }) {
  const d = useRD();
  const chg = (k: Kpi) => (base === 'prev' ? k.chg : base === 'ytd' ? k.chgYtd : k.chgLy);
  const scored = kpis.filter((k) => chg(k) !== null && k.higherIsBetter !== undefined).map((k) => ({ k, t: tone(k, chg(k)), m: Math.abs(chg(k)!) }));
  const up = scored.filter((x) => x.t > 0).sort((a, b) => b.m - a.m).slice(0, 4);
  const down = scored.filter((x) => x.t < 0).sort((a, b) => b.m - a.m).slice(0, 4);
  const all = kpis.length; const onTrack = scored.filter((x) => x.t > 0).length; const atRisk = scored.filter((x) => x.t < 0).length;
  const lab = base === 'prev' ? P.prevLabel : base === 'ytd' ? P.ytdLabel : P.lyLabel;
  if (!up.length && !down.length) return null;
  const Row = ({ x }: { x: (typeof scored)[number] }) => (
    <li {...clickable(d ? () => d.kpi(x.k) : undefined)}><span className="n">{x.k.label}</span><span className="v">{fmtK(x.k.value, x.k.format)}</span><span className={clsx('c', x.t > 0 ? 'good' : 'bad')}>{fmtDelta(chg(x.k), x.k.format)}</span></li>
  );
  return (
    <div className="epr-signals epr-rv">
      <div className="epr-signals-sum">
        <div className="epr-eyebrow">Momentum vs {lab}</div>
        <div className="epr-signals-bar" aria-hidden><i className="good" style={{ flex: onTrack }} /><i className="flat" style={{ flex: Math.max(0, all - onTrack - atRisk) }} /><i className="bad" style={{ flex: atRisk }} /></div>
        <p><b>{onTrack}</b> of {all} metrics improving · <b>{atRisk}</b> slipping · {Math.max(0, all - onTrack - atRisk)} steady or without a direction</p>
      </div>
      <div className="epr-signals-col"><h4><TrendingUp size={13} />Strongest gains</h4><ul>{up.map((x) => <Row key={x.k.id} x={x} />)}</ul></div>
      <div className="epr-signals-col"><h4><TrendingDown size={13} />Biggest slips</h4>{down.length ? <ul>{down.map((x) => <Row key={x.k.id} x={x} />)}</ul> : <p className="epr-small">Nothing slipped against this baseline.</p>}</div>
    </div>
  );
}
function Recs({ recs, part }: { recs: Rec[]; part: string }) {
  if (!recs.length) return null;
  return <div className="epr-recs">{recs.map((r, i) => (
    <div key={i} className={clsx('epr-rec epr-rv', r.priority)} style={{ transitionDelay: `${i * 70}ms` }}>
      <div className="epr-rec-top"><span className="epr-rec-n">{String(i + 1).padStart(2, '0')}</span><span className={clsx('pri', r.priority)}>{r.priority} priority</span></div>
      <Ed as="div" className="epr-rec-t" part={part} path={['recommendations', i, 'title']} value={r.title} />
      <Ed as="p" part={part} path={['recommendations', i, 'detail']} value={r.detail} />
      <dl className="epr-rec-meta">
        <div><dt>Owner</dt><dd><Ed part={part} path={['recommendations', i, 'owner']} value={normaliseOwner(r.owner)} /></dd></div>
        {r.timeline && <div><dt>When</dt><dd><Ed part={part} path={['recommendations', i, 'timeline']} value={r.timeline} /></dd></div>}
        {r.kpi && <div className="w"><dt>Measure</dt><dd><Ed part={part} path={['recommendations', i, 'kpi']} value={r.kpi} /></dd></div>}
        {r.impact && <div className="w"><dt>Impact</dt><dd><Ed part={part} path={['recommendations', i, 'impact']} value={r.impact} /></dd></div>}
      </dl>
    </div>
  ))}</div>;
}
function List({ items, part, field, live }: { items: string[]; part: string; field: string; live?: boolean }) {
  return <ol>{items.map((x, i) => <li key={i} style={{ animationDelay: `${i * 90}ms` }} className={clsx(live && 'epr-pop')}><Ed part={part} path={[field, i]} value={x} /></li>)}</ol>;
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
const RAIL_SHORT: Record<string, string> = { cover: 'Cover', glance: 'Summary', sales: 'Revenue', attendance: 'Engagement', funnel: 'Acquisition', classes: 'Schedule', trainers: 'Instructors', formats: 'Formats', churn: 'Retention', closing: 'Action plan' };
const SLIDES = [['studio-barre', 'Barre 57'], ['cycle-ride', 'powerCycle'], ['strength-kettlebell', 'Strength Lab'], ['barre-group', 'Community'], ['trainers-duo', 'Our instructors'], ['cycle-group', 'Ride together'], ['strength-lunge', 'Train strong'], ['trainers-pair', 'Coaching'], ['cycle-mono', 'In the zone']] as const;
/** Looping photo slideshow at the foot of the chapter rail. */
function RailSlides() {
  const [i, setI] = useState(0);
  useEffect(() => { const t = setInterval(() => setI((x) => (x + 1) % SLIDES.length), 4500); return () => clearInterval(t); }, []);
  return (
    <div className="epr-rail2-slides" aria-hidden>
      {SLIDES.map(([f, cap], j) => <figure key={f} className={clsx(j === i && 'on')}><img src={`/brand/p57-${f}.jpg`} alt="" loading="lazy" /><figcaption>{cap}</figcaption></figure>)}
      <div className="dots">{SLIDES.map((_, j) => <i key={j} className={clsx(j === i && 'on')} />)}</div>
    </div>
  );
}

/** Board-level chapter names (applied to every review, including ones generated before the rename). */
const CHAPTER_TITLES: Record<string, string> = { sales: 'Revenue & Commercial Performance', attendance: 'Client Engagement & Attendance', funnel: 'Client Acquisition & Conversion', classes: 'Schedule & Class Utilisation', trainers: 'Instructor Performance', formats: 'Format Portfolio & Economics', churn: 'Membership Retention & Renewals' };
const chTitle = (s: { id: string; title: string }) => CHAPTER_TITLES[s.id] ?? s.title;
const GLANCE_TITLE = 'Executive Summary'; const CLOSING_TITLE = 'Strategic Priorities & Action Plan';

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
  const revealRef = useReveal();
  const started = useRef<Set<string>>(new Set());
  const latestAi = useRef<AI | null>(null);
  latestAi.current = saved?.ai ?? null;

  useEffect(() => {
    setLoading(true); setSaved(null); started.current = new Set();
    api<Saved>(publicView ? `/api/public/review/${reviewId}` : `/api/review/${reviewId}`).then((sv) => {
      // replay any edit that had not reached the server yet (closed tab, offline, crash)
      const ai = { ...sv.ai, sections: { ...(sv.ai.sections ?? {}) } };
      const g = pendingBody<{ content: GlanceAI }>(`ai:${sv.review.id}:glance`); if (g?.content) ai.glance = g.content;
      for (const s of sv.review.sections) { const p = pendingBody<{ content: SectionAI }>(`ai:${sv.review.id}:${s.id}`); if (p?.content) ai.sections[s.id] = p.content; }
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

  const rv = saved?.review; const ai = saved?.ai; const P = rv?.period;
  const gl = ai?.glance;
  const order = useMemo(() => (rv ? ['glance', ...rv.sections.map((s) => s.id)] : []), [rv]);
  const has = (p: string) => publicView || !!(p === 'glance' ? ai?.glance : ai?.sections?.[p]) || failed.has(p);
  // the report assembles in order: a part shows only once it and everything before it is written
  const shown = (() => { let n = 0; for (const p of order) { if (has(p)) n++; else break; } return n; })();
  const building = shown < order.length;
  const visible = new Set(order.slice(0, shown));
  const nav = useMemo(() => rv ? [{ id: 'cover', title: 'Cover' }, { id: 'glance', title: GLANCE_TITLE }, ...rv.sections.map((s) => ({ id: s.id, title: chTitle(s) })), { id: 'closing', title: CLOSING_TITLE }] : [], [rv, ai]);
  const speakerChapters: SpeakerChapter[] = useMemo(() => {
    if (!rv) return [];
    const num = (k: Kpi) => { const c = base === 'prev' ? k.chg : base === 'ytd' ? k.chgYtd : k.chgLy; return { label: k.label, value: fmtK(k.value, k.format), delta: fmtDelta(c, k.format), tone: tone(k, c) }; };
    const recs = (r?: Rec[]) => (r ?? []).map((x) => `${x.title} — ${normaliseOwner(x.owner)}${x.timeline ? `, ${x.timeline}` : ''}`);
    return [
      { id: 'glance', n: '01', title: GLANCE_TITLE, headline: ai?.glance?.headline, summary: ai?.glance?.summary, points: ai?.glance?.insights ?? [], numbers: rv.cover.headlineKpis.map(num), actions: ai?.glance?.watch ?? [] },
      ...rv.sections.map((x, i) => { const a = ai?.sections[x.id]; return { id: x.id, n: String(i + 2).padStart(2, '0'), title: a?.title ?? x.title, headline: a?.headline, summary: a?.summary, points: a?.insights?.length ? a.insights : x.ruleFindings.slice(0, 4), numbers: x.kpis.slice(0, 5).map(num), actions: recs(a?.recommendations) }; }),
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
  const allWritten = !!rv && !!ai?.glance && rv.sections.every((x) => !!ai?.sections?.[x.id]);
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

  const editApi: EditApi = {
    on: editOn && isAdmin,
    set: (part, path, value) => {
      if (!rv) return;
      const a0 = latestAi.current; if (!a0) return;
      const nextPart = setIn((part === 'glance' ? a0.glance : a0.sections?.[part]) ?? {}, path, value);
      const nextAi: AI = part === 'glance' ? { ...a0, glance: nextPart as GlanceAI } : { ...a0, sections: { ...a0.sections, [part]: nextPart as SectionAI } };
      latestAi.current = nextAi;                                   // next keystroke builds on this one, even before re-render
      setSaved((s) => (s ? { ...s, ai: nextAi } : s));
      autosave().put(`ai:${rv.id}:${part}`, `/api/review/${rv.id}/ai/${part}`, { content: nextPart }, 400);
    },
  };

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
            {isAdmin && !publicView && <button className={clsx('epr-ibtn', editOn && 'on')} onClick={() => setEditOn((o) => !o)} title={editOn ? 'Done editing' : 'Edit the report text in place — saves automatically'}><Pencil size={15} /></button>}
            {(editOn || saveState === 'saving' || saveState === 'offline' || saveState === 'error') && !publicView && <SaveChip state={saveState} canSave />}
            <div className="relative">
              <button className={clsx('epr-ibtn', expOpen && 'on')} onClick={() => setExpOpen((o) => !o)} title="Export or copy the report"><Download size={15} /></button>
              {expOpen && <div className="epr-pop epr-exp" onMouseLeave={() => setExpOpen(false)}>
                <div className="epr-pop-l">Download</div>
                {([
                  ['PDF', 'Text-searchable A4 document', () => downloadPdf(rv.id, setExpMsg), Printer],
                  ['Word', '.doc — editable document', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.doc`, EX.toWord(r, t), 'application/msword'), FileText],
                  ['Excel', '.xls — every table', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.xls`, EX.toExcel(r, t), 'application/vnd.ms-excel'), FileText],
                  ['CSV', 'Every table, one file', (r: HTMLElement, t: string) => EX.download(`${EX.slug(t)}.csv`, EX.toCsv(r), 'text/csv;charset=utf-8'), FileText],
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
      {rv && !brief && <nav className="epr-rail2 no-print" aria-label="Chapters">{nav.map((n, i) => {
        const part = n.id === 'cover' ? 'glance' : n.id; const ready = n.id === 'closing' ? !building : visible.has(part);
        return <button key={n.id} disabled={!ready} onClick={() => jump(n.id)} className={clsx(active === n.id && 'on', !ready && 'wait')} aria-current={active === n.id ? 'true' : undefined}>
          <span className="i">{busy.has(part) ? <Loader2 size={11} className="animate-spin" /> : i === 0 ? '◆' : String(i).padStart(2, '0')}</span><span className="t">{RAIL_SHORT[n.id] ?? n.title}</span></button>;
      })}<div className="epr-rail2-prog" aria-label={`${Math.round(progress * 100)}% read`}><div className="trk"><i style={{ height: `${Math.max(2, progress * 100)}%` }} /></div><b>{Math.round(progress * 100)}<em>%</em></b></div><RailSlides /></nav>}
      <div ref={scroller} className="epr-scroll min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div ref={(el) => { (revealRef as React.MutableRefObject<HTMLDivElement | null>).current = el; mainRef.current = el; }} className="epr-wrap relative" onClick={placeNote}>
          {loading && <div className="epr-loading"><Loader2 className="animate-spin" />Opening review…</div>}
          {rv && P && (
            <RMedia.Provider value={{ rid: rv.id, items: media, presenter, send: (st) => { if (rv && presenter) post({ t: 'media', ...st }); }, remote: mediaRemote }}><RNarr.Provider value={{ rid: rv.id, tracks: narr, presenter, send: (st) => { if (rv && presenter) post({ t: 'narr', ...st }); }, remote: narrRemote }}><RVideo.Provider value={{ rid: rv.id, available: vids.available, videos: vids.videos, retry: retryVideo, upload: uploadVideo, presenter, send: sendLive, remote }}><RBase.Provider value={{ base, P }}><RDrill.Provider value={drillApi}>
              {!brief && !building && !!roClips.length && <ReadoutIcons rid={rv.id} clips={roClips} root={mainRef} />}
              <div className="epr-main">
                {saved?.stale && !publicView && <div className="epr-stale no-print"><AlertTriangle size={15} /><span>The studio data has been refreshed since this review was prepared, so its figures may differ from the live tabs.</span><button className="tool !h-8" onClick={refresh}><RefreshCw size={13} />Recompute on current data</button></div>}
                {brief && !building ? <ExecBrief rv={rv} ai={ai} P={P} /> : <>
                {visible.has('glance') && <Cover rv={rv} gl={gl} P={P} live={fresh.has('glance')} jump={jump} drill={drillApi} />}
                {visible.has('glance') && <Glance rv={rv} ai={ai} gl={gl} P={P} base={base} live={fresh.has('glance')} busy={busy.has('glance')} canAi={!!me?.aiConfigured} onRewrite={() => writePart(rv.id, 'glance', true)} jump={jump} />}
                {rv.sections.map((s, i) => visible.has(s.id) && <ReviewSectionView key={s.id} req={publicView ? undefined : rv.request} n={i + 2} total={rv.sections.length + 2} s={s} ai={ai?.sections[s.id]} live={fresh.has(s.id)} busy={busy.has(s.id)} base={base} P={P} canAi={!!me?.aiConfigured} onRewrite={() => writePart(rv.id, s.id, true)} />)}
                {building && <BuildConsole steps={steps} hints={hints} started={startedAt} />}
                {!building && <Closing rv={rv} ai={ai} P={P} jump={jump} />}
                {!building && !!saved?.definitions?.length && <Definitions defs={saved.definitions} />}
                </>}
                {!building && <div className="epr-end">End of review · {rv.scope} · {P.label}</div>}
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

function Cover({ rv, gl, P, live, jump, drill }: { rv: Review; gl?: GlanceAI; P: ReportPeriod; live: boolean; jump: (id: string) => void; drill: DrillApi | null }) {
  const B = useChg();
  return (
    <section id="epr-cover" data-spy className={clsx('epr-cover epr-build-in', live && 'live')}>
      <div className="epr-cover-l">
        <div className="epr-cover-top"><span className="p57-logo-anim"><img src={BRAND.logoOnDark} alt="Physique 57" /></span><span className="epr-cover-conf">Confidential</span></div>
        <div className="epr-cover-mid">
          <div className="epr-cover-eyebrow">Executive Performance Review · {P.label}</div>
          <div className="epr-cover-rule" />
          {gl && <Ed as="h1" part="glance" path={['headline']} value={gl.headline} />}
          {gl && <Ed as="p" className="epr-cover-tag" part="glance" path={['tagline']} value={gl.tagline} />}
        </div>
        <dl className="epr-cover-meta">
          <div><dt>Scope</dt><dd>{rv.scope}</dd></div>
          <div><dt>Benchmarks</dt><dd>{P.prevLabel} · {P.ytdLabel} · {P.lyLabel}</dd></div>
          <div><dt>Issued</dt><dd>{new Date(rv.generatedAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}</dd></div>
        </dl>
      </div>
      <div className="epr-cover-r">
        <img className="epr-cover-img" src={BRAND.photos[rv.cover.photo % BRAND.photos.length]} alt="" />
        <div className="epr-cover-shade" />
        <ol className="epr-cover-toc">
          <li className="h">In this review</li>
          <li><button onClick={() => jump('glance')}><span>01</span>At a glance</button></li>
          {rv.sections.map((x, i) => <li key={x.id}><button onClick={() => jump(x.id)}><span>{String(i + 2).padStart(2, '0')}</span>{x.title}</button></li>)}
        </ol>
      </div>
      <div className="epr-cover-kpis">{rv.cover.headlineKpis.map((k, i) => { const t = tone(k, B.chg(k)); return (
        <div key={k.id} style={{ animationDelay: `${300 + i * 80}ms` }} {...clickable(drill ? () => drill.kpi(k) : undefined)}><span>{k.label}</span><b>{k.value === null ? '—' : <CountUp value={k.value} format={(n) => fmtK(n, k.format)} />}</b><em className={t > 0 ? 'good' : t < 0 ? 'bad' : ''}>{t > 0 ? '▲' : t < 0 ? '▼' : '•'} {fmtDelta(B.chg(k), k.format)} <i>vs {B.label}</i></em></div>
      ); })}</div>
      <div className="epr-cover-foot">Figures computed from synced studio data{rv.dataThrough?.sales ? ` (sales through ${rv.dataThrough.sales})` : ''} · Prepared by {AUTHOR} · Ref {rv.id.slice(0, 8).toUpperCase()}</div>
    </section>
  );
}

function Glance({ rv, ai, gl, P, base, live, busy, canAi, onRewrite, jump }: { rv: Review; ai?: AI; gl?: GlanceAI; P: ReportPeriod; base: Base; live: boolean; busy: boolean; canAi: boolean; onRewrite: () => void; jump: (id: string) => void }) {
  const B = useChg();
  return (
    <section id="epr-glance" data-spy className="epr-sec epr-build-in">
      <SectionHead n={1} total={rv.sections.length + 2} kicker="Overview" title={GLANCE_TITLE} lead={`${rv.scope} · ${P.label} — every key metric and finding from the sections that follow.`} right={<PartActions ai={gl} busy={busy} canAi={canAi} onRewrite={onRewrite} />} stats={[...rv.glance.cards, ...rv.scorecard.filter((k) => !rv.glance.cards.some((c) => c.id === k.id))]} vid="glance" />
      <Sub n="1.1" title="Executive summary" />
      <Takeaways items={gl?.takeaways} title="What leadership needs to know" verify={gl?.verification} />
      <Analysis part="glance" ai={gl} live={live} label="Executive summary" fallback={[]} />
      <Sub n="1.2" full title="Headline numbers" note="Click any number for the records behind it" />
      <KpiGrid kpis={rv.glance.cards} base={base} P={P} />
      {rv.scorecard?.length > 0 && <Signals kpis={rv.scorecard} base={base} P={P} />}
      <Sub n="1.3" full title="Chapter by chapter" />
      <div className="epr-highlights epr-full">{rv.sections.map((s, i) => {
        const h = gl?.highlights.find((x) => x.section === s.id)?.text ?? ai?.sections[s.id]?.headline ?? s.ruleFindings[0];
        const hi = gl?.highlights.findIndex((x) => x.section === s.id) ?? -1;
        const k = s.kpis[0]; const t = k ? tone(k, B.chg(k)) : 0;
        return (
          <div key={s.id} className={clsx('epr-hl epr-rv', t > 0 ? 'good' : t < 0 ? 'bad' : 'flat')} style={{ transitionDelay: `${i * 60}ms` }} {...clickable(() => jump(s.id))}>
            <div className="epr-hl-head"><span className="n">{String(i + 2).padStart(2, '0')}</span><div className="t">{chTitle(s)} <VerdictChip v={s.verdict ?? ai?.sections[s.id]?.verdict} /></div><span className="st" title={k ? `Based on ${k.label} vs ${B.label}` : undefined}>{k ? `${k.label} ${t > 0 ? 'improving' : t < 0 ? 'slipping' : 'steady'}` : 'Steady'}</span></div>
            {k && <div className="epr-hl-k"><b>{fmtK(k.value, k.format)}</b><span>{k.label}</span><em className={t > 0 ? 'good' : t < 0 ? 'bad' : ''}>{fmtDelta(B.chg(k), k.format)} vs {B.label}</em></div>}
            {hi >= 0 ? <Ed as="p" part="glance" path={['highlights', hi, 'text']} value={h} /> : <p>{h ?? '…'}</p>}
            <span className="go">Read chapter <ArrowRight size={12} /></span>
          </div>
        );
      })}</div>
      {!!gl?.watch?.length && <div className="epr-watch epr-rv"><AlertTriangle size={15} /><div><b>Watch-outs</b><ul>{gl.watch.map((w, i) => <li key={i}><Ed part="glance" path={['watch', i]} value={w} /></li>)}</ul></div></div>}
      <ChapterNotes sec="glance" />
      <div className="epr-detail"><Sub n="1.4" title="In detail" /></div>
      <div className="epr-detail epr-grid-2">{rv.glance.charts.slice(0, 2).map((c, i) => <ChartCard key={c.id} c={c} i={i} part="glance" note={gl?.notes[c.id] ?? rv.glance.notes[c.id]} />)}</div>
      <div className="epr-detail epr-grid-2">
        {rv.glance.lists.length > 0 && <TopBottom lists={rv.glance.lists} />}
        {rv.glance.charts[2] && <ChartCard c={rv.glance.charts[2]} part="glance" note={gl?.notes[rv.glance.charts[2].id] ?? rv.glance.notes[rv.glance.charts[2].id]} />}
      </div>
      {rv.scorecard?.length > 0 && <div className="epr-detail"><Scorecard kpis={rv.scorecard} P={P} /></div>}
      <div className="epr-detail epr-grid-1">{rv.glance.tables.slice(0, 4).map((t) => <TableCard key={t.id} t={t} part="glance" note={gl?.notes[t.id] ?? rv.glance.notes[t.id]} />)}</div>
      {rv.studios && rv.studios.result.rows.length > 1 && <div className="epr-detail"><TableCard t={{ ...rv.studios, title: rv.studios.title || 'Studio comparison' }} part="glance" note={rv.studios.note} /></div>}
      <DataIntegrity rv={rv} />
      <Pins part="glance" n="1.+" />
    </section>
  );
}

/** Summary + insights block — the AI's analysis, styled as an analyst's note. */
function Analysis({ part, ai, live, label, fallback }: { part: string; ai?: { summary: string; insights: string[]; model?: string; source: string }; live: boolean; label: string; fallback: string[] }) {
  const ins = ai ? (ai.insights.length ? ai.insights : fallback) : [];
  const words = ai?.summary ? ai.summary.split(/\s+/).length : 0;
  const exec = part === 'glance';
  return (
    <div className={clsx('epr-analysis epr-rv', exec && 'exec')}>
      <div className="epr-sum">
        <aside className="epr-sum-side">
          <div className="epr-sum-mark" aria-hidden>{exec ? <Sparkles size={16} /> : <BookOpenText size={16} />}</div>
          <div className="epr-sum-label">{label}</div>
          {ai && <dl>
            <div><dt>Author</dt><dd>{AUTHOR}</dd></div>
            {words > 0 && <div><dt>Reading time</dt><dd>{Math.max(1, Math.round(words / 220))} min · {words} words</dd></div>}
            {ins.length > 0 && <div><dt>Insights</dt><dd>{ins.length} below</dd></div>}
          </dl>}
        </aside>
        <div className="epr-prose"><Prose text={ai?.summary} part={part} live={live} /></div>
      </div>
      <aside className="epr-insights">
        <div className="epr-analysis-h"><Lightbulb size={13} /><span>Key insights</span></div>
        {ai ? <List items={ins} part={part} field="insights" live={live} /> : <Shimmer lines={5} />}
      </aside>
    </div>
  );
}

/** Hero card count: a full 10-card grid (2 × 5) when there are enough metrics, else a 6-card row. */
const heroPick = (k: Kpi[]) => (k.length >= 10 ? k.slice(0, 10) : k.slice(0, 6));
function HeroSpark({ values, tone: t }: { values?: (number | null)[]; tone: number }) {
  const v = (values ?? []).filter((x): x is number => x !== null && isFinite(x)); if (v.length < 2) return <svg className="epr-hspark" />;
  // robust scale: clamp to 10th–90th percentile so one outlier doesn't flatten the trend
  const srt = [...v].sort((a, b) => a - b); const q = (p: number) => srt[Math.min(srt.length - 1, Math.max(0, Math.round(p * (srt.length - 1))))];
  const lo0 = q(0.1), hi0 = q(0.9), pad = (hi0 - lo0) * 0.25 || Math.abs(hi0) * 0.05 || 1; const lo = lo0 - pad, hi = hi0 + pad, r = hi - lo; const W = 100, H = 30;
  for (let i = 0; i < v.length; i++) v[i] = Math.min(hi, Math.max(lo, v[i]));
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * W},${H - 2 - ((x - lo) / r) * (H - 4)}`);
  const c = t > 0 ? 'var(--epr-good)' : t < 0 ? 'var(--epr-bad)' : 'var(--accent)';
  return <svg className="epr-hspark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden><polygon points={`0,${H} ${pts.join(' ')} ${W},${H}`} fill={c} opacity=".12" /><polyline points={pts.join(' ')} fill="none" stroke={c} strokeWidth="1.6" vectorEffect="non-scaling-stroke" /></svg>;
}
/** Decorative line-art motif for each chapter hero (illustration, not data). */
function HeroArt({ id }: { id: string }) {
  const g = `epr-art-${id}`;
  const motif: Record<string, ReactNode> = {
    glance: <>{[0, 30, 60, 90, 120, 150].map((r) => <ellipse key={r} cx="150" cy="110" rx="92" ry="34" transform={`rotate(${r} 150 110)`} />)}<circle cx="150" cy="110" r="10" className="f" /></>,
    sales: <>{[0, 1, 2, 3, 4].map((i) => <rect key={i} x={52 + i * 42} y={170 - (i + 1) * 26} width="26" height={(i + 1) * 26} rx="6" />)}<path d="M40 150 C 110 120, 170 90, 262 30" className="a" /><circle cx="262" cy="30" r="6" className="f" /></>,
    attendance: <>{[18, 38, 58, 78, 98].map((r) => <circle key={r} cx="150" cy="110" r={r} className="p" style={{ animationDelay: `${r * 18}ms` }} />)}<circle cx="150" cy="110" r="7" className="f" /></>,
    funnel: <>{[0, 1, 2, 3, 4].map((i) => <ellipse key={i} cx="150" cy={30 + i * 38} rx={110 - i * 22} ry={14 - i * 2} />)}<path d="M150 182 L150 210" className="a" /><circle cx="150" cy="212" r="5" className="f" /></>,
    classes: <>{Array.from({ length: 28 }, (_, i) => <rect key={i} x={46 + (i % 7) * 31} y={34 + Math.floor(i / 7) * 40} width="22" height="26" rx="6" className={[3, 9, 12, 17, 22, 26].includes(i) ? 'f' : ''} />)}</>,
    trainers: <>{[0, 1, 2].map((i) => <g key={i} transform={`translate(${70 + i * 80} ${i === 1 ? 20 : 40})`}><circle cx="0" cy="30" r="18" /><path d="M-34 140 C -34 80, 34 80, 34 140" /></g>)}<path d="M40 190 H 260" className="a" /></>,
    formats: <><circle cx="115" cy="90" r="58" /><circle cx="185" cy="90" r="58" /><circle cx="150" cy="148" r="58" /><circle cx="150" cy="110" r="6" className="f" /></>,
    churn: <><path d="M80 110 A 70 70 0 1 1 150 180" className="a" /><path d="M150 180 l -14 -10 M150 180 l -12 12" className="a" /><circle cx="150" cy="110" r="38" /><circle cx="150" cy="110" r="6" className="f" /></>,
    closing: <><path d="M60 180 L 150 40 L 240 180 Z" /><path d="M105 110 H 195" /><path d="M150 40 V 12" className="a" /><path d="M150 12 h 34 l -8 9 l 8 9 h -34" className="f" /></>,
  };
  return (
    <svg className="epr-hero-art" viewBox="0 0 300 220" aria-hidden>
      <defs><linearGradient id={g} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="var(--accent)" /><stop offset="1" stopColor="var(--accent-2)" /></linearGradient></defs>
      <g stroke={`url(#${g})`} fill="none" strokeWidth="1.6" style={{ ['--art' as string]: `url(#${g})` }}>{motif[id] ?? motif.glance}</g>
    </svg>
  );
}
/** Chapter opener: every chapter starts with a hero — number, title, intro, the headline and its three key numbers. */
function SectionHead({ n, total, kicker, title, lead, right, part, headline, stats = [], vid }: { n: number; total: number; kicker: string; title: string; lead: string; right?: ReactNode; part?: string; headline?: ReactNode; stats?: Kpi[]; vid?: string }) {
  const d = useRD(); const B = useChg();
  return (
    <header className="epr-hero"><div className="epr-hero-bg" aria-hidden /><HeroArt id={vid ?? 'closing'} />
      <div className="epr-hero-top">
        <span className="epr-hero-ch">Chapter {String(n).padStart(2, '0')}<i>/ {String(total).padStart(2, '0')}</i></span>
        <span className="epr-hero-kick">{kicker}</span>
        <NarrIcon sec={vid ?? 'closing'} />
        {vid === 'glance' && <><VideoExplainer part="glance" title={title} /><MediaButton /><NarrationPlayer /></>}
        {right}
      </div>
      <div className="epr-hero-body">
        <div className="epr-hero-n" aria-hidden>{String(n).padStart(2, '0')}</div>
        <div className="min-w-0">
          {part ? <Ed as="h2" part={part} path={['title']} value={title} /> : <h2>{title}</h2>}
          {part ? <Ed as="p" className="epr-hero-lead" part={part} path={['lead']} value={lead} /> : <p className="epr-hero-lead">{lead}</p>}
        </div>
      </div>
      {headline && <div className="epr-hero-quote">{headline}</div>}
      {stats.length > 0 && (() => { const list = heroPick(stats); return <div className="epr-hero-stats" style={{ ['--hc' as string]: list.length >= 10 ? 5 : Math.min(6, list.length) }}>{list.map((k) => { const t = tone(k, B.chg(k)); return (
        <div key={k.id} {...clickable(d ? () => d.kpi(k) : undefined)}><span>{k.label}</span><b>{fmtK(k.value, k.format)}</b><em className={t > 0 ? 'good' : t < 0 ? 'bad' : ''}>{fmtDelta(B.chg(k), k.format)} <i>vs {B.label}</i></em><HeroSpark values={k.series} tone={t} /></div>
      ); })}</div>; })()}
    </header>
  );
}
/** Numbered sub-heading inside a chapter (2.1, 2.2 …) — gives every chapter the same reading structure. */
const Sub = ({ n, title, note, full }: { n: string; title: string; note?: string; full?: boolean }) => <div className={clsx('epr-sub epr-rv', full && 'epr-full')}><span>{n}</span><h3>{title}</h3>{note && <em>{note}</em>}</div>;
function PartActions({ ai, busy, canAi, onRewrite }: { ai?: { source: string; model?: string; edited?: boolean }; busy: boolean; canAi: boolean; onRewrite: () => void }) {
  return (
    <div className="epr-sh-act no-print">
      {ai?.edited && <span className="epr-aitag">Edited</span>}
      <AiTag ai={ai} loading={busy} />
      {canAi && ai && !busy && <button className="epr-rewrite" onClick={() => { if (confirm('Rewrite the commentary for this part? The current text (including edits) will be replaced.')) onRewrite(); }} title="Rewrite this part's commentary"><RefreshCw size={12} />Rewrite</button>}
    </div>
  );
}

function ReviewSectionView({ req, n, total, s, ai, live, busy, base, P, canAi, onRewrite }: { req?: Review['request']; n: number; total: number; s: Section; ai?: SectionAI; live: boolean; busy: boolean; base: Base; P: ReportPeriod; canAi: boolean; onRewrite: () => void }) {
  const note = (id: string) => ai?.notes?.[id] ?? s.notes[id];
  const d = useRD(); const ed = useEdit(); const B = useChg();
  const hasFeature = !!(s.discounts || s.index || s.funnels?.length || s.spotlight?.length || s.formats?.length || (s.heatmap && s.heatmap.rows.length));
  return (
    <section id={`epr-${s.id}`} data-spy className="epr-sec epr-build-in">
      <SectionHead n={n} total={total} kicker={({ sales: 'Revenue', attendance: 'Attendance', funnel: 'Acquisition', classes: 'Schedule', trainers: 'People', formats: 'Portfolio', churn: 'Retention' } as Record<string, string>)[s.id] ?? 'Chapter'} title={chTitle(s)} lead={ai?.lead ?? s.lead} part={ai ? s.id : undefined} right={<PartActions ai={ai} busy={busy} canAi={canAi} onRewrite={onRewrite} />} stats={s.kpis} vid={s.id}
        headline={ai ? (live && !ed?.on ? <p><Words text={ai.headline} live /></p> : <Ed as="p" part={s.id} path={['headline']} value={ai.headline} />) : undefined} />

      <Sub n={`${n}.1`} title="Analysis" />
      <div className="epr-verdict-row epr-rv"><VerdictChip v={s.verdict ?? ai?.verdict} />{(s.verdict ?? ai?.verdict) && <span>{(s.verdict ?? ai?.verdict)!.why}</span>}</div>
      <Takeaways items={ai?.takeaways?.length ? ai.takeaways : s.takeaways?.map((t) => t.text)} verify={ai?.verification} />
      <Analysis part={s.id} ai={ai} live={live} label="Chapter summary" fallback={s.ruleFindings.slice(0, 3)} />
      <Sub n={`${n}.2`} full title="The numbers" note="Click any number for the records behind it" />
      <KpiGrid kpis={s.kpis} base={base} P={P} />
      {s.id === 'classes' && req && <div className="epr-full epr-classx no-print"><Sub n={`${n}.2b`} title="Class performance explorer" note="Rank every class by any grouping, criterion and filter — live" /><ClassExplorer start={req.start} end={req.end} locations={req.locations} /></div>}
      {(hasFeature || s.charts.length > 0 || s.tables.length > 0) && <div className="epr-detail"><Sub n={`${n}.3`} title="In detail" /></div>}

      {hasFeature && <div className="epr-detail epr-feature">
        {s.discounts && <Discounts d={s.discounts} />}
        {s.index && (
          <div className="epr-index epr-rv">
            <Gauge v={s.index.value} />
            <div className="min-w-0 flex-1"><div className="epr-sh-k">Attendance health index</div>
              {s.index.parts.map((p) => <div key={p.label} className="epr-index-r"><span>{p.label}<em>weight {Math.round(p.weight * 100)}%</em></span><div className="bar"><i style={{ width: `${(p.value ?? 0) * 100}%` }} /></div><b>{fmt(p.value, 'percent')}</b></div>)}
              <p className="epr-small">{s.index.note}</p>
            </div>
          </div>
        )}
        {s.funnels?.length ? <div className="epr-grid-2">{s.funnels.map((f) => <Funnel key={f.title} f={f} />)}</div> : null}
        {s.spotlight?.length ? <div className="epr-spot">{s.spotlight.map((t, i) => (
          <div key={t.name} className={clsx('epr-spot-c epr-rv', `r${i + 1}`)} style={{ transitionDelay: `${i * 80}ms` }} {...clickable(d ? () => d.slice('class_average', [{ dimension: 'teacher', op: 'in', values: [t.name] }], [t.name], t.avg) : undefined)}><div className="md"><Trophy size={14} />#{i + 1}</div><div className="epr-spot-who"><TrainerAvatar name={t.name} size={44} /><b>{t.name}</b></div>
            <div className="st"><span><i>{fmt(t.avg, 'decimal')}</i>class avg</span><span><i>{fmt(t.fill, 'percent')}</i>fill</span><span><i>{t.classes}</i>classes</span><span><i>{fmt(t.checkins, 'number')}</i>check-ins</span></div></div>
        ))}</div> : null}
        {s.formats?.length ? <div className="epr-formats">{s.formats.map((f, fi) => (
          <div key={f.format} className="epr-fmt epr-rv" style={{ transitionDelay: `${fi * 80}ms` }}><h4>{f.format}</h4>
            <table><tbody>{f.kpis.map((k) => { const t = tone(k, B.chg(k)); return <tr key={k.id} {...clickable(d ? () => d.kpi(k, [{ dimension: 'format', op: 'in', values: [f.format] }], [f.format]) : undefined)}><td>{k.label}</td><td className="v">{fmtK(k.value, k.format)}</td><td className={clsx('c', t > 0 ? 'good' : t < 0 ? 'bad' : '')}>{fmtDelta(B.chg(k), k.format)}</td></tr>; })}</tbody></table></div>
        ))}</div> : null}
        {s.heatmap && s.heatmap.rows.length > 0 && <Heat hm={s.heatmap} />}
      </div>}

      {s.charts.length > 0 && <div className={clsx('epr-detail', s.charts.length === 1 ? 'epr-grid-1' : 'epr-grid-2')}>{s.charts.map((c, i) => <ChartCard key={c.id} c={c} i={i} part={s.id} note={note(c.id)} loading={busy} />)}</div>}
      {s.tables.length > 0 && <div className="epr-detail epr-grid-1">{s.tables.map((t) => <TableCard key={t.id} t={t} part={s.id} note={note(t.id)} loading={busy} />)}</div>}

      <Pins part={s.id} n={`${n}.+`} />
      <ChapterNotes sec={s.id} />
      <Sub n={`${n}.${hasFeature || s.charts.length || s.tables.length ? 4 : 3}`} title="Findings & actions" />
      <div className="epr-close">
        <div className="epr-close-col epr-rv"><div className="epr-analysis-h"><Flag size={13} /><span>Key findings</span></div>{ai ? <ol className="epr-find">{ai.findings.map((x, i) => <li key={i}><span>{String(i + 1).padStart(2, '0')}</span><Ed as="p" part={s.id} path={['findings', i]} value={x} /></li>)}</ol> : <Shimmer lines={5} />}</div>
        <div className="epr-close-col epr-rv"><div className="epr-analysis-h"><Target size={13} /><span>Recommended actions</span></div>{ai ? (ai.recommendations.length ? <Recs recs={ai.recommendations} part={s.id} /> : s.ruleActions?.length ? <Recs recs={s.ruleActions} part={s.id} /> : <p className="epr-small">No metric in this area is weak on two or more baselines, so no corrective action is flagged.</p>) : <Shimmer lines={5} />}</div>
      </div>
    </section>
  );
}

type PlanRec = Rec & { sid: string; chapter: string };
function ActionCard({ r, n, jump, compact }: { r: PlanRec; n: number; jump: (id: string) => void; compact?: boolean }) {
  const [more, setMore] = useState(false);
  return (
    <article className={clsx('epr-ac epr-rv', r.priority, compact && 'compact')}>
      <div className="epr-ac-top"><span className="n">{String(n).padStart(2, '0')}</span>{!compact && <span className="own">{r.owner}</span>}<span className="w">{r.timeline || WHEN[r.priority]}</span></div>
      <h4>{r.title}</h4>
      <p className={clsx(!more && 'clamp')} onClick={() => setMore((m) => !m)}>{r.detail}</p>
      {(r.kpi || r.impact) && <dl>{r.kpi && <div><dt>Measure</dt><dd>{r.kpi}</dd></div>}{r.impact && <div><dt>Impact</dt><dd>{r.impact}</dd></div>}</dl>}
      <button className="epr-ac-ch" onClick={() => jump(r.sid)}>{r.chapter}<ArrowRight size={11} /></button>
    </article>
  );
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
  const kpis = all.slice(0, 12);
  const delta = (k: Kpi, c: number | null) => <span className={clsx('xb-d', tone(k, c) > 0 ? 'good' : tone(k, c) < 0 ? 'bad' : 'flat')}>{c === null ? '—' : <>{c > 0 ? <ArrowUpRight size={11} /> : c < 0 ? <ArrowDownRight size={11} /> : null}{fmtDelta(c, k.format)}</>}</span>;
  // movers: biggest moves in the right / wrong direction vs the previous period (metrics with a known direction)
  const dir = all.filter((k) => k.chg !== null && k.higherIsBetter !== undefined && isFinite(k.chg));
  const gains = dir.filter((k) => tone(k, k.chg) > 0).sort((a, b) => Math.abs(b.chg!) - Math.abs(a.chg!)).slice(0, 4);
  const drops = dir.filter((k) => tone(k, k.chg) < 0).sort((a, b) => Math.abs(b.chg!) - Math.abs(a.chg!)).slice(0, 4);
  // sustained trends: three consecutive periods moving the wrong / right way
  const trend = (k: Kpi) => { const v = (k.series ?? []).filter((x): x is number => x !== null).slice(-3); if (v.length < 3) return 0; const up = v[2] > v[1] && v[1] > v[0], dn = v[2] < v[1] && v[1] < v[0]; return up ? (k.higherIsBetter ? 1 : -1) : dn ? (k.higherIsBetter ? -1 : 1) : 0; };
  const slipping = dir.filter((k) => !k.unsettled && trend(k) < 0).slice(0, 5);
  const rows = rv.sections.map((s) => {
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
const WHEN: Record<Rec['priority'], string> = { high: 'Next 2 weeks', medium: 'Within 30 days', low: 'This quarter' };
function Closing({ rv, ai, P, jump }: { rv: Review; ai?: AI; P: ReportPeriod; jump: (id: string) => void }) {
  const [owner, setOwner] = useState<string>('all');
  const recs = rv.sections.flatMap((s) => (ai?.sections[s.id]?.recommendations ?? []).map((r) => ({ ...r, owner: normaliseOwner(r.owner), sid: s.id, chapter: chTitle(s) })));
  const order = { high: 0, medium: 1, low: 2 } as const;
  recs.sort((a, b) => order[a.priority] - order[b.priority]);
  const owners = ROLES.filter((x) => recs.some((r) => r.owner === x));
  const [view, setView] = useState<'time' | 'owner'>('time');
  const shown = owner === 'all' ? recs : recs.filter((r) => r.owner === owner);
  const n = rv.sections.length + 2;
  return (
    <section id="epr-closing" data-spy className="epr-sec epr-build-in">
      <SectionHead n={n} total={n} kicker="Conclusions" title={CLOSING_TITLE} lead={`What ${P.label} tells us, and what we do next — every recommended action from the review, with an owner and a timeline.`} />
      <Sub n={`${n}.1`} title="Main findings" />
      <ol className="epr-concl">{rv.sections.map((s, i) => {
        const h = ai?.sections[s.id]?.headline ?? ai?.glance?.highlights.find((x) => x.section === s.id)?.text ?? s.ruleFindings[0];
        return <li key={s.id} className="epr-rv" {...clickable(() => jump(s.id))}><span>{String(i + 2).padStart(2, '0')}</span><b>{chTitle(s)}</b><p>{h}</p></li>;
      })}</ol>
      {!!ai?.glance?.watch?.length && <div className="epr-watch epr-rv"><AlertTriangle size={15} /><div><b>Watch-outs</b><ul>{ai.glance.watch.map((w, i) => <li key={i}>{w}</li>)}</ul></div></div>}
      <ChapterNotes sec="closing" />
      <Pins part="closing" n={`${n}.+`} />
      <Sub n={`${n}.2`} title="Action plan" note={`${recs.length} actions · ${recs.filter((r) => r.priority === 'high').length} high priority`} />
      <div className="epr-ap-sum">
        {(['high', 'medium', 'low'] as const).map((p) => <div key={p} className={clsx('epr-ap-stat', p)}><b>{recs.filter((r) => r.priority === p).length}</b><span>{p} priority</span><em>{WHEN[p]}</em></div>)}
        <div className="epr-ap-stat own"><b>{owners.length}</b><span>owners</span><em>{owners.slice(0, 3).join(' · ')}{owners.length > 3 ? ' …' : ''}</em></div>
      </div>
      <div className="epr-ap-ctrl">
        <div className="epr-seg sm"><button className={clsx(view === 'time' && 'on')} onClick={() => setView('time')}>By timeline</button><button className={clsx(view === 'owner' && 'on')} onClick={() => setView('owner')}>By owner</button></div>
        {owners.length > 1 && <div className="epr-ap-chips">{['all', ...owners].map((o) => <button key={o} className={clsx(owner === o && 'on')} onClick={() => setOwner(o)}>{o === 'all' ? 'All owners' : o}<i>{o === 'all' ? recs.length : recs.filter((r) => r.owner === o).length}</i></button>)}</div>}
      </div>
      {view === 'time' ? (
        <div className="epr-ap-board">{(['high', 'medium', 'low'] as const).map((p) => { const col = shown.filter((r) => r.priority === p); return (
          <div key={p} className={clsx('epr-ap-col', p)}>
            <div className="epr-ap-col-h"><span className={clsx('epr-pri', p)}>{p}</span><b>{WHEN[p]}</b><i>{col.length}</i></div>
            {col.length ? col.map((r) => <ActionCard key={`${r.sid}-${r.title}`} r={r} n={recs.indexOf(r) + 1} jump={jump} />) : <p className="epr-small">Nothing at this priority.</p>}
          </div>
        ); })}</div>
      ) : (
        <div className="epr-ap-owners">{owners.filter((o) => owner === 'all' || owner === o).map((o) => (
          <div key={o} className="epr-ap-own">
            <div className="epr-ap-own-h"><span className="av">{o.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase()}</span><b>{o}</b><i>{recs.filter((r) => r.owner === o).length} actions</i></div>
            <div className="epr-ap-own-l">{recs.filter((r) => r.owner === o).map((r) => <ActionCard key={`${r.sid}-${r.title}`} r={r} n={recs.indexOf(r) + 1} jump={jump} compact />)}</div>
          </div>
        ))}</div>
      )}
    </section>
  );
}

/* ── appendix: every metric used in the review, what it means and how it is calculated (collapsed by default) ── */
function Definitions({ defs }: { defs: Def[] }) {
  const [q, setQ] = useState('');
  const shown = defs.filter((d) => !q || `${d.label} ${d.description} ${d.dataset}`.toLowerCase().includes(q.toLowerCase()));
  const groups = [...new Set(shown.map((d) => d.dataset))];
  return (
    <details className="epr-defs" id="epr-definitions">
      <summary><span className="k">Appendix</span><b>Metric definitions & calculations</b><em>{defs.length} metrics used in this review</em><ChevronDown size={16} /></summary>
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
    </details>
  );
}

