import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.ts';

export type Status = 'hearing' | 'working' | 'waiting' | 'done' | 'failed';
/** Something Elio was asked to do or to get a yes for. */
export interface Asked { id: string; kind: 'approval' | 'task'; what: string; state: 'waiting' | 'yes' | 'changed' | 'no' | 'expired' | 'done' | 'failed'; result?: string; receipt?: string; hash?: string }
export interface Step { at: string; text: string; by?: string }
export interface Note {
  id: string; at: string; source: 'voice' | 'email' | 'typed'; status: Status;
  words: string; language: string; audio?: string; answer: string; steps: Step[]; asked: Asked[]; shown: boolean; mail?: string;
}

const db = new DatabaseSync(`${config.dataDir}/say-so.db`);
db.exec(`PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS notes (id TEXT PRIMARY KEY, at TEXT NOT NULL, json TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);

export const newId = () => randomBytes(9).toString('base64url');
export const save = (n: Note) => { db.prepare('INSERT INTO notes (id, at, json) VALUES (?,?,?) ON CONFLICT (id) DO UPDATE SET json = excluded.json').run(n.id, n.at, JSON.stringify(n)); listeners.forEach((f) => f(n)); };
const read = (r: unknown) => (r ? JSON.parse((r as { json: string }).json) as Note : undefined);
export const get = (id: string) => read(db.prepare('SELECT json FROM notes WHERE id = ?').get(id));
export const list = (limit = 60) => db.prepare('SELECT json FROM notes ORDER BY at DESC LIMIT ?').all(limit).map((r) => read(r)!);
export const kv = {
  get: (key: string) => (db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined)?.value,
  set: (key: string, value: string) => { db.prepare('INSERT INTO kv (key, value) VALUES (?,?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, value); },
};

/** Open pages hear about every change at once. */
const listeners = new Set<(n: Note) => void>();
export const onChange = (f: (n: Note) => void) => { listeners.add(f); return () => { listeners.delete(f); }; };
