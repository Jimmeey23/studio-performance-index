/** Inline editing of a performance review (admins): editable text, lists, actions, and blocks an admin adds. */
import { createContext, useContext, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { move, newId, type CustomBlock, type Layout } from '../../lib/reviewLayout';
import { ROLES, normaliseOwner } from '../../lib/roles';

export type Rec = { title: string; detail: string; owner: string; priority: 'high' | 'medium' | 'low'; timeline?: string; kpi?: string; impact?: string };
export type Path = (string | number)[];
/** `set` writes one value of a part, `layout` changes what the part shows. Parts: 'glance', 'doc' or a section id. */
export type EditApi = { on: boolean; set: (part: string, path: Path, value: unknown) => void; layout: (part: string, fn: (l: Layout) => Layout) => void };
export const REdit = createContext<EditApi | null>(null);
export const useEdit = () => { const e = useContext(REdit); return e?.on ? e : null; };

type EdProps = { value?: string; as?: 'span' | 'p' | 'div' | 'h1' | 'h2' | 'h3' | 'b'; className?: string; placeholder?: string } & ({ part: string; path: Path } | { save: (v: string) => void });
export function Ed({ value, as: Tag = 'span', className, placeholder, ...to }: EdProps) {
  const e = useEdit();
  if (!e) return <Tag className={className}>{value}</Tag>;
  return <Tag key={value} className={clsx(className, 'epr-ed')} data-ph={placeholder ?? 'Write…'} role="textbox" aria-label={placeholder ?? 'Edit text'} tabIndex={0} contentEditable suppressContentEditableWarning spellCheck
    onClick={(ev: React.MouseEvent) => ev.stopPropagation()}
    onKeyDown={(ev: React.KeyboardEvent) => { ev.stopPropagation(); if (ev.key === 'Escape') (ev.currentTarget as HTMLElement).blur(); }}
    onBlur={(ev: React.FocusEvent<HTMLElement>) => { const v = ev.currentTarget.innerText.replace(/\u00a0/g, ' ').trim(); if (v === (value ?? '').trim()) return; if ('save' in to) to.save(v); else e.set(to.part, to.path, v); }}>{value}</Tag>;
}

/** Move and remove buttons for one element. Nothing renders outside edit mode. */
export function Tools({ what, onRemove, onMove, first, last, children }: { what: string; onRemove?: () => void; onMove?: (d: number) => void; first?: boolean; last?: boolean; children?: ReactNode }) {
  if (!useEdit()) return null;
  const b = (label: string, I: typeof X, fn: () => void, off = false) => <button type="button" disabled={off} aria-label={`${label} ${what}`} title={`${label} ${what}`} onClick={(ev) => { ev.stopPropagation(); fn(); }}><I size={13} /></button>;
  return <span className="pr-tl no-print">{children}{onMove && <>{b('Move up', ArrowUp, () => onMove(-1), first)}{b('Move down', ArrowDown, () => onMove(1), last)}</>}{onRemove && b('Remove', X, onRemove)}</span>;
}
export type AddOption = { group: string; label: string; run: () => void };
export function AddMenu({ label, options }: { label: string; options: AddOption[] }) {
  const [open, setOpen] = useState(false);
  if (!useEdit() || !options.length) return null;
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <div className="pr-add no-print" onKeyDown={(ev) => { if (ev.key === 'Escape') setOpen(false); }}>
      <button type="button" className="pr-addb" aria-expanded={open} onClick={() => setOpen((x) => !x)}><Plus size={14} />{label}</button>
      {open && <div className="pr-addm">{groups.map((g) => <div key={g}><em>{g}</em>{options.filter((o) => o.group === g).map((o, i) => <button type="button" key={i} onClick={() => { o.run(); setOpen(false); }}>{o.label}</button>)}</div>)}</div>}
    </div>
  );
}

