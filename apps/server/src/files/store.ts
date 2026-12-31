import { createHash } from 'node:crypto';
import type { Attachment } from '@pah/core';
import { ApiError } from '../core/errors.ts';
import { all, newId, now, one, run } from '../db/index.ts';

/**
 * Files the user gave Agent-O-Phone (a resume, a contract), kept so they can be attached to emails and forms.
 *
 * Only files that surely came from the user are kept: WhatsApp (signed, can't be faked), the dashboard and their own
 * Drive. An attachment is part of the approved action by its hash, so what is sent is the exact file they said yes to.
 */
export interface FileRow { id: string; user_id: string; name: string; mime: string; size: number; sha256: string; text: string; source: string; created_at: string }
const META = 'id, user_id, name, mime, size, sha256, text, source, created_at';
const MAX_FILES = 50;

/** A name that is safe to show, say and send: no paths, no control characters. */
export const cleanName = (name: string) => name.replace(/^.*[\\/]/, '').replace(/[\p{C}"<>|:*?]/gu, '').replace(/\s+/g, ' ').trim().slice(-120) || 'file';

export function saveFile(f: { userId: string; name: string; mime: string; bytes: Uint8Array; text: string; source: 'whatsapp' | 'dashboard' | 'googledrive' }): FileRow {
  const sha256 = createHash('sha256').update(f.bytes).digest('hex');
  const name = cleanName(f.name);
  // The same file again keeps one copy, under its newest name.
  const same = one<{ id: string }>('SELECT id FROM files WHERE user_id = ? AND sha256 = ?', f.userId, sha256);
  if (same) {
    run('UPDATE files SET name = ?, created_at = ? WHERE id = ?', name, now(), same.id);
    return getFile(f.userId, same.id)!;
  }
  if (one<{ n: number }>('SELECT COUNT(*) n FROM files WHERE user_id = ?', f.userId)!.n >= MAX_FILES) throw new ApiError(409, 'too_many_files', `You can keep up to ${MAX_FILES} files. Delete one in your dashboard first.`);
  const id = newId('file');
  run('INSERT INTO files (id, user_id, name, mime, size, sha256, text, bytes, source) VALUES (?,?,?,?,?,?,?,?,?)', id, f.userId, name, f.mime, f.bytes.byteLength, sha256, f.text.slice(0, 40_000), f.bytes, f.source);
  return getFile(f.userId, id)!;
}

export const getFile = (userId: string, id: string) => one<FileRow>(`SELECT ${META} FROM files WHERE id = ? AND user_id = ?`, id, userId);
export const listFiles = (userId: string, limit = MAX_FILES) => all<FileRow>(`SELECT ${META} FROM files WHERE user_id = ? ORDER BY created_at DESC LIMIT ?`, userId, limit);
export const deleteFile = (userId: string, id: string) => run('DELETE FROM files WHERE id = ? AND user_id = ?', id, userId).changes === 1;

/** What goes into an action: enough to say what it is, and the hash that pins its exact contents. */
export function attachmentOf(userId: string, id: string): Attachment {
  const f = getFile(userId, id);
  if (!f) throw new ApiError(422, 'unknown_file', `There is no file ${id}.`);
  return { file_id: f.id, name: f.name, size: f.size, sha256: f.sha256 };
}

/** The bytes to send, only if they are still the ones that were approved. */
export function approvedBytes(userId: string, a: Attachment) {
  const f = one<{ bytes: Uint8Array; mime: string }>('SELECT bytes, mime FROM files WHERE id = ? AND user_id = ?', a.file_id, userId);
  if (!f) throw new Error(`${a.name} was deleted, so nothing was sent`);
  if (createHash('sha256').update(f.bytes).digest('hex') !== a.sha256) throw new Error(`${a.name} changed since you approved it, so nothing was sent`);
  return { name: a.name, mime: f.mime, bytes: f.bytes };
}

/**
 * Rebuilds an action's attachments from the stored files. Names, sizes and hashes from an agent or a model are ignored:
 * only the file id counts, and it must be one of this user's files.
 */
export function withFiles<T>(userId: string, action: T): T {
  const a = action as { type?: string; payload?: { attachments?: unknown } };
  if (a?.type !== 'send_email' || a.payload?.attachments == null) return action;
  const ids = (Array.isArray(a.payload.attachments) ? a.payload.attachments : []).map((x: unknown) => String((x as { file_id?: unknown })?.file_id ?? x));
  const { attachments: _drop, ...payload } = a.payload;
  return { ...a, payload: ids.length ? { ...payload, attachments: [...new Set(ids)].map((id) => attachmentOf(userId, id)) } : payload } as T;
}
