import { useEffect, useRef, useState } from 'react';
import { Download, FileImage, FileSpreadsheet, FileText, Loader2, Sheet } from 'lucide-react';
import { usePolarity } from '../lib/catalog';
import { exportCsv, exportExcel, exportPdf, exportPng, type ExportPart } from '../lib/resultExport';

/** Download menu: PDF, PNG, styled Excel, CSV. `parts` is built lazily so charts are snapshotted at click time. */
export function ResultExportMenu({ title, parts, label, className }: { title: string; parts: () => Promise<ExportPart[]> | ExportPart[]; label?: string; className?: string }) {
  const pol = usePolarity();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const run = async (kind: string) => {
    setBusy(kind);
    try {
      const p = await parts();
      if (kind === 'pdf') await exportPdf(title, p, pol);
      else if (kind === 'png') await exportPng(title, p, pol);
      else if (kind === 'xls') exportExcel(title, p, pol);
      else exportCsv(title, p);
    } catch (e) { alert(`Export failed: ${(e as Error).message}`); }
    finally { setBusy(null); setOpen(false); }
  };
  const items: [string, string, string, typeof FileText][] = [
    ['pdf', 'PDF', 'A4, styled tables, charts', FileText],
    ['png', 'PNG image', 'One image, full table', FileImage],
    ['xls', 'Excel', 'Formatted, numbers stay numeric', FileSpreadsheet],
    ['csv', 'CSV', 'Raw values', Sheet],
  ];
  return (
    <div ref={ref} className="relative inline-block">
      <button title="Export" onClick={() => setOpen((o) => !o)} className={className ?? 'rounded-lg p-1.5 text-ink-3 hover:bg-surface-2 hover:text-ink'}>
        {busy ? <Loader2 size={label ? 13 : 15} className="animate-spin" /> : <Download size={label ? 13 : 15} />}{label}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-1 w-60 rounded-xl border border-line bg-surface p-1 shadow-lg">
          {items.map(([k, name, hint, I]) => (
            <button key={k} disabled={!!busy} onClick={() => run(k)} className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left hover:bg-surface-2 disabled:opacity-50">
              {busy === k ? <Loader2 size={14} className="mt-0.5 animate-spin" /> : <I size={14} className="mt-0.5 text-ink-3" />}
              <span><span className="block text-[13px] font-medium text-ink">{name}</span><span className="block text-[11px] text-ink-3">{hint}</span></span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
