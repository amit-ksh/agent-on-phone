import type { WebSocket } from 'ws';
import { now, run } from '../db/index.ts';
import { readName, spokenYesNo } from '../signup/person.ts';
import { saveSignup, settleZone, signupOnCall, verifyByCall } from '../signup/index.ts';
import { appendTranscript, updateCall, type CallRow } from './calls.ts';
import { countDemo, demoLeft, startDemo, wantsToSee } from './demo.ts';
import { speaker } from './speaker.ts';
import { speakingMs } from './turns.ts';

/** Someone without an account called. Asks their name and for a yes, then hangs up and calls back to prove the number. */
export const signupGreeting = "Hi, I'm Elio, the AI assistant from Agent-O-Phone. I don't think we've met yet! What's your name? Or just say \"show me\", and I'll show you what I can do first.";
/** For someone who can't get an account now, such as a hidden number. */
export const demoGreeting = "Hi, I'm Elio, the AI assistant from Agent-O-Phone. I can't open an account for this number right now, but I can show you what I do. It takes two minutes. Shall I?";

const offer = (name: string, met = false) => `${met ? `Nice to meet you, ${name}!` : `Got it, ${name}.`} I remember what you tell me so I can do your jobs, other people who use Agent-O-Phone never see it, and I'll call and message you on this number. Shall I create your account? Say yes or no.`;
const MAX_MISSES = 3;
const PATIENCE_MS = 20_000;

export function handleSignupCall(ws: WebSocket, call: CallRow) {
  let misses = 0, over = false, nudged = false, shown = false;
  let demo: ReturnType<typeof startDemo> | undefined, quiet: NodeJS.Timeout | undefined;
  const known = !!signupOnCall(call.id), from = signupOnCall(call.id)?.phone ?? 'hidden';
  let turn: Promise<void> = Promise.resolve();
  const send = (m: object) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const listen = (after: string) => { clearTimeout(quiet); if (!over) { quiet = setTimeout(silence, speakingMs(after) + PATIENCE_MS); quiet.unref(); } };
  const voice = speaker(ws, () => call.id, listen), { say } = voice;
  function silence() {
    if (nudged) return end('signup_silent', "I'll let you go. Call me any time. Goodbye!");
    nudged = true;
    say('Are you still there?');
  }
  const show = () => {
    if (!demoLeft(from)) return known ? say("I've shown you that a few times today, so let's do it for real. What's your name?") : end('demo_limit', "I've shown that a few times today, so please try again tomorrow. Goodbye!");
    countDemo(from);
    demo = startDemo({ say, done: () => {
      demo = undefined;
      shown = true;
      if (!known) return end('demo', 'Thanks for trying me. Goodbye!');
      // Started over, so a yes said in the demo is never a yes to an account.
      saveSignup(from, { step: 'name', name: null });
      say("Would you like your own account? If so, what's your name?");
    } });
  };
  const end = (outcome: string, text: string) => { over = true; clearTimeout(quiet); say(text); updateCall(call.id, { outcome }); setTimeout(() => send({ type: 'end', handoffData: JSON.stringify({ outcome }) }), 1500 + text.length * 65); };
  const missed = (again: string) => (++misses >= MAX_MISSES ? end('signup_unclear', 'Sorry, I\'m having trouble hearing you. Send me "hi" on WhatsApp at this number instead. Goodbye!') : say(again));

  async function hear(text: string): Promise<void> {
    const s = signupOnCall(call.id);
    if (over) return;
    if (demo) return demo.hear(text);
    if (!s) return known ? undefined : wantsToSee(text) || spokenYesNo(text) === 'yes' ? show() : spokenYesNo(text) === 'no' ? end('demo_declined', 'No problem. Goodbye!') : missed('Shall I show you what I do? Say yes or no.');
    const { phone } = s;
    if ((s.step === 'name' || s.step === 'agree') && wantsToSee(text)) return show();
    if (shown && s.step === 'name') {
      const answer = spokenYesNo(text);
      if (answer === 'no') { run('DELETE FROM signups WHERE phone = ?', phone); return end('demo', 'No problem, thanks for trying me. Call any time. Goodbye!'); }
      if (answer === 'yes') return say("Lovely! What's your name?");
    }
    if (s.step === 'name') {
      const name = await readName(text);
      if (!name) return missed("Sorry, I didn't catch that. What's your first name?");
      misses = 0;
      saveSignup(phone, { name, step: 'agree' });
      return say(offer(name, true));
    }
    if (s.step === 'agree') {
      const answer = spokenYesNo(text);
      // "No, it's Amit" corrects the name; it isn't a no to the account.
      const other = answer !== 'yes' && /\b(it'?s|name|call me)\b/i.test(text) ? await readName(text) : null;
      if (other) { saveSignup(phone, { name: other }); return say(offer(other)); }
      if (answer === 'no') { run('DELETE FROM signups WHERE phone = ?', phone); return end('signup_declined', "No problem, I've forgotten you. Call any time. Goodbye!"); }
      if (answer !== 'yes') return missed('Shall I create your account? Please say yes or no.');
      misses = 0;
      saveSignup(phone, { agreed_at: now() });
      if (!(await settleZone(phone))) return say('Great. Which city are you in? I need your time zone for reminders.');
      return callBack(phone);
    }
    if (s.step === 'city') return (await settleZone(phone, text)) ? callBack(phone) : missed("I don't know that place. Which big city is near you?");
  }

  async function callBack(phone: string) {
    const said = await verifyByCall(phone, 12);
    return said.startsWith('Last step')
      ? end('signup_callback', "Great. Last step: I'll hang up now and call you right back, to make sure this is your number. Pick up and press 1. Talk in a moment!")
      : end('signup_whatsapp', `${said} Goodbye!`);
  }

  ws.on('message', (raw) => {
    let m: { type?: string; voicePrompt?: string; last?: boolean; digit?: string; name?: string; value?: string };
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type === 'dtmf' && demo && !over) { appendTranscript(call.id, 'user', `[pressed ${m.digit}]`); listen(''); return void demo.key(String(m.digit)); }
    if (m.type === 'info' && m.name === 'clientSpeaking' && !over) return listen(m.value === 'off' ? '' : 'x'.repeat(400));
    if (m.type !== 'prompt' || m.last === false || !m.voicePrompt || over) return;
    const text = m.voicePrompt;
    nudged = false;
    clearTimeout(quiet);
    voice.heard();
    appendTranscript(call.id, 'user', text);
    // One at a time, in the order they were said.
    turn = turn.then(() => hear(text)).catch((e) => { console.error('[sign-up call]', (e as Error).message); end('error', 'Sorry, something went wrong on my side. Please call again in a minute. Goodbye.'); });
  });
  ws.on('close', () => { over = true; clearTimeout(quiet); voice.close(); });
  listen(signupGreeting);
}
