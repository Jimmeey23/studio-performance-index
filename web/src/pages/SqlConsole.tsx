import { useEffect, useMemo, useState } from 'react';
import clsx from 'clsx';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, Download, Loader2, Play, Save, Search, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { api } from '../lib/api';
import type { Result } from '../lib/types';
import { Button, Card, PageHeader } from '../components/ui';
import { DataTable } from '../components/blocks/DataTable';

type Table = { name: string; columns: { name: string; type: string }[] };
type HelperTurn = { role: 'user' | 'assistant'; text: string; sql?: string; title?: string; assumptions?: string[]; tested?: boolean; error?: string };
type HelperOut = { sql: string; title: string; explanation: string; assumptions: string[]; tested: boolean; error?: string };
const IDEAS = ['New clients by studio and month for the last 6 months, with conversion % and average LTV, plus totals', 'Top 20 trainers by attended visits last quarter with average class fill', 'Revenue by product category and studio for this financial year, with share of total'];
type SavedQuery = { id: string; title: string; sql: string; saved_at: string };

const STORE = 'p57:sql-console:saved';
const DRAFT = 'p57:sql-console:draft';
const loadSaved = (): SavedQuery[] => { try { return JSON.parse(localStorage.getItem(STORE) ?? '[]'); } catch { return []; } };
const EXAMPLE = `-- Read-only DuckDB SQL over curated models (fct_*, dim_*, stg_*). Max 1,000 rows.
select location, count(*) as sales, round(sum(gross_amount), 0) as revenue
from fct_sales
group by grouping sets ((location), ())
order by revenue desc`;

