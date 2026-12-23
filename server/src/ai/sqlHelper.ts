/**
 * SQL helper: an agent that writes read-only DuckDB queries for the SQL console from a plain-English request.
 * It can look up table columns and sample values, test drafts against the warehouse (same guard as the console),
 * fix its own errors, and finally submits one query with a short explanation and its assumptions.
 */
import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config.js';
import { warehouse } from '../warehouse/db.js';
import { MODELS as WAREHOUSE_MODELS } from '../warehouse/models.js';
import { runSql } from '../analytics/analyses.js';
import { modelFor, thinkParams, noteThinkingError, markMissing, isNotFound } from './models.js';
import { brandContext } from './brandBrain.js';
import { log } from '../util/log.js';

export type SqlHelperTurn = { role: 'user' | 'assistant'; text: string; sql?: string };
export type SqlHelperOut = { sql: string; title: string; explanation: string; assumptions: string[]; tested: boolean; error?: string; steps: string[] };

const MAX_TURNS = 10;

async function schemaText(): Promise<string> {
  const db = await warehouse();
  const rows = await db.all<{ table_name: string; column_name: string; data_type: string }>(
    `select table_name, column_name, data_type from information_schema.columns where regexp_matches(table_name, '^(fct|dim|stg)_') order by table_name, ordinal_position`);
  const by = new Map<string, string[]>();
  for (const r of rows) (by.get(r.table_name) ?? by.set(r.table_name, []).get(r.table_name)!).push(`${r.column_name} ${r.data_type.toLowerCase()}`);
  const meta = new Map(WAREHOUSE_MODELS.map((m) => [m.name, m]));
  return [...by].map(([t, cols]) => {
    const m = meta.get(t);
    return `### ${t}${m ? `\nGrain: ${m.grain}\n${m.description}` : ''}\nColumns: ${cols.join(', ')}`;
  }).join('\n\n');
}

const TOOLS: Anthropic.Tool[] = [
  { name: 'column_values', description: 'Distinct values (with row counts) of one column, to get exact spellings of locations, categories, statuses, etc. Use before filtering on text values.',
    input_schema: { type: 'object', properties: { table: { type: 'string' }, column: { type: 'string' }, search: { type: 'string', description: 'optional case-insensitive substring' } }, required: ['table', 'column'] } },
  { name: 'test_sql', description: 'Run a draft query (read-only, guarded, same rules as the console). Returns row count, columns and the first 15 rows, or the error. Always test before submitting.',
    input_schema: { type: 'object', properties: { sql: { type: 'string' } }, required: ['sql'] } },
  { name: 'submit_query', description: 'Submit the final query. Call exactly once, after a successful test.',
    input_schema: { type: 'object', properties: {
      sql: { type: 'string', description: 'final query, nicely formatted over multiple lines, with short -- comments for non-obvious logic' },
      title: { type: 'string', description: 'short table title' },
      explanation: { type: 'string', description: '2–4 sentences: what each column means and how it is computed' },
      assumptions: { type: 'array', items: { type: 'string' }, description: 'interpretations you made that the user should check' },
    }, required: ['sql', 'title', 'explanation'] } },
];

async function runTool(name: string, input: Record<string, unknown>): Promise<string> {
  if (name === 'column_values') {
    const t = String(input.table ?? ''), c = String(input.column ?? '');
    if (!/^(fct|dim|stg)_[a-z0-9_]+$/i.test(t) || !/^[a-z_][a-z0-9_]*$/i.test(c)) return 'Error: invalid table or column name.';
    const db = await warehouse();
    const s = input.search ? String(input.search) : null;
    try {
      const rows = await db.all(`select cast("${c}" as varchar) as value, count(*) as n from ${t} ${s ? `where cast("${c}" as varchar) ilike ?` : ''} group by 1 order by 2 desc limit 60`, s ? [`%${s}%`] : []);
      return JSON.stringify(rows);
    } catch (e) { return `Error: ${(e as Error).message}`; }
  }
  if (name === 'test_sql') {
    try {
      const r = await runSql({ sql: String(input.sql ?? ''), author: 'assistant' });
      const warn = r.checks.filter((c) => !c.passed).map((c) => c.detail);
      return JSON.stringify({ rows: r.rowCount, columns: r.columns.map((c) => c.key), sample: r.rows.slice(0, 15), warnings: warn });
    } catch (e) { return `Error: ${(e as Error).message}`; }
  }
  return 'Unknown tool';
}

