"""
Independent recomputation of key metrics straight from the exported .xlsx
files with pandas — a separate code path from the DuckDB models — so the
engine's numbers can be checked against it.

usage: python3 scripts/independent_check.py <folder with the 7 .xlsx> <out.json> [start] [end]
"""
import sys, json, re, os
from datetime import datetime, timedelta
import pandas as pd

folder, out = sys.argv[1], sys.argv[2]
START = sys.argv[3] if len(sys.argv) > 3 else '2026-05-01'
END = sys.argv[4] if len(sys.argv) > 4 else '2026-10-31'
NOW = datetime.utcnow() + timedelta(hours=5, minutes=30)
s, e = pd.Timestamp(START), pd.Timestamp(END) + pd.Timedelta(days=1)

def read(fname, sheet):
    return pd.read_excel(os.path.join(folder, fname), sheet_name=sheet, dtype=str).fillna('')

def num(x):
    x = re.sub(r'[₹,%\s\\]', '', str(x))
    try: return float(x) if x not in ('', '-') else None
    except ValueError: return None

def ts(x):
    # the sheets mix 2026-10-05 and 05/10/2026 (always day first)
    iso = x.astype(str).str.strip().str.replace(r'^(\d{1,2})[/-](\d{1,2})[/-](\d{4})', r'\3-\2-\1', regex=True)
    return pd.to_datetime(iso, errors='coerce', format='mixed')

def month(series):
    return series.dt.to_period('M').astype(str)

def loc(x):
    l = str(x).lower()
    for keys, name in [(('kwality', 'kemps'), 'Kwality House, Kemps Corner'), (('supreme', 'bandra'), 'Supreme HQ, Bandra'), (('kenkere',), 'Kenkere House')]:
        if any(k in l for k in keys): return name
    return 'other'

res = {'period': [START, END]}

# 1. Revenue
sales = read('Sales Analytics.xlsx', 'Sales')
sales = sales[(sales['Payment Status'].str.lower() == 'succeeded') & (sales['Payment Value (Incl VAT)'].str.strip() != '')]
sales = sales[~((sales['Refunded'].map(num) > 0) & (sales['Refunded'].map(num) >= sales['Payment Value (Incl VAT)'].map(num) - 1))]
sales = sales.drop_duplicates('Sale Item ID', keep='last')
sales['ts'] = ts(sales['Payment Date (IST)']); sales['v'] = sales['Payment Value (Incl VAT)'].map(num) - sales['Paid In Money Credits'].map(num) - sales['Refunded'].map(num)
w = sales[(sales.ts >= s) & (sales.ts < e)].copy()
res['revenue_total'] = round(w.v.sum(), 2)
res['revenue_by_month'] = {k: round(v, 2) for k, v in w.groupby(month(w.ts)).v.sum().items()}
w['loc'] = w['Calculated Location'].map(loc)
res['revenue_by_location'] = {k: round(v, 2) for k, v in w.groupby('loc').v.sum().items() if k != 'other'}
res['paying_clients'] = int(w['Member ID'].nunique())
res['transactions'] = int(w['Sale Reference'].where(~w['Sale Reference'].str.strip().isin(['', '-']), w['Sale Item ID']).nunique())

# Qualifying purchases (business-rules.json → qualifying_purchase): paid sales in the listed categories
RULES = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'config', 'business-rules.json')))
sales['full'] = sales['Payment Value (Incl VAT)'].map(num)
cat_col = next(c for c in sales.columns if c in ('Main Category', 'Category', 'Calculated Category'))
q = sales[sales[cat_col].str.strip().isin(RULES['qualifying_purchase']['categories']) & (sales.full > 0)].sort_values('ts')
buys = {k: list(zip(g.ts, g['full'], g[cat_col].str.strip(), g['prod'])) for k, g in q.assign(prod=q[next(c for c in q.columns if c in ('Product', 'Clean Product', 'Product Name', 'Cleaned Product'))]).groupby('Member ID')}
pkey = lambda x: re.sub(r'(^studio |^new studio | membership| package|[.!])', '', str(x).lower()).strip()

def converted(member, visit, trial):
    """A qualifying purchase at any time after the first visit; paying for the first class itself does not count."""
    seen_p, seen_c = set(), set()
    for t, _, cat, prod in buys.get(member, []):
        first_p, first_c = pkey(prod) not in seen_p, cat not in seen_c
        seen_p.add(pkey(prod)); seen_c.add(cat)
        if t <= visit: continue
        if t.date() == visit.date():
            if trial and first_p and pkey(prod) == pkey(trial): continue
            if not trial and first_c and cat == 'Single Classes': continue
        return True
    return False

