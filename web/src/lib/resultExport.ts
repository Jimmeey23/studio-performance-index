/**
 * Exports for analyst answers ("Ask the expert" and the main analyst): PNG, PDF, styled Excel and CSV.
 * Tables are rebuilt from the full result (every row, not the visible page) with inline styles, so the
 * formatting survives outside the app: brand header, formatted values, coloured changes, zebra rows, totals.
 */
import type { Column, Result } from './types';
import { fmt, fmtChange, fmtPeriod } from './format';

export type Polarity = (key: string) => number;
export type ExportPart = { title: string; result?: Result; image?: string; html?: string };

const INK = '#1f2937', INK3 = '#6b7280', LINE = '#e5e7eb', HEAD = '#20201e', ZEBRA = '#f7f7f5', GOOD = '#15803d', BAD = '#b91c1c';
const FONT = "Inter, 'Segoe UI', Arial, sans-serif";
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const fileSlug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'analysis';

const isNum = (c: Column) => c.kind === 'metric' || c.kind === 'comparison' || c.kind === 'change';
const baseFormat = (r: Result, c: Column) => c.format ?? r.columns.find((x) => x.key === c.key.replace(/__(prev|chg)$/, ''))?.format;

/** Display text and colour for one cell, matching the in-app table. */
function cell(r: Result, c: Column, v: unknown, pol: Polarity): { text: string; color?: string } {
  if (c.kind === 'change') {
    const n = Number(v);
    const p = pol(c.key) || 1;
    return { text: fmtChange(v, baseFormat(r, c) === 'percent'), color: v === null || v === undefined || !isFinite(n) || n === 0 ? INK3 : n * p > 0 ? GOOD : BAD };
  }
  if (c.kind === 'period') return { text: v === null || v === undefined ? '—' : fmtPeriod(String(v), (r.spec?.grain as string) ?? 'month') };
  return { text: fmt(v, c.format) };
}

/** Excel number format for a column so cells stay numeric but look formatted. */
function msoFormat(r: Result, c: Column): string | null {
  if (c.kind === 'change') return '+0.0%;-0.0%;0.0%';
  switch (baseFormat(r, c)) {
    case 'currency': return '"₹"#,##,##0';
    case 'percent': return '0.0%';
    case 'decimal': return '#,##0.00';
    case 'days': return '0.0" d"';
    case 'number': return '#,##,##0.##';
    default: return isNum(c) ? '#,##0.##' : null;
  }
}

/** A fully inline-styled HTML table holding every row of a result. */
export function tableHtml(r: Result, pol: Polarity, opts: { excel?: boolean } = {}): string {
  const cols = r.columns;
  const th = cols.map((c) => `<th style="background:${HEAD};color:#fff;font:600 11px ${FONT};text-align:${isNum(c) ? 'right' : 'left'};padding:8px 10px;border:1px solid ${HEAD};white-space:nowrap">${esc(c.label)}</th>`).join('');
  const row = (o: Record<string, unknown>, i: number, total = false) => `<tr>${cols.map((c) => {
    const v = o[c.key];
    const { text, color } = cell(r, c, v, pol);
    const n = Number(v);
    const mso = opts.excel ? msoFormat(r, c) : null;
    const raw = opts.excel && mso && v !== null && v !== undefined && v !== '' && isFinite(n);
    const style = [
      `font:${total ? 700 : 400} 11px ${FONT}`, `color:${color ?? INK}`, `padding:6px 10px`, `border:1px solid ${LINE}`,
      `text-align:${isNum(c) ? 'right' : 'left'}`, `white-space:nowrap`,
      `background:${total ? '#eef2ff' : i % 2 ? ZEBRA : '#ffffff'}`, isNum(c) ? 'font-variant-numeric:tabular-nums' : '',
      mso ? `mso-number-format:'${mso.replace(/"/g, '&quot;')}'` : opts.excel ? "mso-number-format:'\\@'" : '',
    ].filter(Boolean).join(';');
    return `<td style="${style}"${raw ? ` x:num="${n}"` : ''}>${raw ? n : esc(text)}</td>`;
  }).join('')}</tr>`;
  const body = r.rows.map((o, i) => row(o, i)).join('');
  const totals = r.totals && Object.keys(r.totals).length ? row({ ...r.totals, [cols[0].key]: r.totals[cols[0].key] ?? 'Total' }, 0, true) : '';
  return `<table style="border-collapse:collapse;width:100%;background:#fff" cellspacing="0"><thead><tr>${th}</tr></thead><tbody>${body}${totals}</tbody></table>`;
}