function downloadCsv(r: Result, title: string) {
  const esc = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const csv = [r.columns.map((c) => esc(c.label)).join(','), ...r.rows.map((row) => r.columns.map((c) => esc(row[c.key])).join(','))].join('\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
  a.download = `${title.replace(/[^\w\- ]+/g, '').slice(0, 60) || 'query'}.csv`;
  a.click(); URL.revokeObjectURL(a.href);
}

export default function SqlConsole() {
  const [sql, setSql] = useState(() => localStorage.getItem(DRAFT) ?? EXAMPLE);
  const [title, setTitle] = useState('');
  const [result, setResult] = useState<(Result & { ms?: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tables, setTables] = useState<Table[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [filter, setFilter] = useState('');
  const [saved, setSaved] = useState<SavedQuery[]>(loadSaved);
  const [ask, setAsk] = useState('');
  const [turns, setTurns] = useState<HelperTurn[]>([]);
  const [thinking, setThinking] = useState(false);
  const generate = async (text = ask) => {
    const request = text.trim();
    if (!request || thinking) return;
    setThinking(true); setAsk('');
    const history = turns.map((t) => ({ role: t.role, text: t.text, sql: t.sql }));
    setTurns((t) => [...t, { role: 'user', text: request }]);
    try {
      const out = await api<HelperOut>('/api/sql/assist', { method: 'POST', json: { request, currentSql: turns.length ? sql : undefined, history } });
      setTurns((t) => [...t, { role: 'assistant', text: out.explanation, sql: out.sql, title: out.title, assumptions: out.assumptions, tested: out.tested, error: out.error }]);
      setSql(out.sql); setTitle(out.title);
      if (out.tested) {
        setBusy(true); setError(null);
        try { setResult(await api<Result & { ms?: number }>('/api/sql', { method: 'POST', json: { sql: out.sql, title: out.title } })); } catch (e) { setError((e as Error).message); setResult(null); } finally { setBusy(false); }
      }
    } catch (e) { setTurns((t) => [...t, { role: 'assistant', text: '', error: (e as Error).message }]); }
    finally { setThinking(false); }
  };

  useEffect(() => { api<Table[]>('/api/sql/schema').then(setTables).catch(() => setTables([])); }, []);
  useEffect(() => { localStorage.setItem(DRAFT, sql); }, [sql]);
  const persist = (list: SavedQuery[]) => { setSaved(list); localStorage.setItem(STORE, JSON.stringify(list)); };

  const run = async () => {
    if (busy) return;
    setBusy(true); setError(null);
    try { setResult(await api<Result & { ms?: number }>('/api/sql', { method: 'POST', json: { sql, title } })); }
    catch (e) { setError((e as Error).message); setResult(null); }
    finally { setBusy(false); }
  };
  const save = () => {
    const name = title.trim() || prompt('Name this query') || '';
    if (!name.trim()) return;
    setTitle(name);
    const existing = saved.find((q) => q.title === name);
    const item = { id: existing?.id ?? crypto.randomUUID(), title: name, sql, saved_at: new Date().toISOString() };
    persist([item, ...saved.filter((q) => q.id !== item.id)]);
  };
  const shown = useMemo(() => (tables ?? []).filter((t) => !filter || t.name.includes(filter.toLowerCase()) || t.columns.some((c) => c.name.includes(filter.toLowerCase()))), [tables, filter]);

  return (
    <div>
      <PageHeader title="SQL console" subtitle="Describe a table to the SQL helper or write your own read-only queries over the curated warehouse models to build custom tables. Only SELECT / WITH, one statement, fct_* / dim_* / stg_* tables." />
      <div className="grid gap-5 lg:grid-cols-[260px_1fr]">
        <div className="space-y-5">
          <Card className="p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Tables</div>
            <div className="relative mb-2">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-3" />
              <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Find table or column" className="h-8 w-full rounded-lg border border-line bg-surface pl-8 pr-2 text-xs outline-none focus:border-accent" />
            </div>
            {!tables ? <div className="shimmer h-40 rounded-lg" /> : !shown.length ? <div className="p-2 text-xs text-ink-3">No tables loaded. Sync data first.</div> : (
              <div className="max-h-[420px] overflow-y-auto">
                {shown.map((t) => (
                  <div key={t.name}>
                    <button onClick={() => setOpen(open === t.name ? null : t.name)} className="flex w-full items-center gap-1 rounded px-1.5 py-1 text-left font-mono text-xs hover:bg-[var(--hover,rgba(0,0,0,0.04))]">
                      {open === t.name ? <ChevronDown size={12} /> : <ChevronRight size={12} />}{t.name}
                    </button>
                    {open === t.name && (
                      <div className="mb-1 ml-5 space-y-0.5">
                        {t.columns.map((c) => (
                          <button key={c.name} title="Insert column name" onClick={() => setSql((s) => s + (/\s$/.test(s) ? '' : ' ') + c.name)} className="flex w-full justify-between gap-2 font-mono text-[11px] text-ink-2 hover:text-accent">
                            <span className="truncate">{c.name}</span><span className="shrink-0 text-ink-3">{c.type.toLowerCase()}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Card className="p-3">
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Saved queries</div>
            {!saved.length ? <div className="p-1 text-xs text-ink-3">Saved in this browser.</div> : saved.map((q) => (
              <div key={q.id} className="group flex items-center gap-1">
                <button onClick={() => { setSql(q.sql); setTitle(q.title); setResult(null); setError(null); }} className="min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left text-xs hover:text-accent">{q.title}</button>
                <button onClick={() => confirm(`Delete "${q.title}"?`) && persist(saved.filter((x) => x.id !== q.id))} className="hidden p-1 text-ink-3 hover:text-bad group-hover:block" title="Delete"><Trash2 size={12} /></button>
              </div>
            ))}
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          <Card className="p-3">
            <div className="mb-2 flex items-center gap-2"><Sparkles size={14} className="text-accent" /><span className="text-sm font-semibold">SQL helper</span><span className="text-xs text-ink-3">Describe the table you need — the AI writes, tests and runs the query. Follow up to refine it.</span>
              {!!turns.length && <button onClick={() => setTurns([])} className="ml-auto text-xs text-ink-3 hover:text-ink">New request</button>}</div>
            {!!turns.length && (
              <div className="mb-2 max-h-72 space-y-2 overflow-y-auto">
                {turns.map((t, i) => t.role === 'user'
                  ? <div key={i} className="ml-auto w-fit max-w-[85%] rounded-xl rounded-br-sm bg-ink px-3 py-1.5 text-[13px] text-bg">{t.text}</div>
                  : <div key={i} className="max-w-[95%] rounded-xl border border-line bg-surface-2 px-3 py-2 text-[13px]">
                      {t.title && <div className="mb-0.5 flex items-center gap-1.5 font-medium">{t.tested ? <CheckCircle2 size={13} className="text-good" /> : <AlertTriangle size={13} className="text-warn" />}{t.title}<span className="text-[11px] font-normal text-ink-3">{t.tested ? 'tested · loaded into the editor' : 'loaded into the editor — did not run cleanly'}</span></div>}
                      {t.text && <div className="text-ink-2">{t.text}</div>}
                      {!!t.assumptions?.length && <ul className="mt-1 list-disc pl-4 text-xs text-ink-3">{t.assumptions.map((a, j) => <li key={j}>{a}</li>)}</ul>}
                      {t.error && <div className="mt-1 text-xs text-bad">{t.error}</div>}
                      {t.sql && i !== turns.length - 1 && <button onClick={() => { setSql(t.sql!); if (t.title) setTitle(t.title); }} className="mt-1 text-xs text-accent hover:underline">Load this version</button>}
                    </div>)}
                {thinking && <div className="flex items-center gap-2 text-xs text-ink-3"><Loader2 size={13} className="animate-spin" />Exploring tables, writing and testing the query…</div>}
              </div>
            )}
            <div className="flex gap-2">
              <textarea value={ask} onChange={(e) => setAsk(e.target.value)} rows={2} placeholder={turns.length ? 'Refine it — e.g. "split by month too", "only Bengaluru studios", "add a totals row"' : 'e.g. New clients and conversion % by studio for Dec-2025 to May-2026 vs Jun-2026 to Nov-2026, with totals'}
                onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); generate(); } }}
                className="min-h-[44px] flex-1 resize-y rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-accent" />
              <Button variant="primary" onClick={() => generate()} disabled={thinking || !ask.trim()} className="self-end">{thinking ? <Loader2 size={14} className="animate-spin" /> : <Wand2 size={14} />}{turns.length ? 'Refine' : 'Generate'}</Button>
            </div>
            {!turns.length && <div className="mt-2 flex flex-wrap gap-1.5">{IDEAS.map((x) => <button key={x} onClick={() => generate(x)} disabled={thinking} className="chip !h-7 text-left text-xs hover:border-accent hover:text-accent">{x}</button>)}</div>}
          </Card>
          <Card className="p-3">
            <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Table title (optional)" className="mb-2 h-8 w-full rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-accent" />
            <textarea
              value={sql} onChange={(e) => setSql(e.target.value)} spellCheck={false}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); run(); }
                if (e.key === 'Tab') { e.preventDefault(); const el = e.currentTarget; const { selectionStart: a, selectionEnd: b } = el; setSql(sql.slice(0, a) + '  ' + sql.slice(b)); requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = a + 2; }); }
              }}
              className="h-72 w-full resize-y rounded-lg border border-line bg-surface p-3 font-mono text-[12.5px] leading-relaxed outline-none focus:border-accent"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Button variant="primary" onClick={run} disabled={busy}>{busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}Run</Button>
              <span className="text-xs text-ink-3">⌘/Ctrl + Enter</span>
              <div className="flex-1" />
              <Button variant="outline" onClick={save}><Save size={14} />Save</Button>
              {result && <Button variant="outline" onClick={() => downloadCsv(result, title || 'query')}><Download size={14} />CSV</Button>}
            </div>
          </Card>

          {error && <Card className="flex gap-2 border-bad/40 p-3 text-sm text-bad"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><pre className="whitespace-pre-wrap font-mono text-xs">{error}</pre></Card>}
          {result && (
            <Card className="p-4">
              <div className="mb-3 flex flex-wrap items-baseline gap-2">
                <div className="font-semibold">{title || 'Custom query'}</div>
                <span className="text-xs text-ink-3">{result.rowCount.toLocaleString()} rows{result.ms !== undefined ? ` · ${result.ms} ms` : ''}{result.sources.length ? ` · ${result.sources.join(', ')}` : ''}</span>
              </div>
              {result.checks.filter((c) => !c.passed).map((c) => <div key={c.name} className="mb-2 text-xs text-warn">⚠ {c.detail}</div>)}
              {result.rowCount === 1000 && <div className="mb-2 text-xs text-warn">Result capped at 1,000 rows.</div>}
              {result.rowCount ? <DataTable result={result} pageSize={25} /> : <div className={clsx('text-sm text-ink-3')}>No rows.</div>}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
