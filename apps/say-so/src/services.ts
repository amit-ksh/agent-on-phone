import { ask, connectors, has, ServiceError, type Connector } from './connectors.ts';
import { config } from './config.ts';
import { kv } from './db.ts';

/* ── Deepgram: hearing and speaking ─────────────────────── */

export async function hear(audio: Uint8Array, mime: string): Promise<{ words: string; language: string }> {
  const listen = async (q: Record<string, string>) => {
    const r = await ask('deepgram', `/v1/listen?${new URLSearchParams({ model: 'nova-3', smart_format: 'true', ...q })}`, { method: 'POST', headers: { 'content-type': mime }, body: new Uint8Array(audio), timeoutMs: 120_000 });
    const best = (await r.json() as { results?: { channels?: { detected_language?: string; alternatives?: { transcript?: string; languages?: string[] }[] }[] } }).results?.channels?.[0];
    return { words: best?.alternatives?.[0]?.transcript?.trim() ?? '', language: (best?.alternatives?.[0]?.languages?.[0] ?? best?.detected_language ?? 'en').slice(0, 2) };
  };
  // "multi" follows someone who mixes languages in one sentence, as people do in Hindi and English.
  return listen({ language: 'multi' });
}

const VOICES: Record<string, string> = { en: 'aura-2-thalia-en', es: 'aura-2-celeste-es' };
export const canSay = (language: string) => language in VOICES;
export async function say(text: string, language: string): Promise<Uint8Array> {
  const r = await ask('deepgram', `/v1/speak?model=${VOICES[language]}&encoding=mp3`, { json: { text: text.slice(0, 1900) } });
  return new Uint8Array(await r.arrayBuffer());
}

const spoken = new Map<string, Promise<Uint8Array>>();
/** The answer to a note, spoken once. Asked for as soon as it is written, it is ready when the page wants to play it. */
export function sayAnswer(id: string, text: string, language: string): Promise<Uint8Array> {
  const key = `${id} ${text}`, known = spoken.get(key);
  if (known) return known;
  const made = say(text, language);
  if (spoken.size > 60) spoken.delete(spoken.keys().next().value!);
  spoken.set(key, made);
  made.catch(() => spoken.delete(key));
  return made;
}

/* ── OpenRouter or Fireworks: the AI ────────────────────── */

export interface ToolCall { id: string; function: { name: string; arguments: string } }
export interface Message { role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_calls?: ToolCall[]; tool_call_id?: string }
export interface Tool { type: 'function'; function: { name: string; description: string; parameters: object } }
/** Each connector shows an example of its own; the address of the chat is read from there. */
const chatPath = (c: Connector) => /\/[\w./-]*chat\/completions/.exec(c.snippet.split(c.url)[1] ?? '')?.[0] ?? (c.name === 'fireworks' ? '/inference/v1/chat/completions' : '/api/v1/chat/completions');
export async function think(messages: Message[], tools: Tool[]): Promise<{ message: Message; by: string }> {
  const all = await connectors(), use = (['openrouter', 'fireworks'] as const).filter((n) => all.has(n));
  if (!use.length) throw new Error('no AI is connected');
  let last: unknown;
  for (const name of use) {
    try {
      // It can only act through tools, and has to: left free, a model once said "email sent" without sending anything.
      const r = await ask(name, chatPath(all.get(name)!), { json: { model: config.models[name], messages, tools, tool_choice: 'required', temperature: 0.2, max_tokens: 1500, reasoning_effort: 'low' }, timeoutMs: 100_000 });
      const m = (await r.json() as { choices?: { message?: Message }[] }).choices?.[0]?.message;
      if (m?.tool_calls?.length) return { message: { role: 'assistant', content: m.content ?? null, tool_calls: m.tool_calls }, by: name };
      last = new Error(`${name} used no tool`);
    } catch (e) { last = e; console.error(`[ai] ${(e as Error).message}`); }
  }
  throw last;
}

/* ── Agent-O-Phone: Elio asks for the say-so ────────────── */