const meta = (r?: Result) => {
  if (!r) return '';
  const p = r.period?.start ? `${fmtPeriod(r.period.start)} – ${fmtPeriod(r.period.end ?? '')}` : '';
  return [p, `${r.rowCount.toLocaleString('en-IN')} rows`, r.sources.length ? `Source: ${r.sources.join(', ')}` : ''].filter(Boolean).join(' · ');
};

/** Self-contained styled document for image/PDF capture. */
function docHtml(title: string, parts: ExportPart[], pol: Polarity): string {
  const sections = parts.map((p) => `
    <section style="margin:0 0 26px;break-inside:avoid" data-part>
      ${p.title ? `<h2 style="font:700 15px ${FONT};color:${INK};margin:0 0 4px">${esc(p.title)}</h2>` : ''}
      ${p.result ? `<div style="font:400 11px ${FONT};color:${INK3};margin:0 0 10px">${esc(meta(p.result))}</div>` : ''}
      ${p.html ? `<div style="font:400 13px/1.6 ${FONT};color:${INK}">${p.html}</div>` : ''}
      ${p.image ? `<img src="${p.image}" style="display:block;max-width:100%;margin:0 0 12px;border:1px solid ${LINE};border-radius:8px">` : ''}
      ${p.result && p.result.rows.length ? tableHtml(p.result, pol) : ''}
      ${p.result?.notes?.length ? `<div style="font:400 10px ${FONT};color:${INK3};margin-top:6px">${p.result.notes.map(esc).join(' · ')}</div>` : ''}
    </section>`).join('');
  return `<div style="background:#fff;padding:28px 32px;font-family:${FONT};color:${INK}">
    <header style="display:flex;align-items:center;justify-content:space-between;border-bottom:2px solid ${HEAD};padding-bottom:10px;margin-bottom:20px">
      <img src="${location.origin}/brand/p57-logo.png" style="height:34px" crossorigin="anonymous">
      <span style="font:600 10px ${FONT};letter-spacing:.12em;text-transform:uppercase;color:${INK3}">Physique 57 India · ${esc(new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }))}</span>
    </header>
    <h1 style="font:700 20px ${FONT};margin:0 0 18px">${esc(title)}</h1>
    ${sections}
  </div>`;
}

/** Renders the document offscreen at a width that fits the widest table. */
async function mount(title: string, parts: ExportPart[], pol: Polarity) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-100000px;top:0;z-index:-1;background:#fff';
  host.innerHTML = docHtml(title, parts, pol);
  document.body.appendChild(host);
  const root = host.firstElementChild as HTMLElement;
  root.style.width = '1000px';
  await Promise.all([...root.querySelectorAll('img')].map((i) => (i.complete ? null : new Promise((r) => { i.onload = i.onerror = r; setTimeout(r, 4000); }))));
  const widest = Math.max(1000, ...[...root.querySelectorAll('table')].map((t) => t.scrollWidth + 64));
  root.style.width = `${Math.min(widest, 2400)}px`;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  return { root, done: () => host.remove() };
}

const saveBlob = (name: string, blob: Blob) => {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};

