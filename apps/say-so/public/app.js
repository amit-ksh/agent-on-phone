const el = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(props)) if (v !== undefined && v !== false) { if (k in e && !['list', 'style'].includes(k)) e[k] = v; else e.setAttribute(k, v === true ? '' : v); } e.append(...kids.flat().filter((k) => k !== null && k !== undefined && k !== false)); return e; };
const svg = (d) => { const t = document.createElement('template'); t.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`; return t.content.firstChild; };
const ICON = { home: '<path d="M3 11l9-8 9 8v9a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>', notes: '<path d="M4 5h16M4 12h16M4 19h10"/>', plug: '<path d="M9 2v6M15 2v6M6 8h12v3a6 6 0 0 1-12 0zM12 17v5"/>', lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>', mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>', phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>', up: '<path d="M12 19V5M6 11l6-6 6 6"/>', check: '<path d="M5 12l5 5L20 7"/>', key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M17 6l3 3"/>', inbox: '<path d="M3 13h5l2 3h4l2-3h5M5 5h14l2 8v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-5z"/>', spark: '<path d="M12 3v5M12 16v5M3 12h5M16 12h5"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', sound: '<path d="M4 9v6h4l5 4V5L8 9zM17 9a4 4 0 0 1 0 6"/>' };
const icon = (n) => svg(ICON[n]);
const logo = (size, on) => el('span', { className: `logo${on ? ' on-brand' : ''}`, style: `--logo-size:${size}px` }, el('img', { src: '/mark.svg', alt: '' }), el('span', { className: 'logo-word' }, 'Say-So'));
const badge = (kind, words) => el('span', { className: `badge ${kind}` }, words);
let hush; const toast = (words) => { const t = document.getElementById('note'); t.textContent = words; t.hidden = false; clearTimeout(hush); hush = setTimeout(() => { t.hidden = true; }, 5000); };

async function api(path, o = {}) {
  const r = await fetch(path, o.json ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o.json) } : o).catch(() => { throw new Error("I can't be reached right now. Check your connection."); });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401) location.reload();
  if (!r.ok) throw new Error(j.error ?? 'Something went wrong. Please try again.');
  return j;
}

const STATUS = { hearing: ['info', 'Listening'], working: ['info', 'Working'], waiting: ['warn', 'Waiting for your say-so'], done: ['ok', 'Done'], failed: ['danger', "Didn't work"] };
const STATE = { waiting: ['warn', 'Elio will ask you'], yes: ['ok', 'You said yes'], changed: ['ok', 'Changed, then yes'], no: ['', 'You said no'], expired: ['', 'No answer'], done: ['ok', 'Done'], failed: ['danger', "Didn't work"] };
const SERVICES = { deepgram: ['Deepgram', 'Hears your notes and speaks the answers'], fireworks: ['Fireworks', 'Works out what to do'], openrouter: ['OpenRouter', 'Works out what to do'], 'agent-o-phone': ['Agent-O-Phone', 'Asks for your yes, on WhatsApp or a call'], pinecone: ['Pinecone', 'Remembers earlier notes'], box: ['Box', 'Files each note with its receipt'], tigris: ['Tigris', 'Keeps the recordings safe'], agentmail: ['AgentMail', 'Takes voice notes by email'], sentry: ['Sentry', 'Knows whether your apps have errors'] };
const PAGES = { home: ['Home', 'home'], notes: ['Notes', 'notes'], services: ['Services', 'plug'], how: ['How it works', 'lock'] };
const TRY = ["Email Priya that the kitchen is ready", 'Add milk and eggs to my list', 'What did the plumber say?'];
const nameOf = (s) => SERVICES[s]?.[0] ?? s;

const hello = await api('/api/hello');
const S = { notes: new Map(), inbox: '', page: 'home', find: '', show: 'all', spoken: new Set(), rec: null };
const all = () => [...S.notes.values()].sort((a, b) => b.at.localeCompare(a.at));
const waiting = () => all().filter((n) => n.status === 'waiting');
const ago = (at) => { const m = Math.round((Date.now() - Date.parse(at)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(at).toLocaleDateString([], { day: 'numeric', month: 'short' }); };

let playing;
const hearIt = (id) => { playing?.pause(); playing = new Audio(`/api/notes/${id}/answer`); return playing.play().catch(() => {}); };

/* ── One note, like a task in the dashboard ── */
function note(n, mine = true) {
  const tools = el('div', { className: 'note-tools' }), small = (words, name, onclick) => el('button', { className: 'btn btn-secondary btn-sm', type: 'button', onclick }, name && icon(name), words);
  if (mine && n.source === 'voice' && n.status !== 'hearing') tools.append(el('audio', { controls: true, preload: 'none', src: `/api/notes/${n.id}/voice`, 'aria-label': 'Your recording' }));
  if (mine && n.answer && n.canSay) tools.append(small('Hear the answer', 'sound', () => hearIt(n.id)));
  if (mine && n.asked.some((a) => a.hasReceipt)) tools.append(small('Signed receipt', 'key', async (e) => { const b = e.currentTarget; try { const { receipts } = await api(`/api/notes/${n.id}/receipt`); b.replaceWith(el('pre', { className: 'receipt-text', tabIndex: 0 }, receipts.map((r) => `${r.what}\n${r.hash}\n\n${r.receipt}`).join('\n\n'))); } catch (x) { toast(x.message); } }));
  if (mine && n.status === 'done') tools.append(el('button', { className: 'btn btn-ghost btn-sm', type: 'button', onclick: () => api(`/api/notes/${n.id}/show`, { method: 'POST' }).then(() => toast(n.shown ? 'Taken off the front page' : 'On the front page now, without addresses and numbers'), (x) => toast(x.message)) }, n.shown ? 'Take off the front page' : 'Show on the front page'));
  const [kind, words] = STATUS[n.status];
  return el('article', { className: 'note', id: `n-${n.id}`, 'aria-label': `Note: ${n.words.slice(0, 80) || 'listening'}` },
    el('div', { className: 'task-prompt', lang: n.language }, n.words || 'Listening to your note…'),
    el('span', { className: 'caption note-when' }, `${ago(n.at)}${n.source === 'email' ? ' · by email' : n.source === 'voice' ? ' · voice note' : ''}`),
    el('div', { className: 'task-reply' },
      el('div', { className: 'row-between' }, el('span', { className: 'row', style: '--gap:8px' }, el('img', { src: '/mark.svg', alt: '', width: 22, height: 22 }), el('b', { className: 'small', style: 'color:var(--ink);font-weight:500' }, 'Say-So')), badge(kind, words)),
      n.answer && el('p', { className: 'task-answer', lang: n.language }, n.answer),
      n.asked.length > 0 && el('ul', { className: 'asked' }, n.asked.map((a) => { const [k, w] = a.kind === 'task' && a.state === 'waiting' ? ['info', 'Elio is on it'] : STATE[a.state]; return el('li', { className: a.state === 'waiting' && a.kind === 'approval' ? 'is-waiting' : '' }, el('span', {}, a.what), badge(k, w)); })),
      n.steps.length > 0 && el('details', { className: 'steps', open: S.open?.has(n.id) ?? !['done', 'failed'].includes(n.status), ontoggle: (e) => { (S.open ??= new Set())[e.target.open ? 'add' : 'delete'](n.id); } }, el('summary', {}, `${n.steps.length} step${n.steps.length === 1 ? '' : 's'}`), el('ol', { className: 'task-steps' }, n.steps.map((s, i) => el('li', {}, el('span', { className: 'cite' }, i + 1), el('span', {}, s.text), s.by && el('span', { className: 'by' }, nameOf(s.by)))))),
      tools.children.length > 0 && tools));
}
const empty = (name, title, words) => el('div', { className: 'empty' }, icon(name), el('p', { className: 'h4' }, title), el('p', { className: 'caption', style: 'max-width:42ch' }, words));

/* ── Talking ── */
async function talk() {
  if (S.rec) return S.rec.stop();
  if (hello.signedIn && S.page !== 'home') { location.hash = '#/home'; await new Promise((r) => setTimeout(r, 60)); }
  let mic; try { mic = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast("I can't use the microphone. Allow it for this page, or type your note."); }
  const type = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find((t) => MediaRecorder.isTypeSupported(t)), parts = [], from = Date.now();
  const rec = S.rec = new MediaRecorder(mic, type ? { mimeType: type } : {}), sound = new AudioContext(), ear = sound.createAnalyser(), wave = new Uint8Array(256);
  sound.createMediaStreamSource(mic).connect(ear);
  rec.ondataavailable = (e) => parts.push(e.data);
  const look = () => { if (S.rec !== rec) return; ear.getByteTimeDomainData(wave); const b = document.getElementById('rec'), t = document.getElementById('rec-title'), s = Math.floor((Date.now() - from) / 1000); b?.setAttribute('aria-pressed', 'true'); b?.style.setProperty('--loud', Math.min(1, Math.max(...wave.map((v) => Math.abs(v - 128))) / 60)); if (t) t.textContent = `Listening… ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; const h = document.getElementById('rec-hint'); if (h) h.textContent = 'Tap again when you are done.'; if (s >= (hello.signedIn ? 600 : 50)) rec.stop(); else requestAnimationFrame(look); };
  rec.onstop = async () => { const kind = rec.mimeType; S.rec = null; mic.getTracks().forEach((t) => t.stop()); void sound.close(); const o = { method: 'POST', headers: { 'content-type': kind }, body: new Blob(parts, { type: kind }) }; if (!hello.signedIn) return tryIt(o, true); draw(); try { const n = await api('/api/notes', o); S.spoken.add(n.id); put(n); } catch (e) { toast(e.message); } };
  rec.start(); look();
}
async function type(words) { if (!words.trim()) return; try { put(await api('/api/notes', { json: { words } })); if (S.page !== 'home') location.hash = '#/home'; } catch (e) { toast(e.message); } }

