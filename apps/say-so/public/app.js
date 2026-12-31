const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v); e.append(...kids.filter((k) => k !== null && k !== undefined && k !== false)); return e; };
async function api(path, o = {}) {
  const r = await fetch(path, o.json ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o.json) } : o).catch(() => { throw new Error("I can't be reached right now. Check your connection."); });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) location.reload();
  if (!r.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
  return j;
}

const STATUS = { hearing: 'Listening', working: 'Working', waiting: 'Waiting for your say-so', done: 'Done', failed: "Didn't work" };
const STATE = { waiting: 'Elio will ask you', yes: 'You said yes', changed: 'Changed by you, then yes', no: 'You said no', expired: 'No answer', done: 'Done', failed: "Didn't work" };
const NAMES = { deepgram: 'Deepgram', openrouter: 'OpenRouter', fireworks: 'Fireworks', 'agent-o-phone': 'Agent-O-Phone', box: 'Box', pinecone: 'Pinecone', tigris: 'Tigris', agentmail: 'AgentMail', sentry: 'Sentry' };
const FOR = { deepgram: 'hears and speaks', openrouter: 'thinks', fireworks: 'thinks', 'agent-o-phone': 'asks you by phone', box: 'files the notes', pinecone: 'remembers', tigris: 'keeps recordings', agentmail: 'takes notes by email', sentry: 'watches your apps' };
const badge = (s, words) => el('span', { className: `badge ${{ yes: 'done', changed: 'done', no: 'failed', expired: 'failed' }[s] ?? s}` }, words);

let playing;
const hearIt = (id) => { playing?.pause(); playing = new Audio(`/api/notes/${id}/answer`); return playing.play().catch(() => {}); };
/** Notes that were spoken on this page: the answer is spoken too, once. */
const spoken = new Set();
function card(n, mine) {
  const open = document.querySelector(`#n-${n.id} details`)?.open, tools = el('div', { className: 'tools' });
  if (mine && n.source === 'voice' && n.status !== 'hearing') tools.append(el('audio', { controls: true, preload: 'none', src: `/api/notes/${n.id}/voice`, 'aria-label': 'Your recording' }));
  if (mine && n.answer && n.canSay) tools.append(el('button', { className: 'quiet', onclick: () => hearIt(n.id) }, 'Hear the answer'));
  if (mine && n.asked.some((a) => a.hasReceipt)) tools.append(el('button', { className: 'quiet', onclick: async (e) => { const b = e.currentTarget, { receipts } = await api(`/api/notes/${n.id}/receipt`); b.replaceWith(el('pre', { tabIndex: 0 }, receipts.map((r) => `${r.what}\n${r.hash}\n\n${r.receipt}`).join('\n\n'))); } }, 'Signed receipt'));
  if (mine && n.status === 'done') tools.append(el('button', { className: 'quiet', onclick: () => api(`/api/notes/${n.id}/show`, { method: 'POST' }) }, n.shown ? 'Take off the front page' : 'Show on the front page'));
  return el('article', { className: 'note', id: `n-${n.id}` },
    el('header', {}, el('time', { dateTime: n.at }, `${new Date(n.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}${n.source === 'email' ? ' · by email' : ''}`), badge(n.status, STATUS[n.status])),
    el('p', { className: 'words', lang: n.language }, n.words ? `“${n.words}”` : 'Listening to your note…'),
    n.answer && el('p', { className: 'answer', lang: n.language }, n.answer),
    n.asked.length > 0 && el('ul', { className: 'asked' }, ...n.asked.map((a) => el('li', {}, el('span', {}, a.what), badge(a.state, a.kind === 'task' && a.state === 'waiting' ? 'Elio is on it' : STATE[a.state])))),
    n.steps.length > 0 && el('details', { open: open ?? !['done', 'failed'].includes(n.status) }, el('summary', {}, `${n.steps.length} ${n.steps.length === 1 ? 'step' : 'steps'}`), el('ol', {}, ...n.steps.map((s) => el('li', {}, el('span', {}, s.text), s.by && el('span', { className: 'by' }, NAMES[s.by] ?? s.by))))),
    tools.children.length > 0 && tools);
}
function put(n, mine = true) {
  if (spoken.has(n.id) && n.answer && n.canSay && ['done', 'waiting'].includes(n.status)) { spoken.delete(n.id); void hearIt(n.id); }
  const old = $(`n-${n.id}`), next = card(n, mine);
  if (!old) return $('notes').prepend(next);
  const sound = old.querySelector('audio'), fresh = next.querySelector('audio'); // a recording that plays goes on
  if (sound && fresh) fresh.replaceWith(sound);
  next.style.animation = 'none'; old.replaceWith(next);
}

