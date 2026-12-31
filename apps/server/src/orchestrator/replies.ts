/**
 * Reads a WhatsApp answer to "these need your yes". Plain rules, no AI: consent is never guessed.
 * The whole message must be an answer ("yes", "YES 1, NO 2", "approve all", "show 2", "change 1: ..."), or it isn't one.
 */
export type Reply =
  | { kind: 'decide'; yes: number[]; no: number[] }
  | { kind: 'show'; item: number }
  | { kind: 'change'; item: number; text: string }
  | { kind: 'unclear'; problem: string };

/** Plain yes and no in the languages Agent-O-Phone speaks. A fixed list, so consent never depends on a translation. */
const WORDS: Record<'yes' | 'no', string> = {
  yes: 'हाँ हां हा haan हो ஆம் ஆமாம் అవును হ্যাঁ હા ಹೌದು അതെ ਹਾਂ ہاں sí si oui ja sim sì',
  no: 'नहीं नही nahi nahin नाही नको இல்லை வேண்டாம் కాదు వద్దు না નહીં ના ಇಲ್ಲ ಬೇಡ ഇല്ല വേണ്ട ਨਹੀਂ نہیں non nein não nao',
};
const OWN = new Map(Object.entries(WORDS).flatMap(([to, list]) => list.split(' ').map((w) => [w.normalize('NFC'), to] as const)));
/** "हाँ 1, नहीं 2" → "yes 1, no 2". Other words are left alone, so a sentence still isn't an answer. */
const inEnglish = (text: string) => text.normalize('NFC').replace(/[\p{L}\p{M}]+/gu, (w) => OWN.get(w.toLowerCase()) ?? w);

const YES = 'yes|y|approve|approved';
const NO = 'no|n|cancel|skip|reject';
const LIST = '\\d{1,2}(?:\\s*(?:,|&|and)?\\s*\\d{1,2})*';
const CLAUSE = new RegExp(`^(${YES}|${NO})(?:\\s+(all|everything|both|${LIST}))?$`, 'i');
const isYes = (w: string) => new RegExp(`^(?:${YES})$`, 'i').test(w);

/** Sounds like consent but isn't exact enough to act on. */
export const soundsLikeAnswer = (raw: string) => { const text = inEnglish(raw); return text.trim().split(/\s+/).length <= 8 && /^(yes|yep|yeah|ok|okay|sure|approved?|go ahead|no|nope|don'?t|👍|👎)(?![\w'])/iu.test(text.trim()); };

/**
 * "no thanks", "nope", and for a single request also "cancel it" or "don't send it", as a plain no. The whole message
 * must say it. There is nothing like this for yes: only a no can be taken a little more freely.
 */
export function plainNo(raw: string, count: number): string {
  const text = raw.trim().replace(/[.!]+$/, '').replace(/[’]/g, "'").replace(/\s+/g, ' ');
  return /^(?:no|nope|nah)(?:,? (?:thanks|thank you|thx))?$/i.test(text)
    || (count === 1 && /^(?:no,? )?(?:cancel|skip|reject|don't|do not)(?: (?:do|send))?(?: (?:it|that|this))?$/i.test(text)) ? 'no' : raw;
}

/** Returns null when the message isn't an answer at all. `count` is how many numbered items the user was shown. */
export function parseReply(raw: string, count: number): Reply | null {
  const text = inEnglish(raw).trim().replace(/[.!।]+$/, '').replace(/\s+/g, ' ');
  const range = (n: number): Reply | null => (n >= 1 && n <= count ? null : { kind: 'unclear', problem: count === 1 ? 'There is only one request waiting.' : `Pick a number from 1 to ${count}.` });

  const show = /^(?:show|read|details?)(?:\s+(?:me|it))?(?:\s+(\d{1,2}))?$/i.exec(text);
  const change = /^(?:change|edit)(?:\s+(\d{1,2})(?=[\s:,-]))?[\s:,-]+(.{3,})$/i.exec(text);
  if (show || change) {
    const given = (show ?? change)![1];
    if (!given && count > 1) return { kind: 'unclear', problem: `Which one? For example, "${show ? 'SHOW 1' : 'CHANGE 1: ...'}".` };
    const item = Number(given ?? 1);
    return range(item) ?? (show ? { kind: 'show', item } : { kind: 'change', item, text: change![2]!.trim() });
  }

  // Split into clauses at a new yes/no word, so "yes 1, 3 and no 2" becomes "yes 1, 3" + "no 2".
  const parts = text.split(new RegExp(`\\s*(?:[,;&]|\\band\\b|\\s)\\s*(?=(?:${YES}|${NO})\\b)`, 'i')).filter(Boolean);
  const yes = new Set<number>(), no = new Set<number>();
  let rest: 'yes' | 'no' | undefined;
  for (const p of parts) {
    const m = CLAUSE.exec(p.trim());
    if (!m) return null;
    const to = isYes(m[1]!) ? yes : no;
    if (!m[2] || !/\d/.test(m[2])) {
      if (rest) return { kind: 'unclear', problem: 'Say which numbers are yes and which are no.' };
      rest = to === yes ? 'yes' : 'no';
      continue;
    }
    for (const n of m[2].match(/\d{1,2}/g)!.map(Number)) {
      const bad = range(n);
      if (bad) return bad;
      to.add(n);
    }
  }
  if (!parts.length) return null;
  if ([...yes].some((n) => no.has(n))) return { kind: 'unclear', problem: 'The same number is both yes and no.' };
  if (rest) for (let n = 1; n <= count; n++) if (!yes.has(n) && !no.has(n)) (rest === 'yes' ? yes : no).add(n);
  return { kind: 'decide', yes: [...yes].sort((a, b) => a - b), no: [...no].sort((a, b) => a - b) };
}