export const elio = {
  async approval(summary: string, action: object, callback?: string) {
    const r = await ask('agent-o-phone', '/v1/approvals', { json: { summary: summary.slice(0, 500), action, expires_in: 6 * 3600, ...(callback ? { callback_url: callback } : {}) } });
    return await r.json() as { approval_id: string; status: string; action_hash: string };
  },
  async look(id: string) { return await (await ask('agent-o-phone', `/v1/approvals/${encodeURIComponent(id)}`)).json() as { status: string; receipt: string | null; action_hash: string; edited_payload: unknown; execution: { status?: string; error?: string } | null }; },
  async task(prompt: string) { return await (await ask('agent-o-phone', '/v1/tasks', { json: { prompt, deliver: 'sms' } })).json() as { task_id: string }; },
  async lookTask(id: string) { return await (await ask('agent-o-phone', `/v1/tasks/${encodeURIComponent(id)}`)).json() as { status: string; result: { spoken?: string } | null }; },
  /** Its own sign-in: a code by WhatsApp, text or call. */
  async sendCode(phone: string, via: string) { return ask('agent-o-phone', '/api/signin', { json: { phone, via }, okay: [400, 429] }); },
  async checkCode(phone: string, code: string) { return ask('agent-o-phone', '/api/signin/confirm', { json: { phone, code }, okay: [400, 429] }); },
};

/* ── Pinecone: remembering earlier notes ────────────────── */

const PINECONE = { 'x-pinecone-api-version': '2026-10' };
let ready: Promise<string> | undefined;
/** The index, made at its first use. */
const documents = () => (ready ??= (async () => {
  for (let i = 0; i < 40; i++) {
    const r = await ask('pinecone', `/indexes/${config.index}`, { headers: PINECONE, okay: [404] });
    if (r.status === 404) await ask('pinecone', '/indexes', { headers: PINECONE, okay: [409], json: { name: config.index, deployment: { deployment_type: 'managed', cloud: 'aws', region: 'us-east-1' }, schema: { fields: { about: { type: 'string', embed: { model: 'multilingual-e5-large' } } } } } });
    else if ((await r.json() as { status?: { ready?: boolean } }).status?.ready) return `/indexes/${config.index}/namespaces/notes/documents`;
    await new Promise((x) => setTimeout(x, 2000));
  }
  throw new Error('the memory did not get ready');
})().catch((e) => { ready = undefined; throw e; }));
export const memory = {
  async keep(id: string, about: string) { await ask('pinecone', `${await documents()}/upsert`, { headers: PINECONE, json: { documents: [{ _id: id, about: about.slice(0, 1800) }] } }); },
  /** Ids of notes, the likest first. */
  async find(about: string): Promise<string[]> {
    const r = await ask('pinecone', `${await documents()}/search`, { headers: PINECONE, json: { score_by: [{ type: 'embed', fields: ['about'], query: about.slice(0, 1800) }], top_k: 25, include_fields: [] } });
    return ((await r.json() as { matches?: { _id: string }[] }).matches ?? []).map((m) => m._id);
  },
};

/* ── Box: the file of each note ─────────────────────────── */

const FOLDER = 'Say-So';
async function folder(): Promise<string> {
  const known = kv.get('box-folder');
  if (known) return known;
  const r = await ask('box', '/2.0/folders', { json: { name: FOLDER, parent: { id: '0' } }, okay: [409] });
  const b = await r.json() as { id?: string; context_info?: { conflicts?: { id: string }[] | { id: string } } };
  const there = b.context_info?.conflicts, id = b.id ?? (Array.isArray(there) ? there[0]?.id : there?.id);
  if (!id) throw new Error('Box gave no folder');
  kv.set('box-folder', id);
  return id;
}
/** Only ever into its own folder. */
export async function toBox(name: string, bytes: Uint8Array | string, mime: string) {
  const form = new FormData();
  form.set('attributes', JSON.stringify({ name, parent: { id: await folder() } }));
  form.set('file', new Blob([typeof bytes === 'string' ? bytes : new Uint8Array(bytes)], { type: mime }), name);
  await ask('box', '/upload/files/content', { method: 'POST', body: form, okay: [409] });
}

/* ── Tigris: the recordings ─────────────────────────────── */