/* Signing in */
let phone = '';
const say = (id, e) => { $(id).textContent = e?.message ?? e ?? ''; };
async function code(via) { say('s-error'); phone = $('phone').value.replace(/[^\d+]/g, ''); if (!/^\+\d{8,15}$/.test(phone)) return say('s-error', 'Write the number with its country code, like +91 98765 43210.'); try { await api('/api/code', { json: { phone, via } }); $('s-phone').hidden = true; $('s-code').hidden = false; $('code').focus(); } catch (e) { say('s-error', e); } }
$('signin').onsubmit = async (e) => { e.preventDefault(); if (!$('s-phone').hidden) return code('message'); try { await api('/api/signin', { json: { phone, code: $('code').value.trim() } }); location.reload(); } catch (x) { say('s-error', x); } };
$('ring').onclick = () => code('call');
$('again').onclick = () => { $('s-phone').hidden = false; $('s-code').hidden = true; say('s-error'); };
$('out').onclick = async () => { await api('/api/signout', { method: 'POST' }); location.reload(); };

/* Talking */
let rec, from = 0;
async function talk() {
  if (rec) return rec.stop();
  say('t-error');
  let mic; try { mic = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return say('t-error', "I can't use the microphone. Allow it for this page, or type below."); }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)), parts = [];
  rec = new MediaRecorder(mic, type ? { mimeType: type } : {}); rec.ondataavailable = (e) => parts.push(e.data);
  const sound = new AudioContext(), ear = sound.createAnalyser(), wave = new Uint8Array(256); sound.createMediaStreamSource(mic).connect(ear); from = Date.now();
  const tick = () => { if (!rec) return; ear.getByteTimeDomainData(wave); $('rec').style.setProperty('--loud', Math.min(1, Math.max(...wave.map((v) => Math.abs(v - 128))) / 60)); const s = Math.floor((Date.now() - from) / 1000); $('rec-hint').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}. Tap to finish`; if (s >= 600) rec.stop(); else requestAnimationFrame(tick); };
  rec.onstop = async () => { const kind = rec.mimeType; rec = undefined; mic.getTracks().forEach((t) => t.stop()); void sound.close(); $('rec').setAttribute('aria-pressed', 'false'); $('rec-label').textContent = 'Record a voice note'; $('rec-hint').textContent = 'Sending…'; try { const n = await api('/api/notes', { method: 'POST', headers: { 'content-type': kind }, body: new Blob(parts, { type: kind }) }); spoken.add(n.id); put(n); } catch (e) { say('t-error', e); } $('rec-hint').textContent = 'Tap and talk'; };
  rec.start(); $('rec').setAttribute('aria-pressed', 'true'); $('rec-label').textContent = 'Finish the voice note'; tick();
}
$('rec').onclick = talk;
$('type').onsubmit = async (e) => { e.preventDefault(); say('t-error'); const words = $('words').value.trim(); if (!words) return; try { put(await api('/api/notes', { json: { words } })); $('words').value = ''; } catch (x) { say('t-error', x); } };

const hello = await api('/api/hello');
$('shelf').append(...Object.keys(NAMES).filter((n) => hello.connected.includes(n) || n !== 'openrouter').map((n) => el('li', { className: hello.connected.includes(n) ? '' : 'off' }, `${NAMES[n]} · ${hello.connected.includes(n) ? FOR[n] : 'not connected yet'}`)));
if (hello.signedIn) {
  $('hero').hidden = true; $('talk').hidden = false; $('out').hidden = false;
  const { notes, inbox } = await api('/api/notes'); notes.reverse().forEach((n) => put(n));
  if (inbox) $('inbox').textContent = `Or mail a recording to ${inbox}`;
  const live = new EventSource('/api/live'); live.onmessage = (e) => put(JSON.parse(e.data));
  live.onopen = async () => { const { notes } = await api('/api/notes'); notes.reverse().forEach((n) => put(n)); };
} else if (hello.shown.length) { $('notes').append(el('h2', {}, 'A real one')); hello.shown.forEach((n) => $('notes').append(card(n, false))); }
