import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(here, '..');

// Minimal .env loader (no dependency). Values in server/.env override the shell environment,
// so a stale ANTHROPIC_API_KEY exported in ~/.zshrc can't silently shadow the app's key.
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    const v = m[2].replace(/^["']|["']$/g, '');
    if (v !== '') process.env[m[1]] = v;
  }
}

const env = (k: string, d = '') => process.env[k] ?? d;

export const config = {
  port: Number(env('PORT', '8787')),
  dataDir: path.resolve(ROOT, env('DATA_DIR', 'data')),
  warehousePath: path.resolve(ROOT, env('DATA_DIR', 'data'), 'warehouse.duckdb'),
  appDbPath: path.resolve(ROOT, env('DATA_DIR', 'data'), 'app.duckdb'),
  /** Neon / Postgres connection string. When set, every app table (users, reports, reviews, designs, prefs, config, targets…) lives there. */
  databaseUrl: env('DATABASE_URL') || env('NEON_DATABASE_URL'),
  rawDir: path.resolve(ROOT, env('DATA_DIR', 'data'), 'raw'),
  googleCredentialsFile: env('GOOGLE_APPLICATION_CREDENTIALS', path.join(ROOT, 'config', 'service-account.json')),
  anthropicKey: env('ANTHROPIC_API_KEY'),
  /** 'on' (default) lets the model reason before answering; 'off' disables extended thinking. */
  thinking: env('AI_THINKING', 'on'),
  anthropicModel: env('ANTHROPIC_MODEL', 'claude-sonnet-5-5'),
  jwtSecret: env('JWT_SECRET'),
  teamPassword: process.env.TEAM_PASSWORD ?? '',
  authDisabled: env('AUTH_DISABLED', 'false') === 'true',
  syncCron: env('SYNC_INTERVAL_MINUTES', '60'),
  timezone: 'Asia/Kolkata',
  webDist: path.resolve(ROOT, '..', 'web', 'dist'),
};

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.rawDir, { recursive: true });

// Sign-in tokens are only as safe as this secret, so there is no built-in default. Without a proper JWT_SECRET a
// random one is generated and kept in the data directory: the app stays up and secure, but everyone has to sign in
// again whenever that directory is replaced (e.g. a redeploy without a volume).
export const jwtSecretProblem = !config.jwtSecret ? 'JWT_SECRET is not set' : /^(change-me|replace-with)/.test(config.jwtSecret) || config.jwtSecret.length < 16 ? 'JWT_SECRET is a placeholder or shorter than 16 characters' : '';
if (jwtSecretProblem) {
  const file = path.join(config.dataDir, 'jwt-secret');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(48).toString('base64url'), { mode: 0o600 });
  config.jwtSecret = fs.readFileSync(file, 'utf8').trim();
}

// Hosted deployments: paste the Google service-account JSON into GOOGLE_CREDENTIALS_JSON instead of shipping a file.
// GOOGLE_APPLICATION_CREDENTIALS holding the JSON itself (instead of a path) is accepted the same way.
const inlineJson = process.env.GOOGLE_CREDENTIALS_JSON?.trim()
  || (process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim().startsWith('{') ? process.env.GOOGLE_APPLICATION_CREDENTIALS.trim() : '');
if (inlineJson) {
  const file = path.join(config.dataDir, 'service-account.json');
  fs.writeFileSync(file, inlineJson, { mode: 0o600 });
  config.googleCredentialsFile = file;
}
