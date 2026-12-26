import { CreateApprovalRequest } from '@pah/core';
import { createApproval } from '../approvals/engine.ts';
import { taskEvent } from '../agent/tasks.ts';
import { prepareForm, readForms } from '../forms/index.ts';
import { emailProblem } from './email.ts';
import { fail, siteName, timeToDecide, type Ability } from './types.ts';

/** Forms on public websites. */
export const forms: Ability[] = [
  {
    tool: { name: 'read_form', description: 'Open a public web page and list its forms: each field\'s key, label, type and choices. Use it before fill_form. Nothing is sent.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
    async run(a, j) {
      taskEvent(j.task.id, 'tool', `Reading the form on ${siteName(a.url)}`);
      const r = await readForms(String(a.url));
      if (!r.forms.length) return fail('No form was found on that page. Look for the page that has it, or give the user the link.');
      return { data: { url: r.url, forms: r.forms.map((f) => ({ ...f, fields: f.fields.filter((x) => !x.secret).map((x) => ({ ...x, options: x.options?.slice(0, 60) })) })) } };
    },
  },
  {
    acts: true,
    tool: { name: 'fill_form', description: 'Prepare a form for the user\'s approval; it is sent only after they say yes. Use field keys from read_form. Never make up personal details: use what the user told you or what is in their files, and ask_user for the rest.', parameters: { type: 'object', properties: { url: { type: 'string', description: 'The same url you gave read_form.' }, form: { type: 'string', description: 'The form id from read_form.' }, values: { type: 'array', items: { type: 'object', properties: { key: { type: 'string' }, value: { type: 'string', description: 'The answer; for choices one of the options; for checkboxes yes or no; for files a file_id.' } }, required: ['key', 'value'] } }, summary: { type: 'string' } }, required: ['url', 'form', 'values', 'summary'] } },
    async run(a, j) {
      const values = Array.isArray(a.values) ? a.values as Array<{ key: string; value: string }> : [];
      const wrong = emailProblem({ values }, j.seen.join(' '), true, true);
      if (wrong) return fail(wrong);
      const payload = await prepareForm(j.user.id, { url: String(a.url), form: String(a.form), values });
      const req = CreateApprovalRequest.parse({ summary: String(a.summary).slice(0, 500), action: { type: 'submit_form', payload }, expires_in: timeToDecide(j) });
      return { asked: await createApproval({ ...req, userId: j.user.id, taskId: j.task.id, deferAsk: !!j.goal, prepared: true }), note: `Filled in the form on ${payload.site}` };
    },
  },
];
