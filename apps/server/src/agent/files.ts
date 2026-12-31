import { toFile } from 'context.dev';
import { extractText } from 'unpdf';
import type { ParseHandleParams } from 'context.dev/resources/parse';
import { config } from '../config.ts';
import { contextDev } from './web.ts';

/** `bytes` is kept for files that can be stored and sent on; `text` is what they say ('' if it can't be read). */
export interface InboundFile { name: string; text: string; bytes?: Uint8Array; mime?: string }

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MIN_PDF_TEXT = 40; // less than this means a scan: it needs OCR

/** Files Agent-O-Phone can read, by content type. Anything else is ignored. */
const TYPES: Record<string, NonNullable<ParseHandleParams['extension']>> = {
  'application/pdf': 'pdf',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/rtf': 'rtf', 'text/rtf': 'rtf',
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/tiff': 'tiff',
};
const BY_NAME = new Set<string>(Object.values(TYPES));

/** Mail clients often send documents as application/octet-stream, so fall back to the file name. */
function typeOf(name: string, contentType: string) {
  const type = contentType.split(';')[0]!.trim().toLowerCase();
  if (TYPES[type]) return TYPES[type];
  if (type.startsWith('text/')) return 'txt' as const;
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  if (ext === 'txt' || ext === 'md') return 'txt' as const;
  return BY_NAME.has(ext) ? (ext as NonNullable<ParseHandleParams['extension']>) : null;
}

const MIME: Record<string, string> = { ...Object.fromEntries(Object.entries(TYPES).map(([mime, ext]) => [ext, mime])), txt: 'text/plain' };

/** The type and a file name with the right ending, or null if it isn't a kind of file Agent-O-Phone handles. */
export function fileKind(name: string, contentType: string) {
  const ext = typeOf(name, contentType);
  return ext && { mime: MIME[ext] ?? 'application/octet-stream', name: /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}.${ext}` };
}

/**
 * The text of a file the user sent, or null if Agent-O-Phone can't read it. PDFs with a text layer and plain text are read
 * here and never leave the server; scans, photos and Office files go to context.dev to be converted.
 */
export async function readFileText(buf: Uint8Array, name: string, contentType: string): Promise<InboundFile | null> {
  const type = typeOf(name, contentType);
  if (!type || !buf.byteLength || buf.byteLength > MAX_FILE_BYTES) return null;
  if (type === 'txt') return { name, text: new TextDecoder().decode(buf).trim() };
  if (type === 'pdf') {
    // extractText takes ownership of the bytes, so give it a copy.
    const text = await extractText(buf.slice(), { mergePages: true }).then((r) => r.text.trim(), () => '');
    if (text.length >= MIN_PDF_TEXT) return { name, text };
  }
  if (!config.CONTEXT_DEV_API_KEY) return null;
  const r = await contextDev().parse.handle(await toFile(buf, name), { extension: type, ocr: true, ...(type === 'pdf' ? { pdf: { start: 1, end: 20 } } : {}) });
  const text = r.markdown.trim();
  return text ? { name, text } : null;
}
