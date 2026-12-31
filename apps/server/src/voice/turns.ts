import { US_HEARD } from '@pah/core';
import { secretIn } from '../memory/index.ts';

/**
 * Small rules for talking on the phone, without AI so they take no time. Twilio decides when someone has stopped
 * speaking (voice/twilio.ts); these catch what it misses.
 */
const lastWord = (t: string) => t.trim().replace(/[.,…–-]+$/, '').split(/\s+/).at(-1)?.toLowerCase() ?? '';
const DANGLING = new Set(('and or but so because to for with the a an my your his her their that which if when at on in of from about um uh umm hmm er like then also is are was plus than into '
  + 'और या लेकिन मगर कि को के की का में से पर तो मेरे मेरी मेरा अपने aur ya lekin ki ko ke mein se par toh mera meri').split(' '));
/** "Ask him how his day was" and "find out where she is" are finished, although "the meeting is" isn't. */
const ASKS_ABOUT = /\b(how|what|where|who|whose|when|which)\b.+\b(is|are|was|were)\W*$/i;
/** "Remind me to" and "email Sam and" aren't finished, even if there was a pause. */
export const unfinished = (t: string) => !/[?!।]\s*$/.test(t) && (/(,|…|\.\.\.|[–-])\s*$/.test(t) || (DANGLING.has(lastWord(t)) && !ASKS_ABOUT.test(t)));
export const UNFINISHED_MS = 2000;

const words = (t: string) => t.trim().split(/\s+/).length;
export const wantsAMoment = (t: string) => /^\W*((please )?(hold on|hang on|wait|one (second|sec|moment|minute)|just a (second|sec|moment|minute)|give me a (second|sec|moment|minute))(,? please)?|रुको|रुकिए|एक मिनट|ek minute?)\W*$/i.test(t);

const BYE = /\b(good ?bye|bye( bye)?|hang up|(end|finish|close|disconnect) (the |this )?call|nothing else|that('?s| is| will be|'?ll be) (all|it|everything)|(we|i)('?re| are|'?m| am) (done|finished))\b|अलविदा|कॉल (काट|बंद)|बस इतना|call (kaat|band)/i;
const NO_MORE = /^\W*((no|nope|nah)[ ,.]*)*(i'?m (good|fine|okay)|all good|that'?s fine|nothing|end( it)?|yes[ ,]*(please )?end( it| the call| this call)?|not (now|today|really)|बस|(जी )?नहीं|(ji )?nahi|no|nope|nah|no thanks?|no thank you)( thanks?| thank you)?\W*$/i;
/** They are finished. `offered`: Agent-O-Phone just asked if there is anything else, so a plain "no" means goodbye. */
export function wantsToEnd(t: string, offered: boolean): boolean {
  if (words(t) > 8 || /\b(but|also|one more|before|and (then )?(can|could|please|remind|send|add|call))\b/i.test(t)) return false;
  return BYE.test(t) || (offered && (NO_MORE.test(t) || (/^\W*(no|nope|nah)\b/i.test(t) && justTalk(t))));
}

/** "priya at acme dot com" → "priya@acme.com", so nobody has to guess what was meant. */
export const writeAddresses = (t: string) => t.replace(/\b([\w-]+(?:(?: dot |\.)[\w-]+)*) at ((?:[\w-]+(?: dot |\.))+[a-z]{2,})\b/gi, (_, name: string, host: string) => `${name}@${host}`.replace(/ dot /gi, '.').toLowerCase());

const MAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, WRITES = /\b(e-?mail|send|write|message|tell|invite|let \w+ know)\b/i;
/**
 * An address someone gave must reach whoever does the task. The AI sometimes leaves it out or writes "priya at acme", so
 * one that is in no task is added to the one about writing to someone, or to the only one there is.
 */
export function withAddresses<T extends { prompt?: string }>(tasks: T[], heard: string, earlier = ''): T[] {
  // "Send her the same": the address was used before in this call. Only when the task names whose it is, and has none.
  const used = [...new Set(earlier.match(MAIL) ?? [])];
  tasks = tasks.map((t) => {
    if (!WRITES.test(t.prompt ?? '') || t.prompt!.match(MAIL) || heard.match(MAIL)) return t;
    const hers = used.filter((a) => new RegExp(`\\b${a.split(/[.@+]/)[0]}\\b`, 'i').test(t.prompt!));
    return hers.length === 1 ? { ...t, prompt: `${t.prompt!.trim().replace(/[.!]$/, '')}. The email address is ${hers[0]}.` } : t;
  });
  const lost = [...new Set(heard.match(MAIL) ?? [])].filter((a) => !tasks.some((t) => t.prompt?.toLowerCase().includes(a.toLowerCase())));
  if (!lost.length) return tasks;
  const about = tasks.filter((t) => WRITES.test(t.prompt ?? ''));
  const it = about.length === 1 ? about[0] : tasks.length === 1 ? tasks[0] : about.find((t) => lost.some((a) => t.prompt!.toLowerCase().includes(a.split(/[.@]/)[0]!.toLowerCase())));
  return tasks.map((t) => (t === it ? { ...t, prompt: `${t.prompt!.trim().replace(/[.!]$/, '')}. The email address is ${lost.join(', ')}.` } : t));
}