let made: Promise<unknown> | undefined;
/** The bucket, made at its first use. One that is already ours answers the same. */
const bucket = () => (made ??= ask('tigris', `/${config.bucket}`, { method: 'PUT', okay: [409] }).catch((e) => { made = undefined; throw e; }));
export const store = {
  put: async (key: string, bytes: Uint8Array, mime: string) => (await bucket(), ask('tigris', `/${config.bucket}/${key}`, { method: 'PUT', headers: { 'content-type': mime }, body: new Uint8Array(bytes) })),
  get: async (key: string) => new Uint8Array(await (await ask('tigris', `/${config.bucket}/${key}`)).arrayBuffer()),
};

/* ── AgentMail: voice notes by email, and the answer back ── */

export interface Mail { message_id: string; from?: string; subject?: string; text?: string; extracted_text?: string; labels?: string[]; attachments?: { attachment_id: string; filename?: string; content_type?: string; size?: number }[]; authentication_results?: { dmarc?: string; dkim?: string; dkim_domain?: string } | null }
const at = (id: string) => encodeURIComponent(id);
export const mail = {
  async inbox(): Promise<string> {
    let id = kv.get('inbox');
    if (!id) {
      id = (await (await ask('agentmail', '/v0/inboxes', { json: { display_name: 'Say-So', client_id: 'say-so' } })).json() as { inbox_id: string }).inbox_id;
      kv.set('inbox', id);
    }
    // Told at once when something arrives, which also wakes a sleeping Sprite.
    const hook = `${config.publicUrl}/webhook/agentmail`;
    if (config.publicUrl && kv.get('mail-hook') !== hook) await ask('agentmail', `/v0/inboxes/${at(id)}/webhooks`, { json: { url: hook, event_types: ['message.received'] }, okay: [409] }).then(() => kv.set('mail-hook', hook), (e: Error) => console.error(`[mail] ${e.message}`));
    return id;
  },
  async newest(): Promise<Mail[]> { return ((await (await ask('agentmail', `/v0/inboxes/${at(await mail.inbox())}/messages?limit=20`)).json()) as { messages?: Mail[] }).messages ?? []; },
  async open(id: string): Promise<Mail> { return await (await ask('agentmail', `/v0/inboxes/${at(await mail.inbox())}/messages/${at(id)}`)).json() as Mail; },
  async file(id: string, attachment: string): Promise<Uint8Array> {
    const r = await ask('agentmail', `/v0/inboxes/${at(await mail.inbox())}/messages/${at(id)}/attachments/${at(attachment)}`);
    if (!/json/.test(r.headers.get('content-type') ?? '')) return new Uint8Array(await r.arrayBuffer());
    const { download_url } = await r.json() as { download_url: string };
    return new Uint8Array(await (await fetch(download_url, { signal: AbortSignal.timeout(60_000) })).arrayBuffer());
  },
  /** Only as an answer to the owner's own message, so it can't write to anybody else. */
  async answer(id: string, text: string) { await ask('agentmail', `/v0/inboxes/${at(await mail.inbox())}/messages/${at(id)}/reply`, { json: { to: [config.ownerEmail], text } }); },
};

/* ── Sentry: "is anything broken?" ──────────────────────── */

export async function brokenThings(): Promise<string> {
  const orgs = await (await ask('sentry', '/api/0/organizations/')).json() as { slug: string }[];
  const found = await Promise.all(orgs.slice(0, 3).map(async (o) => (await (await ask('sentry', `/api/0/organizations/${at(o.slug)}/issues/?query=is%3Aunresolved&statsPeriod=24h&limit=5`)).json() as { title: string; count: string; userCount: number; project?: { name: string }; lastSeen: string }[])));
  const issues = found.flat();
  return issues.length ? issues.map((i) => `${i.project?.name ?? 'app'}: ${i.title.slice(0, 160)} (${i.count} times, ${i.userCount} people, last ${i.lastSeen})`).join('\n') : 'No unresolved errors in the last 24 hours.';
}

/** Something that is nice to have must never stop a note. */
export async function ifThere<T>(name: Parameters<typeof has>[0], run: () => Promise<T>): Promise<T | undefined> {
  if (!await has(name)) return undefined;
  try { return await run(); } catch (e) { console.error(`[${name}] ${e instanceof ServiceError ? e.message : (e as Error).message}`); return undefined; }
}
