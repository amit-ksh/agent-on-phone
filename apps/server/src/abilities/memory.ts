import { taskEvent } from '../agent/tasks.ts';
import { forget, getRecord, KINDS, Note, recall, remember, spending } from '../memory/index.ts';
import { anyDone } from '../agent/state.ts';
import { all } from '../db/index.ts';
import { fail, type Ability } from './types.ts';

const ASKED_FOR = /^\s*(?:(?:hey|hi|please|pls|kindly|can you|could you|i want to|i need to|help me)[ ,]+)*(?:cancel|stop|end|pay|unsubscribe)\b/i;
const approvalsOf = (taskId: string) => all<{ id: string }>("SELECT id FROM approvals WHERE task_id = ? AND tier != 'low'", taskId).map((a) => a.id);

const KIND_LIST = [...KINDS];
/** What Agent-O-Phone knows about the user's daily life. Kept by Agent-O-Phone itself, so nothing here needs a yes. */
export const memory: Ability[] = [
  {
    tool: {
      name: 'remember',
      description: 'Save or update things the user tells you about their life: items at home, bills, subscriptions, purchases, people, dates, documents, parcels, places, facts. Put everything in one call. Saving the same name again updates it. Dates and totals are worked out for you. Never passwords, card or identity numbers.',
      parameters: { type: 'object', properties: { things: { type: 'array', items: { type: 'object', properties: {
        kind: { type: 'string', enum: KIND_LIST, description: 'item = food and things for the home that run out (rice, oil, soap); purchase = bought once (a phone, shoes); subscription = renews by itself; document = expires (insurance, licence)' }, name: { type: 'string', description: 'Short and singular, e.g. "milk", "electricity bill", "Mom"' },
        amount: { type: 'number', description: 'Price in whole money, e.g. 60 or 1240.50' }, currency: { type: 'string', description: 'e.g. INR; leave out if not said' },
        date: { type: 'string', description: 'YYYY-MM-DD: when it is due, renews, expires, arrives, or the birthday' }, repeats: { type: 'string', enum: ['week', 'month', 'quarter', 'year'] },
        on_shopping_list: { type: 'boolean' }, happened: { type: 'string', enum: ['bought', 'ran_out', 'paid', 'arrived', 'cancelled', 'done'], description: 'Only if it really happened' },
        quantity: { type: 'number' }, on: { type: 'string', description: 'YYYY-MM-DD it happened, if not today' }, details: { type: 'object', description: 'Anything else worth knowing, e.g. {"unit": "litre", "courier": "Delhivery"}' },
      }, required: ['kind', 'name'] } } }, required: ['things'] },
    },
    async run(a, j) {
      const parsed = Note.array().min(1).max(60).safeParse(a.things);
      if (!parsed.success) { const i = parsed.error.issues[0]!; return fail(`${i.path.join('.')}: ${i.message}`); }
      // "Cancel my Netflix" is a request, not news: it only counts as done once an approved step really did it.
      const claimed = parsed.data.find((n) => n.happened === 'cancelled' || n.happened === 'paid');
      if (claimed && ASKED_FOR.test(j.task.prompt) && !anyDone(approvalsOf(j.task.id))) return fail(`"${claimed.name}" isn't ${claimed.happened} yet: the user asked for it, and nothing has done it. Save it only once it's really done.`);
      const saved = remember(j.user.id, parsed.data, j.goal ? 'a job' : 'you');
      taskEvent(j.task.id, 'tool', `Saved ${saved.slice(0, 5).map((r) => r.name).join(', ')}${saved.length > 5 ? ` and ${saved.length - 5} more` : ''}`);
      const ids = new Set(saved.map((r) => r.id));
      return { data: { saved: recall(j.user.id, { include_done: true, limit: 1000 }).filter((k) => ids.has(k.id)) } };
    },
  },
  {
    tool: {
      name: 'recall',
      description: 'Look up what you know about the user\'s life: the shopping list, what is running low, bills and dates coming up, subscriptions, people, parcels, places. Days left and usual costs are already worked out.',
      parameters: { type: 'object', properties: { kinds: { type: 'array', items: { type: 'string', enum: KIND_LIST } }, search: { type: 'string' }, within_days: { type: 'integer', description: 'Only things with a date up to this many days away' }, running_low: { type: 'boolean' }, shopping_list: { type: 'boolean' }, include_done: { type: 'boolean' } } },
    },
    async run(a, j) {
      taskEvent(j.task.id, 'tool', 'Checking what I know');
      const found = recall(j.user.id, { kinds: Array.isArray(a.kinds) ? a.kinds.map(String) : undefined, search: typeof a.search === 'string' ? a.search : undefined, within_days: Number.isFinite(a.within_days) ? Number(a.within_days) : undefined, running_low: a.running_low === true, shopping_list: a.shopping_list === true, include_done: a.include_done === true });
      return { data: found.length ? { found } : { found: [], note: 'Nothing saved about that.' } };
    },
  },
  {
    tool: { name: 'spending', description: 'What the user spent in a month (bought and paid), added up, with the month before to compare.', parameters: { type: 'object', properties: { month: { type: 'string', description: 'YYYY-MM; this month if left out' } } } },
    async run(a, j) { taskEvent(j.task.id, 'tool', 'Adding up spending'); const s = spending(j.user.id, a.month ? String(a.month) : undefined); return { data: s.length ? s : { note: 'No spending saved for that month.' } }; },
  },
  {
    // Jobs that run on their own can't delete anything: only a request from the user can.
    available: (j) => !j.goal,
    tool: { name: 'forget', description: 'Delete something saved, only when the user asks to forget or delete it. Get its id from recall.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
    async run(a, j) {
      const r = getRecord(j.user.id, String(a.id));
      if (!r) return fail('Nothing is saved with that id.');
      forget(j.user.id, r.id);
      taskEvent(j.task.id, 'tool', `Forgot ${r.name}`);
      return { data: { forgotten: r.name } };
    },
  },
];
