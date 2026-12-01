/**
 * Executive Brief — the two-page, senior-management read of a performance review.
 * Structure: bottom line → scorecard → what matters (claim · evidence · therefore)
 * → area verdicts → decisions required → data notes. Evidence lines are the
 * computed takeaways (always traceable to the data); the AI only supplies the
 * framing headline, so the reasoning never rests on an unverified number.
 */
import clsx from 'clsx';
import { fmtDelta, fmtK, tone, type Kpi, type ReportPeriod } from '../../lib/report';
import { BRAND } from '../../lib/brand';
import { Sparkline } from '../Animated';
import '../../brief.css';

type Verdict = { tone: 'up' | 'down' | 'mixed' | 'flat'; label: string; why: string };
type Rec = { title: string; detail: string; owner: string; priority: 'high' | 'medium' | 'low' };
type Verification = { checked: number; unmatched: string[] };
export type BriefSection = { id: string; title: string; lead: string; verdict?: Verdict; takeaways?: { kind: string; text: string }[]; ruleActions?: Rec[]; ruleFindings: string[] };
export type BriefSectionAI = { headline: string; takeaways?: string[]; recommendations: Rec[]; verdict?: Verdict; verification?: Verification; source: 'ai' | 'rules'; model?: string };
export type BriefGlanceAI = { headline: string; tagline: string; takeaways?: string[]; insights: string[]; watch: string[]; verification?: Verification; source: 'ai' | 'rules'; model?: string };
export type BriefReview = {
  generatedAt: string; scope: string; period: ReportPeriod; request: { end: string };
  glance: { cards: Kpi[] }; sections: BriefSection[];
  dataThrough?: { sales: string | null; classes: string | null }; caveats?: string[];
  integrity?: { label: string; ok: boolean }[];
};

const RANK: Record<string, number> = { down: 0, mixed: 1, up: 2, flat: 3 };
const PRI: Record<string, number> = { high: 0, medium: 1, low: 2 };
const VMARK: Record<string, string> = { up: '▲', down: '▼', mixed: '◆', flat: '—' };
const day = (s: string) => new Date(s).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });

function Delta({ k, c }: { k: Kpi; c: number | null }) {
  const t = tone(k, c);
  return <span className={clsx('brf-d', t > 0 ? 'good' : t < 0 ? 'bad' : '')}>{c === null ? '—' : fmtDelta(c, k.format)}</span>;
}

