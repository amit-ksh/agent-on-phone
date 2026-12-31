/** The assistant's name, as chosen by the user. Shared by the server and the dashboard, so it must stay browser-safe. */
export const APP_NAME = 'Agent-O-Phone';
/** What the AI calls itself until the user picks another name. */
export const DEFAULT_ASSISTANT_NAME = 'Elio';
/** The app's name the way people type it and speech-to-text writes it: "agent o phone", "AgentOPhone", "agent on phone". */
export const APP_HEARD = "agent[\\s-]*(?:oh?|on|0)?['’]?[\\s-]*phone";
/** Either name, as heard: "Elio" also comes out as "Helio" or "Eleo". Never "hello". */
export const US_HEARD = `(?:${APP_HEARD}|h?ell?[ie]o)`;
const IS_APP = new RegExp(`^${APP_HEARD}$`, 'i');

/** Words that already mean something on a call or in a message; as a name they would be misheard as an answer. */
const RESERVED = new Set(['approve', 'approved', 'cancel', 'edit', 'details', 'yes', 'yeah', 'yep', 'no', 'nope', 'not', 'okay', 'ok', 'stop', 'pause', 'resume', 'status', 'later', 'call', 'skip', 'read', 'continue', 'hello', 'hey', 'hi', 'help', 'one', 'two', 'three', 'me', 'you', 'now', 'code', 'sure', 'send', 'go', 'keep']);

export type NameCheck = { ok: true; name: string } | { ok: false; problem: string };

/**
 * Accepts only names a voice can say and a caller can say back: one or two words of Latin letters
 * (calls are in English), each with a vowel and no unpronounceable run of consonants.
 */
export function checkAssistantName(input: string): NameCheck {
  const name = input.normalize('NFC').trim().replace(/\s+/g, ' ').replace(/’/g, "'");
  const no = (problem: string): NameCheck => ({ ok: false, problem });
  if (!name) return no('Give your assistant a name.');
  if (IS_APP.test(name)) return { ok: true, name: APP_NAME };
  if (/\d/.test(name)) return no('Use letters only. Numbers are hard to say as a name.');
  if (!/^[\p{Script=Latin} '-]+$/u.test(name)) return no("Use English letters only, so it can be said on a call. No emoji or symbols.");
  if (!/^\p{L}+(?:[ '-]\p{L}+)*$/u.test(name) || name.split(/[ '-]/).length > 2) return no('Use one or two words, like "Aria" or "Mary Jane".');
  if (name.length < 2 || name.length > 20) return no('Use between 2 and 20 letters.');
  const plain = name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  for (const word of plain.split(/[ '-]/)) {
    if (RESERVED.has(word)) return no(`"${word}" is something you say to answer on a call. Pick a different name.`);
    if (/(.)\1\1/.test(word)) return no("That can't be said clearly. Avoid repeating a letter three times.");
    // "O'Brien" and "D'Arcy" start with a lone letter; anything else needs a vowel and sayable consonants.
    const lone = word.length === 1 && name.includes("'");
    const sounds = word.replace(/sch|[cgkpst]h|ck|ng/g, 't'); // letters that are said as one sound
    if (!lone && (!/[aeiouyæœøı]/.test(sounds) || /[^aeiouyæœøı]{5,}/.test(sounds) || /^[^aeiouyæœøı]{4,}/.test(sounds))) return no("That can't be said clearly. Try a name you could call out loud, like \"Aria\".");
  }
  return { ok: true, name: name[0]!.toUpperCase() + name.slice(1) };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Drops the name when someone starts or ends by addressing the assistant: "Hey Aria, approve" → "approve".
 * A bare leading name is only dropped on request (`loose`), because "Bill Acme for the work" is not addressed to Bill.
 */
export function withoutName(text: string, name: string, loose = false): string {
  const n = `(?:${escape(name)}|${US_HEARD})`;
  const out = text
    .replace(new RegExp(`^\\s*(?:(?:hey|hi|hello|ok|okay)[\\s,]+${n}\\b[\\s,.:!-]*|${n}${loose ? '\\b[\\s,.:!-]+' : '\\s*[,:.!-]\\s*'})`, 'iu'), '')
    .replace(new RegExp(`,\\s*${n}\\s*[.!?]*\\s*$`, 'iu'), '');
  return out.trim() ? out : text;
}
