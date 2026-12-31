import { randomBytes } from 'node:crypto';
import { carryOut, cleanMime, type World } from './agent.ts';
import { kv, newId, type Asked, type Note } from './db.ts';
import { canSay, hear, sayAnswer } from './services.ts';

/**
 * "Try it", for visitors: the same agent with the real Deepgram and the real AI, in a world of its own. It has none of
 * the owner's notes, files, mail or phone. Elio is played by the page, so the visitor gives the yes, and nothing is ever
 * sent, booked or called. Everything is kept in memory only, for an hour.
 */
const HOUR = 3600_000, NOTES_EACH = 8, NOTES_A_DAY = 200, AT_ONCE = 4;
export const MOST_TRY_BYTES = 2 * 1024 * 1024; // about a minute
interface Visitor { at: number; notes: Map<string, Note>; previews: Map<string, string> }
const visitors = new Map<string, Visitor>();
let busy = 0;

export class NotNow extends Error {}
const COOKIE = 'say_so_try';
export const visitorOf = (cookies = '') => { const id = cookies.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1) ?? ''; const v = visitors.get(id); return v && v.at > Date.now() - HOUR ? { id, v } : undefined; };
export function newVisitor() {
  for (const [id, v] of visitors) if (v.at < Date.now() - HOUR) visitors.delete(id);
  if (visitors.size >= 500) throw new NotNow('Many people are trying it right now. Please come back in a while.');
  const id = randomBytes(18).toString('base64url'), v: Visitor = { at: Date.now(), notes: new Map(), previews: new Map() };
  for (const [days, words] of [[3, "Priya's email address is priya@home.example"], [1, 'The plumber said the leak is behind the washing machine, and he can come back on Thursday.']] as const) { const n = blank('voice', words); n.at = new Date(Date.now() - days * 24 * HOUR).toISOString(); n.status = 'done'; n.answer = 'Kept.'; v.notes.set(n.id, n); }
  visitors.set(id, v);
  return { v, cookie: `${COOKIE}=${id}; Path=/api/try; HttpOnly; Secure; SameSite=Lax; Max-Age=3600` };
}
const blank = (source: Note['source'], words = ''): Note => ({ id: newId(), at: new Date().toISOString(), source, status: words ? 'working' : 'hearing', words, language: /\p{Script=Devanagari}/u.test(words) ? 'hi' : 'en', answer: '', steps: [], asked: [], shown: false });

const worldOf = (v: Visitor): World => ({
  name: '', save: () => {}, // it is all in memory, and the page looks every moment
  can: async () => ({ asks: true, remembers: true, sentry: false }),
  find: async (_about, but) => [...v.notes.values()].filter((n) => n.id !== but).slice(-6),
  approval: async (_n, _summary, action) => { const id = `try_${newId()}`, p = (action as { payload: Record<string, unknown> }).payload; v.previews.set(id, p.body ? `${p.subject}\n\n${p.body}` : String(p.goal ?? '')); return { approval_id: id, action_hash: 'demo' }; },
  task: async (n) => { const id = `try_${newId()}`; setTimeout(() => settle(n, id, 'done', 'In the demo nothing is really set'), 1800); return { task_id: id }; },
});
function settle(n: Note, id: string, state: Asked['state'], text: string) {
  const a = n.asked.find((x) => x.id === id);
  if (a?.state !== 'waiting') return false;
  a.state = state; n.steps.push({ at: new Date().toISOString(), text, by: 'agent-o-phone' });
  if (n.status === 'waiting' && !n.asked.some((x) => x.state === 'waiting')) n.status = 'done';
  return true;
}

/** Counted over restarts too, so nobody can use up the owner's credits. */
function count() {
  const key = `try:${new Date().toISOString().slice(0, 10)}`, used = Number(kv.get(key) ?? 0);
  if (used >= NOTES_A_DAY) throw new NotNow("That's all the demo can do today. The film shows the rest, and it is open again tomorrow.");
  if (busy >= AT_ONCE) throw new NotNow('A few people are trying it right this moment. Give it ten seconds.');
  kv.set(key, String(used + 1));
}
export function tryNote(v: Visitor, o: { words?: string; audio?: { bytes: Uint8Array; mime: string } }): Note {
  if (v.notes.size >= NOTES_EACH + 2) throw new NotNow(`That was ${NOTES_EACH} notes, which is as far as the demo goes. Thanks for trying it!`);
  count();
  const n = blank(o.audio ? 'voice' : 'typed', o.words?.slice(0, 600));
  v.notes.set(n.id, n);
  busy++;
  void (async () => {
    if (o.audio) {
      const h = await hear(o.audio.bytes, cleanMime(o.audio.mime));
      Object.assign(n, { words: h.words.slice(0, 600), language: h.language, status: 'working' });
      n.steps.push({ at: new Date().toISOString(), text: h.words ? 'Listened to your note' : 'Heard nothing in it', by: 'deepgram' });
      if (!h.words) { n.status = 'failed'; n.answer = "I couldn't hear any words in that. Please try again."; return; }
    }
    await carryOut(n, worldOf(v));
    if (o.audio) void speakable(n)?.catch(() => {});
    n.status = n.asked.some((a) => a.state === 'waiting') ? 'waiting' : 'done';
  })().catch((e: Error) => { console.error(`[try] ${e.message}`); n.status = 'failed'; n.answer = 'Something went wrong on my side. Please try again.'; }).finally(() => { busy--; });
  return n;
}
/** The visitor plays both parts: they are asked, and they answer. */
export const answerTry = (v: Visitor, note: string, id: string, yes: boolean) => { const n = v.notes.get(note); return !!n && settle(n, id, yes ? 'yes' : 'no', yes ? 'You said yes. Here it would go out, with a signed receipt. In the demo nothing is sent' : 'You said no, so nothing happens'); };
export const viewTry = (v: Visitor) => ({ left: Math.max(0, NOTES_EACH + 2 - v.notes.size), notes: [...v.notes.values()].map((n) => ({ ...n, canSay: canSay(n.language), asked: n.asked.map((a) => ({ ...a, preview: v.previews.get(a.id) })) })) });
const speakable = (n?: Note) => (n?.answer && canSay(n.language) ? sayAnswer(n.id, n.answer.slice(0, 500), n.language) : undefined);
export const sayTry = async (v: Visitor, note: string) => speakable(v.notes.get(note));