export function Brief({ rv, gl, ai }: { rv: BriefReview; gl?: BriefGlanceAI; ai: Record<string, BriefSectionAI | undefined> }) {
  const P = rv.period;
  const verdictOf = (s: BriefSection) => ai[s.id]?.verdict ?? s.verdict;
  const ordered = [...rv.sections].sort((a, b) => (RANK[verdictOf(a)?.tone ?? 'flat'] - RANK[verdictOf(b)?.tone ?? 'flat']));

  // bottom line: AI takeaways when written, otherwise the computed verdicts
  const bottom = (gl?.takeaways?.length ? gl.takeaways : rv.sections.filter((s) => s.verdict && s.verdict.tone !== 'flat').map((s) => `${s.title}: ${s.verdict!.label.toLowerCase()} — ${s.verdict!.why}`)).slice(0, 3);

  // what matters: the five areas that moved most, each as claim → evidence → therefore
  const matters = ordered.filter((s) => verdictOf(s)?.tone !== 'flat').slice(0, 5).map((s) => {
    const a = ai[s.id];
    const ev = (s.takeaways ?? []).filter((t) => t.kind === 'driver' || t.kind === 'trend' || t.kind === 'risk').slice(0, 2).map((t) => t.text);
    const rec = [...(a?.recommendations?.length ? a.recommendations : s.ruleActions ?? [])].sort((x, y) => PRI[x.priority] - PRI[y.priority])[0];
    const caveat = (s.takeaways ?? []).find((t) => t.kind === 'caveat')?.text;
    return { s, v: verdictOf(s), claim: a?.headline ?? `${s.verdict?.label}: ${s.verdict?.why}`, ev: ev.length ? ev : s.ruleFindings.slice(0, 2), rec, caveat };
  });

  const decisions = rv.sections.flatMap((s) => (ai[s.id]?.recommendations?.length ? ai[s.id]!.recommendations : s.ruleActions ?? []).map((r) => ({ ...r, area: s.title })))
    .sort((x, y) => PRI[x.priority] - PRI[y.priority]).filter((r, i, arr) => arr.findIndex((z) => z.title === r.title) === i).slice(0, 4);

  const ver = [gl?.verification, ...Object.values(ai).map((a) => a?.verification)].filter((v): v is Verification => !!v);
  const checked = ver.reduce((a, v) => a + v.checked, 0), unmatched = ver.flatMap((v) => v.unmatched);
  const failing = (rv.integrity ?? []).filter((c) => !c.ok);
  const model = gl?.source === 'ai' ? gl.model : undefined;

  return (
    <article className="brf">
      {/* masthead */}
      <header className="brf-mast">
        <img src={BRAND.logoOnLight} alt="Physique 57" />
        <div className="brf-mast-r"><span>Executive Brief</span><span>Confidential · Senior management</span></div>
      </header>
      <div className="brf-meta">
        <span>{rv.scope}</span><i />
        <span>{P.label}</span><i />
        <span>Compared with {P.prevLabel}, {P.ytdLabel} and {P.lyLabel}</span>
      </div>

      {/* bottom line */}
      <section className="brf-bl">
        <div className="brf-k">The bottom line</div>
        <h1>{gl?.headline ?? '—'}</h1>
        {bottom.length > 0 && <ul>{bottom.map((b, i) => <li key={i}>{b}</li>)}</ul>}
      </section>

      {/* scorecard */}
      <section className="brf-sc">
        <div className="brf-k">Scorecard</div>
        <table>
          <thead><tr><th>Measure</th><th className="n">{P.label}</th><th className="n">vs {P.prevLabel}</th><th className="n">vs YTD avg</th><th className="n">vs {P.lyLabel}</th><th className="sp">14-month trend</th></tr></thead>
          <tbody>{rv.glance.cards.slice(0, 8).map((k) => (
            <tr key={k.id}>
              <td>{k.label}{k.higherIsBetter === false && <em> lower is better</em>}</td>
              <td className="n v">{fmtK(k.value, k.format)}</td>
              <td className="n"><Delta k={k} c={k.chg} /></td>
              <td className="n"><Delta k={k} c={k.chgYtd} /></td>
              <td className="n"><Delta k={k} c={k.chgLy} /></td>
              <td className="sp">{k.series.filter((x) => x !== null).length > 2 && <Sparkline values={k.series.map((x) => x ?? 0)} height={22} color="var(--brf-ink-2)" />}</td>
            </tr>
          ))}</tbody>
        </table>
      </section>

      {/* what matters */}
      <section className="brf-wm">
        <div className="brf-k">What matters, and why</div>
        <ol>{matters.map((m, i) => (
          <li key={m.s.id}>
            <div className="brf-wm-n">{String(i + 1).padStart(2, '0')}</div>
            <div className="brf-wm-b">
              <div className="brf-wm-h"><span className="brf-area">{m.s.title}</span>{m.v && <span className={clsx('brf-v', m.v.tone)}>{VMARK[m.v.tone]} {m.v.label}</span>}</div>
              <h3>{m.claim}</h3>
              <dl>
                {m.ev.map((e, j) => <div key={j}><dt>{j === 0 ? 'Evidence' : ''}</dt><dd>{e}</dd></div>)}
                {m.rec && <div className="tf"><dt>Therefore</dt><dd><b>{m.rec.title}.</b> {m.rec.detail} <span className="brf-own">— {m.rec.owner}</span></dd></div>}
                {m.caveat && <div className="cv"><dt>Caveat</dt><dd>{m.caveat}</dd></div>}
              </dl>
            </div>
          </li>
        ))}</ol>
        {!matters.length && <p className="brf-muted">No area moved materially (≥3% or ≥1pp) against the comparison periods.</p>}
      </section>

      {/* verdicts */}
      <section className="brf-vd">
        <div className="brf-k">Area verdicts</div>
        <table><tbody>{ordered.map((s) => { const v = verdictOf(s); return (
          <tr key={s.id}><td className="a">{s.title}</td><td className="v">{v && <span className={clsx('brf-v', v.tone)}>{VMARK[v.tone]} {v.label}</span>}</td><td className="w">{v?.why ?? s.lead}</td></tr>
        ); })}</tbody></table>
      </section>

      {/* decisions */}
      {decisions.length > 0 && (
        <section className="brf-dc">
          <div className="brf-k">Decisions & owners</div>
          <div className="brf-dc-g">{decisions.map((d, i) => (
            <div key={i} className={clsx('brf-dc-i', d.priority)}><div className="t"><span>{d.priority}</span>{d.area}</div><b>{d.title}</b><p>{d.detail}</p><div className="o">Owner · {d.owner}</div></div>
          ))}</div>
        </section>
      )}

      {/* data notes */}
      <footer className="brf-notes">
        <div className="brf-k">Notes on the data</div>
        <ul>
          <li>Data through: sales {rv.dataThrough?.sales ?? 'n/a'}, class attendance {rv.dataThrough?.classes ?? 'n/a'}; period ends {rv.request.end}.</li>
          {(rv.caveats ?? []).map((c, i) => <li key={i} className="warn">{c}</li>)}
          {!failing.length && (rv.integrity?.length ?? 0) > 0 && <li>Cross-source checks ({rv.integrity!.map((c) => c.label.toLowerCase()).join(', ')}) reconcile.</li>}
          {checked > 0 && <li className={unmatched.length ? 'warn' : ''}>{unmatched.length ? `${unmatched.length} of ${checked} figures in the commentary could not be traced to the computed data (${[...new Set(unmatched)].slice(0, 6).join(', ')}); treat them with caution.` : `All ${checked} figures in the commentary trace to the computed data.`}</li>}
          <li>Evidence lines are computed directly from the data; framing{model ? ` by ${model}` : ''}. A move counts as material at ≥3% (≥1pp for rates). Prepared {day(rv.generatedAt)}.</li>
        </ul>
      </footer>
    </article>
  );
}