/** "Call me when it's ready": a call about the result, later. Not "hang up and call me back". */
export const callWhenDone = (t: string) => /\b(call|ring|phone) me( back| up)?,? (when|once|after|as soon as|if|with the)\b/i.test(t);

const APPROVES = /\b(approved?|go ahead|send (it|that|this|them)|do (it|that)|pay (it|that|them)|book (it|that))\b|(अप्रूव|एप्रूव|अप्रूवड|मंज़ूर|मंजूर|அப்ரூவ்|అప్రూవ్)(?![\p{L}\p{M}])/iu;
const NOT_A_YES = /\?|\b(no|not|nope|nah|don'?t|can'?t|won'?t|never|wait|hold|stop|cancel|skip|but|unless|if|until|later|before|after|change|edit|instead|except|that'?s (all|it)|who|what|why|how|when|which|nahi|nahin|mat)\b|नहीं|मत(?![\p{L}\p{M}])|ना(?![\p{L}\p{M}])|வேண்டாம்|வேண்டா|இல்லை|వద్దు|కాదు/iu;
const AROUND = /\b(yes|yeah|yep|ok|okay|sure|alright|great|perfect|good|fine|please|thanks|thank you|i|just|and|now|the|a|this|that|it|one|email|message|payment|call|event|order|request|invite|form|all of it)\b|[^\p{L}\p{M}]+/giu;
/**
 * Whether the words themselves say yes to what was read out. Only these rules can approve on a call: the AI's reading of
 * a sentence never can, since it once took "that's all, thanks" for a yes. `whole`: there is nothing else in it.
 */
export function saysApprove(t: string, whole = false): boolean {
  if (NOT_A_YES.test(t) || !APPROVES.test(t) || t.trim().split(/\s+/).length > 14) return false;
  return !whole || !t.replace(new RegExp(APPROVES.source, 'giu'), ' ').replace(AROUND, '').trim();
}

/** Nothing in it to do or answer: "okay, thanks". */
export const justTalk = (t: string) => new RegExp(String.raw`^\W*(?:(?:ok(?:ay)?|thanks?|thank you|so much|very much|great|perfect|alright|sure|yes|yeah|no|hi|hello|hey|bye|good|nice|cool|${US_HEARD}|got it|that'?s (?:it|all|great|fine|good)|हाँ|हां|नहीं|ठीक है|धन्यवाद)\W*)*$`, 'iu').test(t);
/** Agent-O-Phone adds this question itself, once. */
export const offersMore = (t: string) => /\b(?:anything|something) else\b[^.!]*\?\s*$/i.test(t);

const DIGITS: Record<string, string> = { zero: '0', oh: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
/**
 * They are reading out a card, which Agent-O-Phone never takes. While they pay, pieces of one count too ("4242", "expires 12 28"),
 * because people pause between the groups. The caller must not keep, log or pass on what was said.
 */
export function saysACard(t: string, paying: boolean): boolean {
  const d = t.toLowerCase().replace(/\b(zero|oh|one|two|three|four|five|six|seven|eight|nine)\b/g, (w) => DIGITS[w]!).replace(/[,.\s]+/g, ' ').trim();
  if (secretIn(d) === 'a card number') return true;
  const n = d.replace(/\D/g, '').length;
  return paying && n >= 3 && (n >= 12 || !/\p{L}/u.test(d) || /\b(card|cvv|cvc|expir\w*|security code)\b/.test(d));
}
export const claimsPaid = (t: string) => /^\W*(okay[ ,]*|yes[ ,]*)?((i('?ve| have|'?m| am)?|it'?s|it is|that'?s|the payment is|payment|all) )?(just )?(paid|done|finished|completed|complete|हो गया|ho gaya)( it| now| the payment)?\W*$/iu.test(t);

/** Whether one text is only about things another already says. */
export function covers(all: string, part: string): boolean {
  const list = (t: string) => t.toLowerCase().match(/[\p{L}\p{M}\p{N}]{4,}/gu) ?? [];
  const have = new Set(list(all)), want = list(part);
  return want.length > 0 && want.every((w) => have.has(w));
}

const names = (t: string) => t.trim().split(/\s+/).slice(1).filter((w) => /^\p{Lu}\p{Ll}/u.test(w)).map((w) => w.replace(/\W+$/, ''));
/**
 * "Repeat the call every evening" next to "Call my dad every evening at 7": the AI sometimes splits one regular thing in
 * two, and it would be booked twice. Anything about someone or something new stays.
 */
export const onlyRepeats = (t: string, other: string) => /^\W*(please )?(repeat|continue|keep (doing|making|on|up)|do (it|this|that|the same) (again|every|each|daily))\b/i.test(t)
  && !/^\W*(please )?(repeat|continue|keep)\b/i.test(other) && !/\d{5,}|@/.test(t) && names(t).every((n) => /day$/.test(n) || n === 'PM' || n === 'AM' || other.includes(n));

/** How long it takes to say something, roughly. */
export const speakingMs = (t: string) => Math.max(800, t.length * 72);