const canvasOpts = (h: number) => ({ pixelRatio: Math.max(1, Math.min(2, 16000 / Math.max(1, h))), backgroundColor: '#ffffff', cacheBust: false, imagePlaceholder: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' });

export async function exportPng(title: string, parts: ExportPart[], pol: Polarity) {
  const { toBlob } = await import('html-to-image');
  const { root, done } = await mount(title, parts, pol);
  try { const b = await toBlob(root, canvasOpts(root.scrollHeight)); if (b) saveBlob(`${fileSlug(title)}.png`, b); } finally { done(); }
}

/** PDF: each section captured separately and placed on A4 pages (landscape for wide tables); tall sections are sliced. */
export async function exportPdf(title: string, parts: ExportPart[], pol: Polarity) {
  const [{ toCanvas }, { jsPDF }] = await Promise.all([import('html-to-image'), import('jspdf')]);
  const { root, done } = await mount(title, parts, pol);
  try {
    const landscape = root.offsetWidth > 1100;
    const pdf = new jsPDF({ unit: 'pt', format: 'a4', orientation: landscape ? 'landscape' : 'portrait', compress: true });
    const PW = pdf.internal.pageSize.getWidth(), PH = pdf.internal.pageSize.getHeight(), M = 28, CW = PW - 2 * M, CH = PH - 2 * M - 14;
    const k = CW / root.offsetWidth;
    const pieces = [root.querySelector('header'), root.querySelector('h1'), ...root.querySelectorAll('[data-part]')].filter(Boolean) as HTMLElement[];
    let y = M, page = 1;
    const footer = () => { pdf.setFontSize(8); pdf.setTextColor(120); pdf.text(`${title} · page ${page}`, M, PH - M / 2); };
    for (const el of pieces) {
      const c = await toCanvas(el, canvasOpts(el.offsetHeight));
      const h = el.offsetHeight * k, w = el.offsetWidth * k;
      if (h <= CH) {
        if (y + h > M + CH) { footer(); pdf.addPage(); page++; y = M; }
        pdf.addImage(c, 'PNG', M, y, w, h, undefined, 'FAST'); y += h + 6;
        continue;
      }
      // taller than a page: slice the canvas into page-height strips
      const pxPerPt = c.height / h;
      for (let off = 0; off < h; ) {
        if (y > M + 40) { footer(); pdf.addPage(); page++; y = M; }
        const take = Math.min(h - off, M + CH - y);
        const strip = document.createElement('canvas');
        strip.width = c.width; strip.height = Math.ceil(take * pxPerPt);
        strip.getContext('2d')!.drawImage(c, 0, Math.floor(off * pxPerPt), c.width, strip.height, 0, 0, c.width, strip.height);
        pdf.addImage(strip, 'PNG', M, y, w, take, undefined, 'FAST');
        off += take; y += take + 6;
      }
    }
    footer();
    pdf.save(`${fileSlug(title)}.pdf`);
  } finally { done(); }
}

/** Excel (.xls via SpreadsheetML-flavoured HTML): every table styled, numbers kept numeric with Excel number formats. */
export function exportExcel(title: string, parts: ExportPart[], pol: Polarity) {
  const tables = parts.filter((p) => p.result?.rows.length).map((p) => `
    <tr><td colspan="${p.result!.columns.length}" style="font:700 13pt Calibri,Arial;color:${INK};padding-top:12pt">${esc(p.title)}</td></tr>
    <tr><td colspan="${p.result!.columns.length}" style="font:400 9pt Calibri,Arial;color:${INK3}">${esc(meta(p.result))}</td></tr>
    <tr><td>${tableHtml(p.result!, pol, { excel: true })}</td></tr><tr><td></td></tr>`).join('');
  const html = `<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8">
<!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets><x:ExcelWorksheet><x:Name>${esc(title.slice(0, 31).replace(/[\\/?*[\]:]/g, ''))}</x:Name><x:WorksheetOptions><x:DisplayGridlines/></x:WorksheetOptions></x:ExcelWorksheet></x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]-->
</head><body><table><tr><td style="font:700 16pt Calibri,Arial;color:${INK}">${esc(title)}</td></tr><tr><td style="font:400 9pt Calibri,Arial;color:${INK3}">Physique 57 India · exported ${esc(new Date().toLocaleString('en-IN'))}</td></tr>${tables}</table></body></html>`;
  saveBlob(`${fileSlug(title)}.xls`, new Blob(['\ufeff' + html], { type: 'application/vnd.ms-excel' }));
}

/** CSV with formatted display values is less useful for re-analysis, so CSV keeps raw values. */
export function exportCsv(title: string, parts: ExportPart[]) {
  const e = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const out = parts.filter((p) => p.result?.rows.length).map((p) => {
    const r = p.result!;
    return [parts.length > 1 ? e(p.title) : null, r.columns.map((c) => e(c.label)).join(','), ...r.rows.map((o) => r.columns.map((c) => e(o[c.key])).join(','))].filter((x) => x !== null).join('\n');
  }).join('\n\n');
  saveBlob(`${fileSlug(title)}.csv`, new Blob(['\ufeff' + out], { type: 'text/csv;charset=utf-8' }));
}

/** Captures a live chart panel (ECharts canvas/SVG) as a PNG data URL for embedding in exports. */
export async function snapshot(el: HTMLElement | null): Promise<string | undefined> {
  if (!el) return undefined;
  const canvas = el.querySelector('canvas');
  if (canvas) { try { return canvas.toDataURL('image/png'); } catch { /* tainted: fall through */ } }
  const { toPng } = await import('html-to-image');
  try { return await toPng(el, { ...canvasOpts(el.offsetHeight), filter: (n: Node) => !(n instanceof HTMLElement && n.matches('button')) }); } catch { return undefined; }
}
