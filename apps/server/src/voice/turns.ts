import { APP_HEARD } from '@pah/core';
import { secretIn } from '../memory/index.ts';

/**
 * Small rules for talking on the phone, without AI so they take no time. Twilio decides when someone has stopped
 * speaking (voice/twilio.ts); these catch what it misses.
 */
const lastWord = (t: string) => t.trim().replace(/[.,…–-]+$/, '').split(/\s+/).at(-1)?.toLowerCase() ?? '';
const DANGLING = new Set(('and or but so because to for with the a an my your his her their that which if when at on in of from about um uh umm hmm er like then also is are was plus than into '
  + 'और या लेकिन मगर कि को के की का में से पर तो मेरे मेरी मेरा अपने aur ya lekin ki ko ke mein se par toh mera meri').split(' '));
/** "Remind me to" and "email Sam and" aren't finished, even if there was a pause. */
export const unfinished = (t: string) => !/[?!।]\s*$/.test(t) && (/(,|…|\.\.\.|[–-])\s*$/.test(t) || DANGLING.has(lastWord(t)));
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

/** Nothing in it to do or answer: "okay, thanks". */
export const justTalk = (t: string) => new RegExp(String.raw`^\W*(?:(?:ok(?:ay)?|thanks?|thank you|so much|very much|great|perfect|alright|sure|yes|yeah|no|hi|hello|hey|bye|good|nice|cool|${APP_HEARD}|got it|that'?s (?:it|all|great|fine|good)|हाँ|हां|नहीं|ठीक है|धन्यवाद)\W*)*$`, 'iu').test(t);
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

/** How long it takes to say something, roughly. */
export const speakingMs = (t: string) => Math.max(800, t.length * 72);
