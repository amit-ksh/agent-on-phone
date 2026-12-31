import { CreateApprovalRequest } from '@pah/core';
import { createApproval } from '../approvals/engine.ts';
import { numberProblem } from '../voice/business.ts';
import { fail, timeToDecide, type Ability } from './types.ts';

const digitsOf = (s: string) => s.replace(/\D/g, '');

/** Agent-O-Phone phones a business for the user. */
export const calls: Ability[] = [{
  acts: true,
  tool: { name: 'propose_call', description: 'Phone a business for the user (book, ask, cancel) after they approve. Only when it can\'t be done online or the user asked for a call. The number must come from the user, a page or a lookup.', parameters: { type: 'object', properties: { to: { type: 'string', description: 'Phone number with country code, e.g. +14155550123' }, name: { type: 'string', description: 'The business name' }, goal: { type: 'string', description: 'What to ask for, with every detail needed: dates, times, how many, and what is acceptable instead.' }, may_share: { type: 'array', items: { type: 'string' }, description: 'Facts the caller may give, e.g. "Name: Sam Rivera". Only what is needed.' }, summary: { type: 'string' } }, required: ['to', 'name', 'goal', 'summary'] } },
  async run(a, j) {
    const to = `+${digitsOf(String(a.to))}`;
    // The last digits are compared: pages rarely write the country code.
    if (!digitsOf(j.seen.join(' ')).includes(digitsOf(to).slice(-8))) return fail(`You haven't seen the number ${to} anywhere. Find it on their site or with a lookup, or ask the user.`);
    const refused = numberProblem(to);
    if (refused) return fail(`Can't call it: ${refused}.`);
    const req = CreateApprovalRequest.parse({ summary: String(a.summary).slice(0, 500), action: { type: 'phone_call', payload: { to, name: a.name, goal: a.goal, may_share: a.may_share ?? [] } }, expires_in: timeToDecide(j) });
    return { asked: await createApproval({ ...req, userId: j.user.id, taskId: j.task.id, deferAsk: !!j.goal }), note: `Ready to phone ${a.name}` };
  },
}];