/* ── Pages ── */
const service = (id) => el('li', { className: 'service' }, el('span', { className: `tile${hello.connected.includes(id) ? ' on' : ''}`, 'aria-hidden': 'true' }, nameOf(id)[0]), el('span', {}, nameOf(id), el('span', { className: 'caption' }, SERVICES[id][1])), el('span', { className: `status ${hello.connected.includes(id) ? 'ok' : ''}` }, el('span', { className: 'dot' }), hello.connected.includes(id) ? 'On' : 'Off'));
const services = () => Object.keys(SERVICES).filter((s) => s !== 'openrouter' || hello.connected.includes(s));
const locks = () => el('div', { className: 'two-col locks' },
  el('section', { className: 'card stack' }, icon('key'), el('h3', { className: 'h3' }, 'The agent has no keys'), el('p', {}, 'It lives on a Fly Sprite. Every service is reached through a connector, and Fly keeps the key. Nothing it reads can talk it into leaking one.')),
  el('section', { className: 'card stack' }, icon('lock'), el('h3', { className: 'h3' }, 'The agent has no say'), el('p', {}, 'An email or a call waits until Elio has asked you, on WhatsApp or on the phone. Your yes is checked by fixed rules, never by AI, and leaves a signed receipt.')));
const head = (title, lead) => el('div', { className: 'page-head' }, el('div', {}, el('h1', { className: 'h1', id: 'page-title', tabIndex: -1 }, title), lead && el('p', { className: 'muted', style: 'margin-top:8px;max-width:64ch' }, lead)));