export function EditList({ items, part, field, what }: { items: string[]; part: string; field: string; what: string }) {
  const e = useEdit(); if (!e) return null;
  const save = (x: string[]) => e.set(part, [field], x);
  return <>
    <ul className="pr-points">{items.map((x, i) => <li key={i} className="pr-el"><Ed as="p" value={x} placeholder={`Write a ${what}`} save={(v) => save(items.map((y, j) => (j === i ? v : y)))} />
      <Tools what={what} first={!i} last={i === items.length - 1} onMove={(d) => save(move(items, i, d))} onRemove={() => save(items.filter((_, j) => j !== i))} /></li>)}</ul>
    <button type="button" className="pr-addb no-print" onClick={() => save([...items, ''])}><Plus size={14} />Add {what}</button>
  </>;
}

export const WHEN: Record<Rec['priority'], string> = { high: 'Next 2 weeks', medium: 'Within 30 days', low: 'This quarter' };
/** Actions in full: what, why, who, by when and how success is measured. */
export function Recs({ recs, part }: { recs: Rec[]; part: string }) {
  const e = useEdit(); const save = (x: Rec[]) => e?.set(part, ['recommendations'], x);
  const one = (i: number, p: Partial<Rec>) => save(recs.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return <>
    <ol className="pr-acts">{recs.map((r, i) => (
      <li key={i} className={clsx('open pr-el', r.priority)}>
        <div className="hd"><Ed as="div" className="t" value={r.title} placeholder="What to do" save={(v) => one(i, { title: v })} /></div>
        <div className="bd">
          {(r.detail || e) && <Ed as="p" value={r.detail} placeholder="How, where and why" save={(v) => one(i, { detail: v })} />}
          <dl>
            <div><dt>Owner</dt><dd>{e ? <select value={normaliseOwner(r.owner)} aria-label="Owner" onChange={(ev) => one(i, { owner: ev.target.value })}>{ROLES.map((x) => <option key={x}>{x}</option>)}</select> : normaliseOwner(r.owner)}</dd></div>
            <div><dt>By</dt><dd><Ed value={r.timeline || WHEN[r.priority]} placeholder="Deadline" save={(v) => one(i, { timeline: v })} />{' '}
              {e ? <select value={r.priority} aria-label="Priority" onChange={(ev) => one(i, { priority: ev.target.value as Rec['priority'] })}><option value="high">High priority</option><option value="medium">Medium priority</option><option value="low">Low priority</option></select> : <span className={clsx('pr-pri', r.priority)}>{r.priority} priority</span>}</dd></div>
            {(r.kpi || e) && <div><dt>Measure</dt><dd><Ed value={r.kpi} placeholder="How success is measured" save={(v) => one(i, { kpi: v })} /></dd></div>}
            {(r.impact || e) && <div><dt>Impact</dt><dd><Ed value={r.impact} placeholder="Expected effect" save={(v) => one(i, { impact: v })} /></dd></div>}
          </dl>
        </div>
        <Tools what="action" first={!i} last={i === recs.length - 1} onMove={(d) => save(move(recs, i, d))} onRemove={() => save(recs.filter((_, j) => j !== i))} />
      </li>))}</ol>
    {e && <button type="button" className="pr-addb no-print" onClick={() => save([...recs, { title: '', detail: '', owner: 'OPS HEAD', priority: 'medium', timeline: '', kpi: '', impact: '' }])}><Plus size={14} />Add action</button>}
  </>;
}

/* ── blocks an admin adds ── */
const swap = (l: Layout, id: string, b: CustomBlock | null): Layout => ({ ...l, blocks: (l.blocks ?? []).flatMap((x) => (x.id === id ? (b ? [b] : []) : [x])) });
export const addBlock = (l: Layout, b: CustomBlock): Layout => ({ ...l, blocks: [...(l.blocks ?? []), b] });
export const blank = { text: (): CustomBlock => ({ id: newId('b'), kind: 'text', title: '', text: '' }), metric: (): CustomBlock => ({ id: newId('b'), kind: 'metric', label: '', value: '', note: '' }),
  table: (): CustomBlock => ({ id: newId('b'), kind: 'table', title: '', cols: ['Item', 'Value'], rows: [['', ''], ['', '']] }) };

export function CustomMetric({ b, part }: { b: Extract<CustomBlock, { kind: 'metric' }>; part: string }) {
  const e = useEdit(); const set = (p: Partial<typeof b>) => e?.layout(part, (l) => swap(l, b.id, { ...b, ...p }));
  return <div className="epr-kpi kpi-card pr-el"><div className="kpi-top"><Ed className="kpi-label epr-kpi-l" value={b.label} placeholder="Metric name" save={(v) => set({ label: v })} /></div>
    <Ed as="div" className="kpi-value" value={b.value} placeholder="Value" save={(v) => set({ value: v })} /><div className="kpi-cmp"><Ed value={b.note} placeholder="Comparison or note" save={(v) => set({ note: v })} /></div>
    <Tools what="metric card" onRemove={() => e?.layout(part, (l) => swap(l, b.id, null))} /></div>;
}
export function CustomBlocks({ part, layout }: { part: string; layout?: Layout }) {
  const e = useEdit(); const all = layout?.blocks ?? []; const mine = all.filter((b) => b.kind !== 'metric'); if (!mine.length) return null;
  const go = (i: number, d: number) => e?.layout(part, (l) => { const order = move((l.blocks ?? []).filter((x) => x.kind !== 'metric'), i, d); return { ...l, blocks: [...(l.blocks ?? []).filter((x) => x.kind === 'metric'), ...order] }; });
  return <>{mine.map((b, i) => {
    const set = (p: Partial<CustomBlock>) => e?.layout(part, (l) => swap(l, b.id, { ...b, ...p } as CustomBlock));
    return (
      <div key={b.id} className="pr-block pr-el">
        {(b.title || e) && <div className="pr-head"><Ed as="h3" value={b.title} placeholder="Heading" save={(v) => set({ title: v })} /></div>}
        {b.kind === 'text' ? (e ? <Ed as="div" className="epr-prose-ed" value={b.text} placeholder="Text" save={(v) => set({ text: v })} /> : <div className="epr-prose">{b.text.split(/\n\s*\n/).map((p, j) => <p key={j} style={{ whiteSpace: 'pre-line' }}>{p}</p>)}</div>)
          : <EditTable b={b} set={set} />}
        <Tools what="block" first={!i} last={i === mine.length - 1} onMove={(d) => go(i, d)} onRemove={() => e?.layout(part, (l) => swap(l, b.id, null))} />
      </div>);
  })}</>;
}
function EditTable({ b, set }: { b: Extract<CustomBlock, { kind: 'table' }>; set: (p: Partial<Extract<CustomBlock, { kind: 'table' }>>) => void }) {
  const e = useEdit();
  return <>
    <div className="epr-table"><table className="pr-ctab"><thead><tr>{b.cols.map((c, j) => <th key={j}><Ed value={c} placeholder="Column" save={(v) => set({ cols: b.cols.map((x, k) => (k === j ? v : x)) })} />
      {e && b.cols.length > 1 && <button type="button" className="no-print" aria-label={`Remove column ${c}`} title="Remove column" onClick={() => set({ cols: b.cols.filter((_, k) => k !== j), rows: b.rows.map((r) => r.filter((_, k) => k !== j)) })}><X size={12} /></button>}</th>)}{e && <th className="no-print" />}</tr></thead>
      <tbody>{b.rows.map((r, i) => <tr key={i}>{b.cols.map((_, j) => <td key={j}><Ed value={r[j] ?? ''} placeholder="–" save={(v) => set({ rows: b.rows.map((x, k) => (k === i ? b.cols.map((__, m) => (m === j ? v : x[m] ?? '')) : x)) })} /></td>)}
        {e && <td className="no-print"><button type="button" aria-label={`Remove row ${i + 1}`} title="Remove row" onClick={() => set({ rows: b.rows.filter((_, k) => k !== i) })}><X size={12} /></button></td>}</tr>)}</tbody></table></div>
    {e && <div className="pr-addrow no-print"><button type="button" className="pr-addb" onClick={() => set({ rows: [...b.rows, b.cols.map(() => '')] })}><Plus size={14} />Add row</button><button type="button" className="pr-addb" onClick={() => set({ cols: [...b.cols, 'New column'], rows: b.rows.map((r) => [...r, '']) })}><Plus size={14} />Add column</button></div>}
  </>;
}