export async function sqlHelper(input: { request: string; currentSql?: string; history?: SqlHelperTurn[] }): Promise<SqlHelperOut> {
  if (!config.anthropicKey) throw Object.assign(new Error('AI is not configured on this server (ANTHROPIC_API_KEY missing).'), { status: 503 });
  const request = String(input.request ?? '').trim().slice(0, 4000);
  if (!request) throw Object.assign(new Error('Describe the table you need.'), { status: 400 });

  const client = new Anthropic({ apiKey: config.anthropicKey });
  const system = `You write DuckDB SQL for Physique 57 India's analysts in a read-only SQL console. Today is ${new Date().toISOString().slice(0, 10)} (dates are IST).

Rules the console enforces: a single SELECT or WITH statement; only fct_*, dim_*, stg_* tables (by name, no schema prefix, no file paths); no table functions such as read_csv; max 1,000 rows returned.

How to write good queries here:
- Check exact text values with column_values before filtering on them (locations, categories, statuses).
- Aggregate each fact table separately in CTEs before joining two facts, so nothing double counts.
- Use clear snake_case column aliases, ROUND money to 0 and percentages to 1 decimal, NULLIF for divisions.
- Use GROUPING SETS / ROLLUP with COALESCE labels (e.g. 'All studios') when the user wants totals.
- Order rows meaningfully (time ascending, or the main metric descending).
- Use the business definitions in the knowledge below (e.g. what counts as a new or converted client).
- Test with test_sql, fix any error or implausible result, then call submit_query once.
- If the request is ambiguous, pick the most sensible reading and list it under assumptions instead of asking.

# Warehouse schema
${(await schemaText()).slice(0, 60000)}

# Business knowledge
${(await brandContext()).slice(0, 10000)}`;

  const prior: Anthropic.MessageParam[] = (input.history ?? []).slice(-8).map((h) => ({ role: h.role, content: h.sql ? `${h.text}\n\n\`\`\`sql\n${h.sql}\n\`\`\`` : h.text || '(empty)' }));
  const ask = `${request}${input.currentSql?.trim() ? `\n\nThe query currently in the editor (modify it if the request is a change to it):\n\`\`\`sql\n${input.currentSql.slice(0, 12000)}\n\`\`\`` : ''}`;
  const messages: Anthropic.MessageParam[] = [...prior, { role: 'user', content: ask }];
  // the API needs alternating roles starting with user
  while (messages.length && messages[0].role !== 'user') messages.shift();

  const steps: string[] = [];
  let lastTested: { sql: string; ok: boolean; error?: string } | null = null;
  let tier: 'balanced' | 'fast' = 'balanced';
  let model = modelFor(tier).id;

  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const forceSubmit = turn === MAX_TURNS - 1;
    let msg: Anthropic.Message;
    try {
      msg = await client.messages.stream({
        model, system, tools: TOOLS, messages,
        tool_choice: forceSubmit ? { type: 'tool', name: 'submit_query' } : { type: 'auto' },
        ...thinkParams(model, tier, 6000, forceSubmit),
      } as Anthropic.MessageStreamParams).finalMessage();
    } catch (e) {
      const m = (e as Error).message;
      if (isNotFound(m)) { if (!markMissing(model, tier)) tier = 'fast'; model = modelFor(tier).id; turn--; continue; }
      if (noteThinkingError(model, m)) { turn--; continue; }
      throw e;
    }
    messages.push({ role: 'assistant', content: msg.content });
    const uses = msg.content.filter((c): c is Anthropic.ToolUseBlock => c.type === 'tool_use');
    const submit = uses.find((u) => u.name === 'submit_query');
    if (submit) {
      const o = submit.input as { sql?: string; title?: string; explanation?: string; assumptions?: string[] };
      const sql = String(o.sql ?? '').trim();
      // final verification: the submitted query must pass the console's guard and run
      let tested = false, error: string | undefined;
      try { await runSql({ sql, author: 'assistant' }); tested = true; } catch (e) { error = (e as Error).message; }
      if (!tested && !forceSubmit && turn < MAX_TURNS - 2) {
        steps.push('Submitted query failed — fixing');
        messages.push({ role: 'user', content: [{ type: 'tool_result', tool_use_id: submit.id, content: `The submitted query failed: ${error}. Fix it, test it, and submit again.`, is_error: true },
          ...uses.filter((u) => u.id !== submit.id).map((u) => ({ type: 'tool_result' as const, tool_use_id: u.id, content: 'skipped' }))] });
        continue;
      }
      log.info({ model, turns: turn + 1, tested }, 'sql helper done');
      return { sql, title: String(o.title ?? 'Custom table'), explanation: String(o.explanation ?? ''), assumptions: Array.isArray(o.assumptions) ? o.assumptions.map(String) : [], tested, error, steps };
    }
    if (!uses.length) {
      // replied in prose (likely a question or refusal): surface it if it contains no query
      const text = msg.content.filter((c): c is Anthropic.TextBlock => c.type === 'text').map((c) => c.text).join('\n').trim();
      messages.push({ role: 'user', content: 'Please write the query now: test it with test_sql and call submit_query. Put any open questions under assumptions.' });
      if (text) steps.push(text.slice(0, 200));
      continue;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const u of uses) {
      const inp = u.input as Record<string, unknown>;
      steps.push(u.name === 'test_sql' ? 'Tested a draft query' : `Looked up values of ${inp.table}.${inp.column}`);
      const out = await runTool(u.name, inp);
      if (u.name === 'test_sql') lastTested = { sql: String(inp.sql ?? ''), ok: !out.startsWith('Error'), error: out.startsWith('Error') ? out : undefined };
      results.push({ type: 'tool_result', tool_use_id: u.id, content: out.slice(0, 12000), is_error: out.startsWith('Error') });
    }
    messages.push({ role: 'user', content: results });
  }
  if (lastTested) return { sql: lastTested.sql, title: 'Custom table', explanation: 'The helper ran out of steps; this is its last tested draft.', assumptions: [], tested: lastTested.ok, error: lastTested.error, steps };
  throw new Error('The SQL helper could not produce a query. Try rephrasing the request.');
}
