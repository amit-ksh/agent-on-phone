import type { Ability } from './types.ts';
import { fail } from './types.ts';

/** Asking the user and finishing. */
export const talk: Ability[] = [
  {
    available: (j) => !j.goal,
    tool: { name: 'ask_user', description: 'Ask the user for something you need and can\'t find: put everything into one short question. Your work continues with their answer.', parameters: { type: 'object', properties: { question: { type: 'string', description: 'At most 40 words.' } }, required: ['question'] } },
    async run(a) {
      const question = String(a.question ?? '').trim().slice(0, 600);
      return question ? { question } : fail('Write the question.');
    },
  },
  {
    tool: { name: 'finish', description: 'Finish with a report for the user.', parameters: { type: 'object', properties: { spoken: { type: 'string', description: 'The outcome in at most 35 words, as you would tell a friend. No lists, ids, steps or tool names, and a link only if they asked for one or have to open it themselves.' }, details: { type: 'string', description: 'Full findings with source links.' }, missing: { type: 'string', description: 'Only if you could not do what was asked: the ability you would have needed, in 3-10 words, e.g. "ordering from Blinkit".' }, notes: { type: 'array', items: { type: 'string' }, description: 'Goal runs only: one short line per thing done or seen (with its link), so later runs never repeat it.' } }, required: ['spoken', 'details'] } },
    async run(a) {
      return { finished: { spoken: String(a.spoken ?? '').trim() || 'Done.', details: String(a.details ?? ''), notes: Array.isArray(a.notes) ? a.notes.map(String).slice(0, 30) : [], missing: typeof a.missing === 'string' && a.missing.trim() ? a.missing.trim().slice(0, 200) : undefined } };
    },
  },
];