# 2. Visits (Checkins)
ck = read('Day End Report - Part 4.xlsx', 'Checkins')
ck = ck.drop_duplicates(['Member ID', 'Session ID'], keep='last')
ck['ts'] = ts(ck['Date (IST)'])
cw = ck[(ck.ts >= s) & (ck.ts < e) & (ck.ts <= pd.Timestamp(NOW.replace(tzinfo=None)))]
att = cw[cw['Checked In'].str.upper() == 'TRUE']
res['visits_by_month'] = {k: int(v) for k, v in att.groupby(month(att.ts)).size().items()}
res['visiting_clients'] = int(att['Member ID'].nunique())
res['late_cancellations'] = int((cw['Is Late Cancelled'].str.upper() == 'TRUE').sum())

# 3. Sessions fill rate
se = read('Day End Report - Part 3.xlsx', 'Sessions').drop_duplicates('SessionID', keep='last')
se['ts'] = ts(se['Date'] + ' ' + se['Time'])
sw = se[(se.ts >= s) & (se.ts < e) & (se.ts < pd.Timestamp(NOW.replace(tzinfo=None)))]
res['classes'] = int(len(sw))
res['fill_rate'] = round(sw['CheckedIn'].map(num).sum() / sw['Capacity'].map(num).sum(), 6)

# 4. New clients & conversion
nc = read('Day End Report - Part 1.xlsx', 'New')
nc = nc[nc['Member Id'].str.strip() != ''].drop_duplicates('Member Id', keep='last')
nc = nc[nc['Conversion Status'].str.lower() != 'not new']
nc['ts'] = ts(nc['First Visit Date'])
nw = nc[(nc.ts >= s) & (nc.ts < e)]
res['new_clients_by_month'] = {k: int(v) for k, v in nw.groupby(month(nw.ts)).size().items()}
res['conversion_rate'] = round(pd.Series([converted(m.strip(), t, '' if str(p).strip() in ('', '-') else p) for m, t, p in zip(nw['Member Id'], nw.ts, nw['Membership Used'])]).mean(), 6)
res['retention_rate'] = round((nw['Retention Status'].str.lower() == 'retained').mean(), 6)

# 5. Leads
ld = read('❖ PM - Leads ❖.xlsx', '◉ Leads').drop_duplicates('ID', keep='last')
ld['ts'] = ts(ld['Created At'])
lw = ld[(ld.ts >= s) & (ld.ts < e)]
res['leads_by_month'] = {k: int(v) for k, v in lw.groupby(month(lw.ts)).size().items()}
res['lead_conversions'] = int(sum(any(t >= c for t, *_ in buys.get(str(m).strip(), [])) for m, c in zip(lw['Member ID'], lw.ts)))

# 6. Memberships — renewed = a qualifying purchase up to window_after_days after the end date
lp = read('Lapsed New.xlsx', 'Lapsed')
lp['end'] = ts(lp['End Date'])
lw2 = lp[(lp.end >= s) & (lp.end < e)]
lw2 = lw2.drop_duplicates([c for c in ['Member ID', lp.columns[6], 'Start Date', 'End Date']])
# recurring-membership scope (business-rules.json → renewal): drop zero-value and excluded names (exact, case-insensitive)
rules = RULES['renewal']
norm = lambda x: re.sub(r'\s+', ' ', str(x).strip().lower())
excl = {norm(n) for n in rules.get('exclude_memberships_exact', [])}
mcol = lp.columns[6]
paid_col = next(c for c in lp.columns if 'amount' in c.lower() or 'paid' in c.lower())
if rules.get('exclude_zero_value', True):
    lw2 = lw2[lw2[paid_col].map(lambda v: (num(v) or 0) > 0)]
lw2 = lw2[~lw2[mcol].map(norm).isin(excl)]
days = int(rules['window_after_days'])
today = pd.Timestamp.now().normalize()
pur_col = next(c for c in lp.columns if c.lower().startswith('purchase'))
def outcome(r):
    end, bought = r['end'].normalize(), r['_bought']
    renewed = any(t > bought + pd.Timedelta(days=1) and t.normalize() <= end + pd.Timedelta(days=days) for t, *_ in buys.get(str(r['Member ID']).strip(), []))
    st = r['Status']
    if st in ('Renewed', 'Lapsed', 'Renewal Grace Period', 'Active', 'New', 'Frozen') and renewed: return 'Renewed'
    if st in ('Renewed', 'Lapsed', 'Renewal Grace Period', 'Active', 'New') and end <= today: return 'Lapsed' if (today - end).days > days else 'Grace Period'
    return st
lw2 = lw2.assign(_bought=ts(lw2[pur_col]))
lw2 = lw2.assign(Status=lw2.apply(outcome, axis=1))
closed = (today - lw2.end.dt.normalize()).dt.days > days
res['lapsed_memberships'] = int((lw2['Status'] == 'Lapsed').sum())
res['grace_memberships'] = int((lw2['Status'] == 'Grace Period').sum())
rl = lw2[lw2['Status'].isin(['Renewed', 'Lapsed']) & closed]
res['renewal_rate'] = round((rl['Status'] == 'Renewed').mean(), 6) if len(rl) else None
res['memberships_ending'] = int(len(lw2))

json.dump(res, open(out, 'w'), indent=1, default=float)
print(json.dumps(res, indent=1, default=float))