const VIEW = {
  home() {
    const h = new Date().getHours(), box = el('textarea', { rows: 2, maxLength: 4000, placeholder: 'Or type it. For example: "Email Priya that the kitchen is ready"', 'aria-label': 'Type a note' }), send = el('button', { className: 'send', type: 'submit', 'aria-label': 'Send', disabled: true }, icon('up'));
    const go = () => { const w = box.value; box.value = ''; send.disabled = true; void type(w); };
    box.oninput = () => { send.disabled = !box.value.trim(); }; box.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } };
    const wait = waiting(), recent = all().slice(0, 6), steps = all().flatMap((n) => n.steps).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 6);
    return el('div', { className: 'page' },
      el('div', { className: 'page-head' }, el('div', {}, el('p', { className: 'muted' }, new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })), el('h1', { className: 'h1', id: 'page-title', tabIndex: -1 }, `Good ${h < 12 ? 'morning' : h < 18 ? 'afternoon' : 'evening'}${hello.name ? `, ${hello.name}` : ''}.`), el('p', { className: 'muted', style: 'margin-top:6px' }, wait.length ? `${wait.length} ${wait.length === 1 ? 'note is' : 'notes are'} waiting for your say-so.` : 'What should I take care of?'))),
      el('div', { className: 'home-grid' },
        el('div', { className: 'stack', style: '--gap:var(--s-6)' },
          el('section', { className: 'card brand talk', 'aria-label': 'New voice note' }, el('button', { id: 'rec', className: 'rec', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Record a voice note', onclick: talk }, icon('mic')), el('div', {}, el('h2', { className: 'h3', id: 'rec-title' }, 'Tap and talk'), el('p', { id: 'rec-hint', 'aria-live': 'polite' }, 'In English, Hindi or a mix. Nothing leaves without your yes.'))),
          el('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); go(); } }, box, el('div', { className: 'tools' }, TRY.map((t) => el('button', { className: 'btn btn-secondary btn-sm', type: 'button', onclick: () => { box.value = t; send.disabled = false; box.focus(); } }, t)), el('span', { className: 'spacer' }), el('span', { className: 'caption enter-hint' }, 'Enter to send'), send)),
          el('section', { 'aria-labelledby': 'h-new' }, el('div', { className: 'row-between', style: 'margin-bottom:var(--s-4)' }, el('h2', { className: 'h3', id: 'h-new' }, 'Your notes'), el('a', { className: 'link small', href: '#/notes' }, 'All notes')), recent.length ? el('div', { id: 'list' }, recent.map((n) => note(n))) : empty('mic', 'No notes yet', 'Tap the button and say what you need. I prepare it, and Elio asks you before anything is sent.'))),
        el('aside', { className: 'rail', 'aria-label': 'At a glance' },
          el('section', { className: 'card' }, el('div', { className: 'row-between', style: 'margin-bottom:var(--s-3)' }, el('h2', { className: 'h4' }, 'Services'), el('a', { className: 'small', href: '#/services', style: 'color:var(--ink)' }, 'See all')), el('ul', {}, services().slice(0, 5).map(service))),
          S.inbox && el('section', { className: 'card stack', style: '--gap:6px' }, el('h2', { className: 'h4' }, 'By email'), el('p', { className: 'caption' }, 'Mail a recording from your own address to'), el('p', { className: 'mono', style: 'color:var(--ink);overflow-wrap:anywhere' }, S.inbox)),
          steps.length > 0 && el('section', { className: 'card' }, el('h2', { className: 'h4' }, 'Recent activity'), el('ul', { className: 'timeline' }, steps.map((s) => el('li', {}, el('span', { className: `node${/yes|done|Done/.test(s.text) ? ' ok' : ''}` }, icon(/yes|done|Done/.test(s.text) ? 'check' : 'spark')), el('span', { className: 'what' }, s.text), el('span', { className: 'when' }, ago(s.at)))))))));
  },
  notes() {
    const words = S.find.trim().toLowerCase(), found = all().filter((n) => (S.show === 'all' || (S.show === 'waiting' ? n.status === 'waiting' : n.status === 'done')) && (!words || `${n.words} ${n.answer} ${n.asked.map((a) => a.what).join(' ')}`.toLowerCase().includes(words)));
    return el('div', { className: 'page' }, head('Notes', 'Everything you said, what became of it, and the receipt for each yes.'),
      el('div', { className: 'tabs', role: 'tablist', 'aria-label': 'Which notes' }, [['all', `All (${all().length})`], ['waiting', `Waiting (${waiting().length})`], ['done', 'Done']].map(([k, w]) => el('button', { role: 'tab', type: 'button', 'aria-selected': String(S.show === k), onclick: () => { S.show = k; draw(); } }, w))),
      found.length ? el('div', { id: 'list', style: 'max-width:760px' }, found.map((n) => note(n))) : empty('inbox', words ? 'Nothing found' : 'Nothing here', words ? `No note has "${S.find}" in it.` : 'Notes show up here as soon as you leave one.'));
  },
  services: () => el('div', { className: 'page' }, head('Services', 'All of them are reached through Fly Sprites connectors, so there is no key on this computer. One you add in Fly shows up here within a minute.'), el('div', { className: 'grid', style: '--min:300px' }, services().map((s) => el('section', { className: 'card hover' }, el('ul', {}, service(s)))))),
  how: () => el('div', { className: 'page' }, head('Two locks, and you hold both', 'Say-So can prepare anything and send nothing.'), locks(), el('section', { className: 'card stack' }, el('h2', { className: 'h3' }, 'What happens to a note'), el('ol', { className: 'steps-list' }, ['Deepgram writes down what you said, in the language you said it.', 'The AI works out what you want. It can only use an address or number that you gave.', 'Agent-O-Phone asks you for a yes and does exactly what you agreed to, once.', 'The note, the recording and the signed receipt are filed in your Box.'].map((t) => el('li', {}, t))))),
};

/* ── The frame around them ── */
const link = (p, cls = 'nav-item') => el('a', { className: cls, href: `#/${p}`, 'aria-current': S.page === p ? 'page' : undefined }, icon(PAGES[p][1]), PAGES[p][0], p === 'notes' && waiting().length > 0 && el('span', { className: 'count', 'aria-label': `${waiting().length} waiting` }, waiting().length));
const out = async () => { await api('/api/signout', { method: 'POST' }); location.reload(); };
function frame() {
  const find = el('input', { type: 'search', placeholder: 'Search your notes', 'aria-label': 'Search your notes', value: S.find, oninput: (e) => { S.find = e.target.value; if (S.page !== 'notes') { S.keep = true; location.hash = '#/notes'; } else drawPage(); } });
  document.getElementById('app').replaceChildren(el('div', { className: 'shell' }, el('a', { href: '#page-title', className: 'skip-link', onclick: (e) => { e.preventDefault(); document.getElementById('page-title').focus(); } }, 'Skip to content'),
    el('aside', { className: 'side', 'aria-label': 'Sidebar' }, el('div', { className: 'side-top' }, el('a', { href: '#/home', 'aria-label': 'Say-So home' }, logo(23))), el('button', { className: 'btn btn-primary btn-block', type: 'button', onclick: talk }, icon('mic'), 'New voice note', el('kbd', { className: 'kbd' }, 'N')), el('nav', { className: 'sidebar', 'aria-label': 'Main', id: 'nav' }),
      el('div', { className: 'side-bottom' }, el('a', { className: 'usage-mini', href: 'https://agent-o-phone.fly.dev/app', target: '_blank', rel: 'noreferrer' }, el('span', { className: 'row-between small' }, el('span', { style: 'color:var(--ink)' }, 'Elio, by Agent-O-Phone'), el('span', { className: `status ${hello.connected.includes('agent-o-phone') ? 'ok' : ''}` }, el('span', { className: 'dot' }), hello.connected.includes('agent-o-phone') ? 'On' : 'Off')), el('span', { className: 'caption' }, 'Asks for your yes. Open the dashboard')), el('div', { className: 'user-btn' }, el('span', { className: 'avatar', 'aria-hidden': 'true' }, (hello.name || 'Y')[0]), el('span', { className: 'user-name' }, hello.name || 'You'), el('button', { className: 'btn btn-ghost btn-sm', type: 'button', onclick: out }, 'Sign out')))),
    el('div', { className: 'main' }, el('header', { className: 'top' }, el('a', { href: '#/home', className: 'only-small', 'aria-label': 'Say-So home' }, logo(22)), el('label', { className: 'search only-wide' }, icon('search'), find), el('div', { className: 'row top-right' }, el('a', { className: 'btn btn-secondary btn-sm only-wide', href: 'https://agent-o-phone.fly.dev/app', target: '_blank', rel: 'noreferrer' }, icon('phone'), 'Open Agent-O-Phone'), el('button', { className: 'btn btn-ghost btn-sm only-small', type: 'button', onclick: out }, 'Sign out'))), el('main', { className: 'content', id: 'page' })),
    el('nav', { className: 'tabbar mobile-tabs', 'aria-label': 'Main', id: 'tabs' })));
}
function drawPage() { const at = document.activeElement?.tagName === 'TEXTAREA' ? document.activeElement : null, text = at?.value; document.getElementById('page').replaceChildren(VIEW[S.page]()); const box = document.querySelector('.composer textarea'); if (at && box) { box.value = text; box.oninput(); box.focus(); } }
function draw() {
  document.getElementById('nav').replaceChildren(...Object.keys(PAGES).map((p) => link(p)));
  document.getElementById('tabs').replaceChildren(link('home', ''), link('notes', ''), el('button', { className: 'tab-fab', type: 'button', 'aria-label': 'New voice note', onclick: talk }, el('span', { className: 'fab' }, icon('mic'))), link('services', ''), link('how', ''));
  document.title = `${PAGES[S.page][0]} · Say-So`;
  drawPage();
}
function put(n) {
  const fresh = !S.notes.has(n.id); S.notes.set(n.id, n);
  if (S.spoken.has(n.id) && n.answer && n.canSay && ['done', 'waiting'].includes(n.status)) { S.spoken.delete(n.id); void hearIt(n.id); }
  if (S.rec) return; // not while they talk
  const old = document.getElementById(`n-${n.id}`), busy = [...document.querySelectorAll('.note audio')].some((a) => !a.paused);
  if (busy && old) { const next = note(n); old.querySelector('.task-reply').replaceWith(next.querySelector('.task-reply')); return; }
  draw(); if (fresh) document.getElementById(`n-${n.id}`)?.classList.add('is-new');
}

/* ── For visitors: the same agent, in a world where nothing leaves (src/try.ts) ── */
const T = { left: null, notes: [], timer: 0 };
async function tryIt(o, spoken) {
  try { const r = await api('/api/try', o); if (spoken) S.spoken.add(r.id); Object.assign(T, { left: r.left, notes: r.notes }); drawTry(); follow(); if (innerWidth <= 900) document.getElementById('try-notes').scrollIntoView({ behavior: 'smooth' }); }
  catch (e) { toast(e.message); drawTry(); }
}
function follow() {
  clearTimeout(T.timer);
  if (!T.notes.some((n) => ['hearing', 'working'].includes(n.status) || n.asked.some((a) => a.kind === 'task' && a.state === 'waiting'))) return;
  T.timer = setTimeout(async () => { try { const r = await api('/api/try'), before = JSON.stringify(T.notes); Object.assign(T, r); if (JSON.stringify(T.notes) !== before) drawTry(); } catch { /* the next look may work */ } follow(); }, 600);
}
/** Elio, played by the page. */
const elioAsks = (n, a) => el('div', { className: 'elio' }, el('div', { className: 'elio-head' }, el('img', { src: '/mark.svg', alt: '', width: 26, height: 26 }), el('b', {}, 'Elio'), el('span', { className: 'caption' }, 'would now ask you on WhatsApp or by phone')), el('p', { className: 'elio-ask' }, `Should I do this? ${a.what}`), a.preview && el('blockquote', {}, a.preview), el('div', { className: 'row', style: '--gap:8px' }, [['YES', true], ['NO', false]].map(([w, yes]) => el('button', { className: `btn btn-sm ${yes ? 'btn-primary' : 'btn-secondary'}`, type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; try { Object.assign(T, await api(`/api/try/${n.id}/answer`, { json: { id: a.id, yes: yes ? 'yes' : 'no' } })); drawTry(); } catch (x) { toast(x.message); } } }, w))));
function tryNote(n) {
  const card = note(n, false), reply = card.querySelector('.task-reply'), wait = n.asked.filter((a) => a.kind === 'approval' && a.state === 'waiting');
  if (n.status === 'waiting') wait.forEach((a) => reply.append(elioAsks(n, a)));
  if (n.answer && n.canSay && n.steps.length) reply.append(el('div', { className: 'note-tools' }, el('button', { className: 'btn btn-secondary btn-sm', type: 'button', onclick: () => tryHear(n.id) }, icon('sound'), 'Hear the answer')));
  return card;
}
const tryHear = (id) => { playing?.pause(); playing = new Audio(`/api/try/${id}/speak`); return playing.play().catch(() => {}); };
function drawTry() {
  const at = document.getElementById('try-notes'); if (!at) return;
  const mine = T.notes.filter((n) => n.steps.length || ['hearing', 'working', 'failed'].includes(n.status)).sort((a, b) => b.at.localeCompare(a.at));
  at.replaceChildren(...mine.map(tryNote));
  for (const n of mine) if (S.spoken.has(n.id) && n.answer && n.canSay) { S.spoken.delete(n.id); void tryHear(n.id); }
  if (!S.rec) { const b = document.getElementById('rec'), title = document.getElementById('rec-title'); b.setAttribute('aria-pressed', 'false'); b.style.removeProperty('--loud'); title.textContent = 'Tap and talk'; document.getElementById('rec-hint').textContent = T.left === 0 ? 'That is as far as the demo goes. Thank you for trying it!' : 'No sign-in. In English, Hindi or a mix, up to a minute.'; }
}
function trySection() {
  const box = el('textarea', { rows: 2, maxLength: 600, placeholder: 'Or type it. For example: "Email Priya that the kitchen is ready"', 'aria-label': 'Type a note to try it' }), send = el('button', { className: 'send', type: 'submit', 'aria-label': 'Send', disabled: true }, icon('up'));
  const go = () => { const words = box.value.trim(); if (!words) return; box.value = ''; send.disabled = true; void tryIt({ json: { words } }); };
  box.oninput = () => { send.disabled = !box.value.trim(); }; box.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); go(); } };
  return el('section', { className: 'stack', style: '--gap:var(--s-5)', id: 'try', 'aria-labelledby': 'h-try' },
    el('div', {}, el('h2', { className: 'h2', id: 'h-try' }, 'Try it'), el('p', { className: 'muted', style: 'margin-top:8px;max-width:66ch' }, "This is the real agent, with Deepgram and the AI, in a world of its own. You play its owner, and you are the one who says yes. Nothing is ever sent, called or booked.")),
    el('div', { className: 'try-grid' },
      el('div', { className: 'stack' }, el('div', { className: 'card brand talk' }, el('button', { id: 'rec', className: 'rec', type: 'button', 'aria-pressed': 'false', 'aria-label': 'Record a voice note', onclick: talk }, icon('mic')), el('div', {}, el('h3', { className: 'h3', id: 'rec-title' }, 'Tap and talk'), el('p', { id: 'rec-hint', 'aria-live': 'polite' }, 'No sign-in. In English, Hindi or a mix, up to a minute.'))),
        el('form', { className: 'composer', onsubmit: (e) => { e.preventDefault(); go(); } }, box, el('div', { className: 'tools' }, ['Email Priya that the kitchen is ready', 'What did the plumber say?', 'कल सुबह नौ बजे गैस वाले को फ़ोन करने की याद दिलाना'].map((w) => el('button', { className: 'btn btn-secondary btn-sm', type: 'button', onclick: () => { box.value = w; go(); box.focus(); } }, w)), el('span', { className: 'spacer' }), send)),
        el('p', { className: 'caption' }, "It already knows Priya's address and what the plumber said, from two earlier notes. Try an address you never gave it: it will refuse. Your notes are kept in memory for an hour, then gone; Deepgram and Fireworks work on them.")),
      el('div', { id: 'try-notes', 'aria-live': 'polite' })));
}

