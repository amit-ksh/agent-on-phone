import type { WebSocket } from 'ws';
import { now, run } from '../db/index.ts';
import { readName, spokenYesNo } from '../signup/person.ts';
import { saveSignup, settleZone, signupOnCall, verifyByCall } from '../signup/index.ts';
import { appendTranscript, updateCall, type CallRow } from './calls.ts';

/** Someone without an account called. Asks their name and for a yes, then hangs up and calls back to prove the number. */
export const signupGreeting = "Hi, I'm kerr, an AI assistant. I don't think we've met yet! Let's get you set up, it only takes a minute. What's your name?";

const offer = (name: string, met = false) => `${met ? `Nice to meet you, ${name}!` : `Got it, ${name}.`} I remember what you tell me so I can do your jobs, other people who use kerr never see it, and I'll call and message you on this number. Shall I create your account? Say yes or no.`;
const MAX_MISSES = 3;

export function handleSignupCall(ws: WebSocket, call: CallRow) {
  let misses = 0, over = false;
  let turn: Promise<void> = Promise.resolve();
  const send = (m: object) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m)); };
  const say = (text: string) => { send({ type: 'text', token: text, last: true }); appendTranscript(call.id, 'assistant', text); };
  const end = (outcome: string, text: string) => { over = true; say(text); updateCall(call.id, { outcome }); setTimeout(() => send({ type: 'end', handoffData: JSON.stringify({ outcome }) }), 1500 + text.length * 65); };
  const missed = (again: string) => (++misses >= MAX_MISSES ? end('signup_unclear', 'Sorry, I\'m having trouble hearing you. Send me "hi" on WhatsApp at this number instead. Goodbye!') : say(again));

  async function hear(text: string): Promise<void> {
    const s = signupOnCall(call.id);
    if (!s || over) return;
    const { phone } = s;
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
    let m: { type?: string; voicePrompt?: string; last?: boolean };
    try { m = JSON.parse(String(raw)); } catch { return; }
    if (m.type !== 'prompt' || m.last === false || !m.voicePrompt || over) return;
    const text = m.voicePrompt;
    appendTranscript(call.id, 'user', text);
    // One at a time, in the order they were said.
    turn = turn.then(() => hear(text)).catch((e) => { console.error('[sign-up call]', (e as Error).message); end('error', 'Sorry, something went wrong on my side. Please call again in a minute. Goodbye.'); });
  });
}
