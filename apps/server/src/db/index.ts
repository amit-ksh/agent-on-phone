import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';
import { addOwnership, dropOwnership } from './ownership.ts';

const serverRoot = fileURLToPath(new URL('../../', import.meta.url));

function openDb(url: string): DatabaseSync {
  const path = url === ':memory:' ? ':memory:' : resolve(serverRoot, url.replace(/^file:/, ''));
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  dropOwnership(db);
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  migrate(db);
  addOwnership(db);
  // Writes don't wait for the disk one by one: that made a busy server 30 times slower. See `runForGood` and `flush`.
  db.exec('PRAGMA synchronous = NORMAL');
  return db;
}

/**
 * Small in-place migrations for databases created by an older schema.sql.
 * SQLite can't change a CHECK constraint, so the table is rebuilt with its rows (the standard 12-step recipe).
 */
function migrate(db: DatabaseSync) {
  const userColumns = (db.prepare('PRAGMA table_info(users)').all() as { name: string }[]).map((c) => c.name);
  const taskColumns = (db.prepare('PRAGMA table_info(tasks)').all() as { name: string }[]).map((c) => c.name);
  if (!taskColumns.includes('urgent')) db.exec('ALTER TABLE tasks ADD COLUMN urgent INTEGER NOT NULL DEFAULT 0');
  if (!userColumns.includes('always_call')) db.exec('ALTER TABLE users ADD COLUMN always_call INTEGER NOT NULL DEFAULT 0');
  if (!userColumns.includes('language_auto')) db.exec('ALTER TABLE users ADD COLUMN language_auto INTEGER NOT NULL DEFAULT 1');
  if (!userColumns.includes('assistant_name')) db.exec("ALTER TABLE users ADD COLUMN assistant_name TEXT NOT NULL DEFAULT 'Elio'");
  if (!userColumns.includes('rules_json')) db.exec("ALTER TABLE users ADD COLUMN rules_json TEXT NOT NULL DEFAULT '{}'");
  if (!taskColumns.includes('state_json')) db.exec('ALTER TABLE tasks ADD COLUMN state_json TEXT');
  if (!userColumns.includes('channel')) db.exec("ALTER TABLE users ADD COLUMN channel TEXT CHECK (channel IN ('whatsapp','sms'))");
  if (!(db.prepare('PRAGMA table_info(jobs)').all() as { name: string }[]).some((c) => c.name === 'user_id')) db.exec('ALTER TABLE jobs ADD COLUMN user_id TEXT');
  rebuildUnless(db, 'tasks', "'goal'");
  rebuildUnless(db, 'goals', "'done'");
  // The app and its AI were both called kerr before. People who never chose a name for their assistant get Elio.
  rebuildUnless(db, 'users', "DEFAULT 'Elio'", { assistant_name: "CASE WHEN assistant_name IN ('kerr','Agent-O-Phone') THEN 'Elio' ELSE assistant_name END" });
  rebuildUnless(db, 'chat', "'assistant'", { role: "CASE role WHEN 'kerr' THEN 'assistant' ELSE role END" });
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8')); // a rebuilt table loses its indexes
}

/** Rebuilds a table from schema.sql, keeping its rows, unless its definition already contains `marker`. `change` says how to copy a column that needs new values. */
function rebuildUnless(db: DatabaseSync, table: 'tasks' | 'goals' | 'users' | 'chat', marker: string, change: Record<string, string> = {}) {
  const sql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table) as { sql: string }).sql;
  if (sql.includes(marker)) return;
  const fresh = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(([\\s\\S]*?)\\n\\);`))![1];
  const columns = (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec(`BEGIN; CREATE TABLE ${table}_new (${fresh}\n); INSERT INTO ${table}_new (${columns.join(', ')}) SELECT ${columns.map((c) => change[c] ?? c).join(', ')} FROM ${table}; DROP TABLE ${table}; ALTER TABLE ${table}_new RENAME TO ${table}; COMMIT;`);
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* nothing was open */ }
    throw e;
  } finally { db.exec('PRAGMA foreign_keys = ON'); }
}

export const db = openDb(process.env.NODE_ENV === 'test' ? ':memory:' : config.DATABASE_URL);

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;

type Row = Record<string, unknown>;
export const one = <T = Row>(sql: string, ...params: unknown[]) => db.prepare(sql).get(...(params as never[])) as T | undefined;
export const all = <T = Row>(sql: string, ...params: unknown[]) => db.prepare(sql).all(...(params as never[])) as T[];
export const run = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...(params as never[]));

/**
 * A write that must survive even a power cut, such as "this email is being sent now", because it stops a second one.
 * Everything written before it is safe with it. Not inside `tx`.
 */
export function runForGood(sql: string, ...params: unknown[]) {
  db.exec('PRAGMA synchronous = FULL');
  try { return run(sql, ...params); } finally { db.exec('PRAGMA synchronous = NORMAL'); }
}
let flushed = 0;
/** Called every second, so a power cut loses at most the last second. A crash of the server alone loses nothing. */
export function flush() {
  const n = one<{ n: number }>('SELECT total_changes() n')!.n;
  if (n === flushed) return;
  runForGood("INSERT OR REPLACE INTO kv (key, value) VALUES ('flushed', ?)", now());
  flushed = one<{ n: number }>('SELECT total_changes() n')!.n;
}

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function audit(e: { userId?: string; approvalId?: string; actionHash?: string; event: string; actor: string; channel?: string; detail?: unknown }) {
  run(
    'INSERT INTO audit_log (user_id, approval_id, action_hash, event, actor, channel, detail_json) VALUES (?,?,?,?,?,?,?)',
    e.userId ?? null, e.approvalId ?? null, e.actionHash ?? null, e.event, e.actor, e.channel ?? null, JSON.stringify(e.detail ?? {}),
  );
}