/* ── The front page ── */
function front() {
  let phone = '';
  const error = el('p', { className: 'error-text', role: 'alert' }), card = el('section', { className: 'card stack' });
  const send = async (via) => { error.textContent = ''; try { await api('/api/code', { json: { phone, via } }); byCode(via); } catch (e) { error.textContent = e.message; } };
  const field = (label, hint, input) => el('div', { className: 'field' }, el('label', { htmlFor: input.id }, label), input, el('p', { className: 'hint' }, hint));
  const byPhone = () => { const i = el('input', { id: 'phone', className: 'input', type: 'tel', autocomplete: 'tel', placeholder: '+91 98765 43210', value: phone }); const read = () => { phone = i.value.replace(/[^\d+]/g, ''); if (/^\+\d{8,15}$/.test(phone)) return true; error.textContent = 'Write it with the country code, like +91 98765 43210.'; }; card.replaceChildren(el('h2', { className: 'h3' }, "It's my agent"), el('form', { className: 'stack', noValidate: true, onsubmit: (e) => { e.preventDefault(); if (read()) void send('message'); } }, field('Phone number', 'The number you use with Agent-O-Phone.', i), error, el('button', { className: 'btn btn-primary btn-block' }, 'Send me a code'))); };
  const byCode = (via) => { const i = el('input', { id: 'code', className: 'input', inputMode: 'numeric', autocomplete: 'one-time-code', maxLength: 7 }); card.replaceChildren(el('h2', { className: 'h3' }, 'Enter your code'), el('form', { className: 'stack', noValidate: true, onsubmit: async (e) => { e.preventDefault(); error.textContent = ''; try { await api('/api/signin', { json: { phone, code: i.value.replace(/\s/g, '') } }); location.hash = ''; location.reload(); } catch (x) { error.textContent = x.message; } } }, el('p', { className: 'caption', role: 'status' }, via === 'call' ? 'If this is your agent, Elio is calling you with 6 digits.' : 'If this is your agent, Agent-O-Phone sent you 6 digits.'), field('6-digit code', 'It works for 10 minutes.', i), error, el('button', { className: 'btn btn-primary btn-block' }, 'Sign in'), el('div', { className: 'row-between' }, el('button', { className: 'btn btn-ghost btn-sm', type: 'button', onclick: byPhone }, 'Change number'), el('button', { className: 'btn btn-ghost btn-sm', type: 'button', onclick: () => send('call') }, 'Call me with the code')))); i.focus(); };
  byPhone();
  document.getElementById('app').replaceChildren(el('div', { className: 'front' }, el('header', { className: 'hero' }, el('nav', { 'aria-label': 'Top' }, logo(28, true), el('a', { className: 'btn btn-glass btn-sm', href: 'https://github.com/amit-ksh/agent-on-phone/tree/hackmas-say-so/apps/say-so', target: '_blank', rel: 'noreferrer' }, 'See the code')), el('div', { className: 'hero-grid' }, el('div', {}, el('h1', { className: 'display' }, "Say it, and it's done.", el('br'), 'On your say-so.'), el('p', { className: 'lede' }, 'Leave a voice note, in English, Hindi or a mix. Your agent does the work, and Elio asks you for a yes, by message or phone, before anything is sent.'), el('p', { style: 'margin-top:var(--s-6)' }, el('a', { className: 'btn btn-glass btn-lg', href: '#try' }, icon('mic'), 'Try it, no sign-in'))), card)),
    el('main', { className: 'front-body' }, trySection(), hello.shown.length > 0 && el('section', { className: 'stack', style: '--gap:var(--s-6)' }, el('h2', { className: 'h2' }, 'A real one'), el('div', { style: 'max-width:720px' }, hello.shown.map((n) => note(n, false)))), el('section', { className: 'stack', style: '--gap:var(--s-6)' }, el('h2', { className: 'h2' }, 'Two locks, and you hold both'), locks()), el('section', { className: 'stack', style: '--gap:var(--s-6)' }, el('h2', { className: 'h2' }, 'Connected now'), el('div', { className: 'grid', style: '--min:290px' }, services().map((s) => el('div', { className: 'card tight' }, el('ul', {}, service(s))))))), el('footer', { className: 'caption' }, 'Built during Hack-mas on Fly Sprites, with Agent-O-Phone.')));
}

if (!hello.signedIn) { front(); void api('/api/try').then((r) => { Object.assign(T, r); drawTry(); follow(); }, () => {}); }
else {
  const load = async () => { const r = await api('/api/notes'); S.inbox = r.inbox ?? ''; r.notes.forEach((n) => S.notes.set(n.id, n)); };
  const page = () => { const p = location.hash.slice(2); S.page = PAGES[p] ? p : 'home'; if (S.keep) S.keep = false; else S.find = ''; draw(); if (!S.find) window.scrollTo(0, 0); };
  await load(); frame(); page(); window.onhashchange = page;
  document.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'n' && !e.ctrlKey && !e.metaKey && !e.altKey && !/INPUT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) { e.preventDefault(); void talk(); } });
  const live = new EventSource('/api/live'); let first = true; live.onmessage = (e) => put(JSON.parse(e.data)); live.onopen = async () => { if (first) { first = false; return; } await load(); if (!S.rec) draw(); };
}
