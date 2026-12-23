import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { config } from '../config.ts';

const serverRoot = fileURLToPath(new URL('../../', import.meta.url));

function openDb(url: string): DatabaseSync {
  const path = url === ':memory:' ? ':memory:' : resolve(serverRoot, url.replace(/^file:/, ''));
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  migrate(db);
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
  if (!userColumns.includes('assistant_name')) db.exec("ALTER TABLE users ADD COLUMN assistant_name TEXT NOT NULL DEFAULT 'kerr'");
  const tasksSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tasks'").get() as { sql: string } | undefined)?.sql ?? '';
  if (tasksSql && !tasksSql.includes("'goal'")) {
    const fresh = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8').match(/CREATE TABLE IF NOT EXISTS tasks \(([\s\S]*?)\n\);/)![1];
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`BEGIN; CREATE TABLE tasks_new (${fresh}\n); INSERT INTO tasks_new SELECT * FROM tasks; DROP TABLE tasks; ALTER TABLE tasks_new RENAME TO tasks; COMMIT;`);
    db.exec('PRAGMA foreign_keys = ON');
  }
}

export const db = openDb(process.env.NODE_ENV === 'test' ? ':memory:' : config.DATABASE_URL);

export const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;

type Row = Record<string, unknown>;
export const one = <T = Row>(sql: string, ...params: unknown[]) => db.prepare(sql).get(...(params as never[])) as T | undefined;
export const all = <T = Row>(sql: string, ...params: unknown[]) => db.prepare(sql).all(...(params as never[])) as T[];
export const run = (sql: string, ...params: unknown[]) => db.prepare(sql).run(...(params as never[]));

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
