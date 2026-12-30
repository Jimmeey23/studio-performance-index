import type { TabData } from './sheets.js';

/**
 * The Sales tab arrives in one of two layouts: the enriched one ("Payment Value (Incl VAT)", "Main Category", …)
 * and the plain Momence export ("Payment Value", "Cleaned Category", …). The models read the enriched columns,
 * so the export is translated into them here, before the layout check. Any other layout is left as is and refused.
 */
const EXPORT_COLUMNS = ['Payment Date', 'Payment Value', 'Payment VAT', 'Paid In Money Credits', 'Payment Status', 'Discount Value In Currency', 'Cleaned Product', 'Cleaned Category', 'Host Id', 'Sec. Is Voided'];

const CATEGORY: Record<string, string> = {
  'memberships': 'Memberships', 'class packages': 'Class Packages', 'sessions/single classes': 'Single Classes', 'privates': 'Private Training',
  'newcomers special': 'Intro Offers', 'retail': 'Retail',
};
const OTHER = 'Studio Hire, Credits & Other';
const GROUP: Record<string, string> = { 'money credits': 'Money Credit', 'gift cards': 'Gift Card' };

/** null when the cell holds no number, so an unreadable amount is excluded and reported instead of counted as zero. */
const num = (v: string): number | null => { const t = v.replace(/[₹,\s]/g, ''); return t === '' || t === '-' || !isFinite(Number(t)) ? null : Number(t); };
const money = (n: number | null) => (n === null ? '' : n.toFixed(2));

export function adaptSalesLayout(data: TabData): TabData {
  const at = new Map(data.headers.map((h, i) => [h.trim(), i]));
  if (at.has('Payment Value (Incl VAT)') || EXPORT_COLUMNS.some((h) => !at.has(h))) return data;
  const added = ['Payment Date (IST)', 'Payment Value (Incl VAT)', 'Payment Value (Excl VAT)', 'Discount Value (Excl VAT)', 'Refunded', 'Product', 'Main Category', 'Product Group'];
  const rename: Record<string, string> = { 'Host Id': 'Host ID' };
  const status = at.get('Payment Status')!;
  return {
    headers: [...data.headers.map((h) => rename[h.trim()] ?? h), ...added],
    rows: data.rows.map((r) => {
      const v = (h: string) => (r[at.get(h)!] ?? '').trim();
      // Payment Value is what was charged after money credits; the full price is that plus the credits used
      const charged = num(v('Payment Value'));
      const full = charged === null ? null : charged + (num(v('Paid In Money Credits')) ?? 0);
      const product = v('Cleaned Product'), cat = v('Cleaned Category').toLowerCase();
      const intro = /\bintro\b|newcomer/i.test(product);
      const base = [...r];
      if (v('Sec. Is Voided').toUpperCase() === 'TRUE') base[status] = 'voided'; // this layout has no refund column
      return [...base, v('Payment Date'), money(full), money(full === null ? null : full - (num(v('Payment VAT')) ?? 0)), v('Discount Value In Currency'), '0.00',
        product, intro ? 'Intro Offers' : CATEGORY[cat] ?? OTHER, GROUP[cat] ?? product];
    }),
  };
}
