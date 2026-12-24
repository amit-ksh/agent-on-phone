import { CreateApprovalRequest } from '@pah/core';
import { createApproval } from '../approvals/engine.ts';
import { withFiles } from '../files/store.ts';
import { fail, timeToDecide, type Ability } from './types.ts';

const EMAIL = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

/** Catches two things models get wrong in outgoing mail: addresses they guessed, and files they say are attached. */
export function emailProblem(args: Record<string, unknown>, seen: string, outgoing = true, hasFiles = false): string | null {
  if (!outgoing) return null;
  const text = JSON.stringify(args);
  const known = seen.toLowerCase();
  const { body: _body, ...rest } = args; // an address inside the text isn't a recipient
  const guessed = [...new Set((JSON.stringify(rest).match(EMAIL) ?? []).map((e) => e.toLowerCase()))].filter((e) => !known.includes(e));
  if (guessed.length) return `You haven't seen ${guessed.join(', ')} anywhere, so don't use it. Find the real address on their site, or give the user the link instead.`;
  if (Object.values(args).some((v) => typeof v === 'string' && /['’]s\s+(?:\w+\s+)?assistant\W*$/i.test(v))) return "It's signed by an assistant. Write it as the user and sign with only their name.";
  if (!hasFiles && /\b(attached|attachment|enclosed)\b/i.test(text)) return 'It says something is attached, but nothing is. Add the file with propose_email and `attach`, or rewrite it without saying so.';
  return null;
}

/** Emails from the user's own Gmail or Outlook, exactly as they approve them. */
export const email: Ability[] = [{
  acts: true,
  tool: { name: 'propose_email', description: 'Draft an email that needs the user\'s approval before it is sent. Use when the task requires contacting someone.', parameters: { type: 'object', properties: { to: { type: 'array', items: { type: 'string' } }, subject: { type: 'string' }, body: { type: 'string' }, attach: { type: 'array', items: { type: 'string' }, description: 'file_ids of the user\'s files to attach. Only when the email needs them.' }, summary: { type: 'string', description: 'One plain sentence for the user, e.g. "Email Acme support to cancel your trial before it bills on Dec 28."' } }, required: ['to', 'subject', 'body', 'summary'] } },
  async run(a, j) {
    const attach = Array.isArray(a.attach) ? a.attach.map(String) : [];
    const wrong = emailProblem(a, j.seen.join(' '), true, attach.length > 0);
    if (wrong) return fail(wrong);
    const req = CreateApprovalRequest.parse({ summary: a.summary, action: withFiles(j.user.id, { type: 'send_email', payload: { to: a.to, subject: a.subject, body: a.body, ...(attach.length ? { attachments: attach } : {}) } }), expires_in: timeToDecide(j) });
    return { asked: await createApproval({ ...req, userId: j.user.id, taskId: j.task.id, deferAsk: !!j.goal }), note: `Drafted an email to ${a.to.join(', ')}` };
  },
}];
