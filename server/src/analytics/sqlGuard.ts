/**
 * Decides whether a user- or assistant-written query may run. The query is parsed by DuckDB itself
 * and the resulting syntax tree is inspected, so every table reference is seen however it is written
 * (comma joins, parentheses, comments, quoted names, sub-queries, CTEs). Only curated models can be read.
 */
import { Db } from '../warehouse/db.js';
import { QueryError } from '../semantic/engine.js';

const CURATED = /^(fct|dim|stg)_[a-z0-9_]+$/;
const PLAIN_NAME = /^[a-z_][a-z0-9_]*$/;
/** Table functions that only produce values from their arguments. */
const SAFE_TABLE_FUNCTIONS = new Set(['unnest', 'range', 'generate_series']);
/** Functions that reach files, settings, secrets, the catalog, or run SQL held in a string. */
const UNSAFE_FUNCTION = /^(read_\w+|glob|getenv|getvariable|query|query_table|sniff_csv|current_setting|which_secret|parquet_\w+|duckdb_\w+|pragma_\w+|pg_\w+|sqlite_\w+|iceberg_\w+|delta_\w+|postgres_\w+|mysql_\w+|st_read\w*|write_\w+|nextval|currval|json_execute_serialized_sql|from_substrait\w*|getfile\w*|http_\w+|load_\w+|install_\w+|\w*_scan)$/;

type Node = Record<string, unknown>;

export async function assertSafeSql(db: Db, sql: string): Promise<{ tables: string[] }> {
  const row = await db.one<{ j: string }>(`select json_serialize_sql(?::varchar)::varchar as j`, [sql]);
  const ast = JSON.parse(String(row?.j ?? '{}')) as { error?: boolean; error_type?: string; error_message?: string; statements?: Node[] };
  if (ast.error) {
    throw new QueryError(/only select/i.test(ast.error_message ?? '') ? 'Only SELECT / WITH queries are allowed.' : `Could not read the query: ${ast.error_message ?? 'syntax error'}`);
  }
  if (ast.statements?.length !== 1) throw new QueryError('Only one statement is allowed.');

  const ctes = new Set<string>(), used = new Set<string>();
  const walk = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (!v || typeof v !== 'object') return;
    const n = v as Node;
    const cteMap = (n.cte_map as { map?: { key: string }[] } | undefined)?.map;
    for (const c of cteMap ?? []) ctes.add(String(c.key).toLowerCase());
    if (n.type === 'BASE_TABLE') {
      const path = (n.qualified_name as { path?: string[] } | undefined)?.path ?? [];
      if (n.schema_name || n.catalog_name || path.length > 1) throw new QueryError('Schema-qualified names are not allowed; use the model name (e.g. fct_sales).');
      const name = String(n.table_name ?? path[0] ?? '').toLowerCase();
      if (!name) throw new QueryError('Could not read a table name in the query.');
      used.add(name);
    }
    if (n.type === 'SHOW_REF') throw new QueryError('SHOW / DESCRIBE / SUMMARIZE are not allowed.');
    if (n.type === 'TABLE_FUNCTION') {
      const f = String((n.function as Node | undefined)?.function_name ?? '').toLowerCase();
      if (!SAFE_TABLE_FUNCTIONS.has(f)) throw new QueryError(`Query uses a forbidden keyword or function: ${f || 'table function'}`);
    }
    if (typeof n.function_name === 'string' && UNSAFE_FUNCTION.test(n.function_name.toLowerCase())) {
      throw new QueryError(`Query uses a forbidden keyword or function: ${n.function_name}`);
    }
    Object.values(n).forEach(walk);
  };
  walk(ast.statements);

  // A CTE may not borrow the name of a real table or a file: outside its scope that name would reach the real thing.
  for (const c of ctes) {
    if (!PLAIN_NAME.test(c) || CURATED.test(c) || (await db.tableExists(c))) throw new QueryError(`Choose another name for the WITH query "${c}".`);
  }
  const bad = [...used].filter((t) => !CURATED.test(t) && !ctes.has(t));
  if (bad.length) throw new QueryError(`Only curated models (fct_*, dim_*, stg_*) can be queried. Not allowed: ${bad.join(', ')}`);
  return { tables: [...used].filter((t) => !ctes.has(t)) };
}
