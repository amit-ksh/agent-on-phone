import type { z } from 'zod';
import type { FormField, SubmitFormPayload } from '@pah/core';
import type { Page } from 'playwright-core';
import { approvedBytes, attachmentOf } from '../files/store.ts';
import { visit } from './browser.ts';
import { scan, type Found, type ScannedForm } from './scan.ts';

/**
 * Website forms, filled in for the user.
 *
 *  1. `readForms` opens the page and lists its forms. Nothing is typed or sent.
 *  2. `prepareForm` turns the worker's answers into an exact action. Labels, choices and the button come from the page.
 *  3. The user approves that action like any other.
 *  4. `submitForm` opens the page again, checks it is still the same form, fills in exactly what was approved, reads it
 *     back, and presses the button once. If anything differs, nothing is sent.
 *
 * Agent-O-Phone never signs in, solves "I'm not a robot" checks, or fills in passwords, cards or identity numbers.
 */
type Payload = z.infer<typeof SubmitFormPayload>;

const cache = new Map<string, { at: number; url: string; forms: ScannedForm[] }>();
const FRESH_MS = 10 * 60_000;

export async function readForms(url: string) {
  const r = await visit(url, async (page) => ({ url: page.url(), forms: (await scan(page)).map((f) => f.raw) }));
  if (cache.size > 50) cache.clear();
  cache.set(url, { at: Date.now(), ...r });
  return r;
}

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const YES = /^(yes|true|on|checked|1)$/i, NO = /^(no|false|off|unchecked|0|)$/i;

/** The value as the form can take it, or an explanation of what's wrong with it. */
export function checkValue(f: Pick<FormField, 'label' | 'type' | 'options'> & { max?: number }, value: string): { value: string } | { problem: string } {
  const v = value.trim();
  if (f.type === 'checkbox') return YES.test(v) ? { value: 'yes' } : NO.test(v) ? { value: 'no' } : { problem: `"${f.label}" is a checkbox: yes or no` };
  if (f.type === 'choice' && v) {
    const hit = f.options?.find((o) => same(o, v)) ?? null;
    return hit ? { value: hit } : { problem: `"${f.label}" must be one of: ${(f.options ?? []).slice(0, 40).join(', ')}` };
  }
  if (f.max && v.length > f.max) return { problem: `"${f.label}" can have at most ${f.max} characters` };
  return { value: f.type === 'long_text' ? value.trim() : v.replace(/\s*\n\s*/g, ' ') };
}

/** Builds the exact form submission to approve. Throws with a clear message for the worker if something is missing or invalid. */
export async function prepareForm(userId: string, i: { url: string; form: string; values: Array<{ key: string; value: string }> }): Promise<Payload> {
  const hit = cache.get(i.url);
  const page = hit && Date.now() - hit.at < FRESH_MS ? hit : await readForms(i.url);
  const form = page.forms.find((f) => f.form === i.form);
  if (!form) throw new Error('That form is not on the page. Read it again with read_form.');
  if (form.problem) throw new Error(`This form can't be filled in: ${form.problem}. Give the user the link instead.`);
  const given = new Map(i.values.map((v) => [String(v.key), String(v.value ?? '')]));
  const problems: string[] = [];
  const unknown = [...given.keys()].filter((k) => !form.fields.some((f) => f.key === k));
  if (unknown.length) problems.push(`unknown field key(s): ${unknown.join(', ')}`);
  const fields: FormField[] = [];
  for (const f of form.fields) {
    const value = given.get(f.key) ?? '';
    const base = { key: f.key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}), ...(f.required ? { required: true } : {}) };
    if (f.secret) { if (value) problems.push(`"${f.label}" is something only the user should enter; leave it out`); continue; }
    if (f.type === 'file') {
      if (value) { const file = attachmentOf(userId, value); fields.push({ ...base, value: file.name, file }); }
      else if (f.required) problems.push(`"${f.label}" needs a file: give its file_id`);
      continue;
    }
    const c = checkValue(f, value);
    if ('problem' in c) { problems.push(c.problem); continue; }
    if (f.required && (!c.value || (f.type === 'checkbox' && c.value === 'no'))) problems.push(`"${f.label}" is required`);
    else if (c.value && !(f.type === 'checkbox' && c.value === 'no')) fields.push({ ...base, value: c.value });
  }
  if (problems.length) throw new Error(`${problems.join('. ')}. If you don't know an answer, ask the user with ask_user; never make one up.`);
  if (!fields.length) throw new Error('Nothing was filled in.');
  return { url: page.url, site: new URL(page.url).hostname.replace(/^www\./, ''), title: form.title, button: form.button, form: form.form, fields };
}

/** An edited form: only the answers may change. Everything that came from the page stays as it was. */
export function withValues(before: Payload, values: Map<string, string>): Payload {
  const fields = before.fields.flatMap((f) => {
    if (f.file || !values.has(f.key)) return [f];
    const c = checkValue(f, values.get(f.key)!);
    if ('problem' in c) throw new Error(c.problem);
    if (f.required && (!c.value || (f.type === 'checkbox' && c.value === 'no'))) throw new Error(`"${f.label}" is required`);
    return c.value && !(f.type === 'checkbox' && c.value === 'no') ? [{ ...f, value: c.value }] : [];
  });
  return { ...before, fields };
}

/** Terms or consent boxes that are ticked: the user must be told about these. */
export const agreesTo = (p: Payload) => p.fields.filter((f) => f.type === 'checkbox' && f.value === 'yes' && /agree|consent|accept|terms|privacy|policy|certif|confirm/i.test(f.label)).map((f) => f.label);

async function fill({ frame }: Found, p: Payload, userId: string) {
  const files = new Map(p.fields.filter((f) => f.file).map((f) => [f.key, approvedBytes(userId, f.file!)]));
  for (const f of p.fields) {
    const el = frame.locator(`[data-aop="${f.key}"]`);
    const wrong = () => new Error(`"${f.label}" didn't take the answer, so nothing was sent`);
    if (f.type === 'file') {
      const file = files.get(f.key)!;
      await el.setInputFiles({ name: file.name, mimeType: file.mime, buffer: Buffer.from(file.bytes) });
    } else if (f.type === 'checkbox') {
      if (!(await el.isChecked())) await el.setChecked(true, { force: true });
      if (!(await el.isChecked())) throw wrong();
    } else if (f.type === 'choice') {
      if (await el.evaluate((e) => e.tagName === 'SELECT')) {
        await el.selectOption({ label: f.value });
        if (!same(await el.evaluate((e) => (e as HTMLSelectElement).selectedOptions[0]?.textContent?.replace(/\s+/g, ' ') ?? ''), f.value)) throw wrong();
      } else {
        const option = frame.locator(`[data-aop-option="${f.key}:${f.options!.findIndex((o) => same(o, f.value))}"]`);
        await option.setChecked(true, { force: true });
        if (!(await option.isChecked())) throw wrong();
      }
    } else if (f.type === 'search_choice') {
      await el.click();
      await el.pressSequentially(f.value, { delay: 15 });
      const option = frame.getByRole('option').filter({ hasText: f.value }).first();
      await option.waitFor({ timeout: 6000 }).catch(() => { throw new Error(`"${f.label}" doesn't offer "${f.value}", so nothing was sent`); });
      await option.click();
    } else {
      await el.fill(f.value);
      const got = await el.inputValue();
      // Phone and date boxes may reformat what is typed; letters and digits must still match.
      const bare = (s: string) => s.replace(/[^\p{L}\p{N}@]/gu, '').toLowerCase();
      if (bare(got) !== bare(f.value)) throw wrong();
    }
  }
}

const CHALLENGE = 'iframe[src*="recaptcha/api2/bframe"],iframe[src*="recaptcha/enterprise/bframe"],iframe[src*="hcaptcha.com"][src*="challenge"],iframe[src*="challenges.cloudflare.com"]';
const THANKS = /thank(s| you)|received|successful|submitted|been sent|confirmation|we('|’)ll (be in touch|get back)|application (is )?complete|you('|’)re (in|on the list)/i;

/** What the page said after the button was pressed. Guesses are never reported as success. */
async function outcome(pages: Page[], before: Set<string>, form: string): Promise<{ status: 'succeeded' | 'failed' | 'unconfirmed'; note: string }> {
  let last = '';
  for (const page of pages) {
    for (const frame of page.frames()) {
      const r = await frame.evaluate(() => {
        const shown = (e: Element) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.height > 0; };
        const errors = [...document.querySelectorAll('[role=alert],[aria-live=assertive],.error,.field-error,[class*=error i],[class*=invalid i]')].filter(shown).map((e) => (e.textContent ?? '').replace(/\s+/g, ' ').trim()).filter((t) => t.length > 2 && t.length < 200);
        return { text: document.body?.innerText ?? '', errors, invalid: [...document.querySelectorAll('input:invalid,select:invalid,textarea:invalid')].filter(shown).length };
      }).catch(() => null);
      if (!r) continue;
      const fresh = r.text.split('\n').map((l) => l.trim()).filter((l) => l && !before.has(l));
      const thanks = fresh.find((l) => THANKS.test(l) && l.length < 300);
      if (thanks && !r.invalid) return { status: 'succeeded', note: thanks.slice(0, 200) };
      const error = r.errors.find((e) => !before.has(e));
      if (error) last = error;
    }
    const still = (await scan(page)).some((f) => f.raw.form === form);
    if (still && last) return { status: 'failed', note: last.slice(0, 200) };
  }
  return { status: 'unconfirmed', note: '' };
}

/** Sends an approved form once. */
export async function submitForm(userId: string, p: Payload) {
  let pressed = false;
  try { return await send(userId, p, () => { pressed = true; }); } catch (e) {
    if (pressed) return { status: 'unconfirmed' as const, site: p.site, note: '', url: p.url };
    const m = (e as Error).message;
    throw new Error(/timeout|locator|playwright|Target .*closed/i.test(m) ? "the page didn't respond as expected, so nothing was sent" : m);
  }
}

function send(userId: string, p: Payload, pressing: () => void) {
  return visit(p.url, async (page, context) => {
    const found = (await scan(page)).find((f) => f.raw.form === p.form);
    if (!found) throw new Error('the form on that page has changed since you approved it, so nothing was sent');
    if (found.raw.problem) throw new Error(`the form can't be sent by Agent-O-Phone: ${found.raw.problem}`);
    await fill(found, p, userId);
    const before = new Set<string>();
    for (const frame of page.frames()) for (const l of (await frame.evaluate(() => document.body?.innerText ?? '').catch(() => '')).split('\n')) if (l.trim()) before.add(l.trim());

    let failed = 0;
    page.on('response', (r) => { if (r.request().method() === 'POST' && r.status() >= 400 && r.request().isNavigationRequest()) failed = r.status(); });
    const button = found.frame.locator(`[data-aop="${found.raw.fields[0]!.key.split('-')[0]}-send"]`);
    await button.click({ trial: true }); // it can be pressed
    pressing();
    await button.click();
    // From here on the form may have been sent, so nothing below may throw as if it wasn't.
    let result = { status: 'unconfirmed' as 'succeeded' | 'failed' | 'unconfirmed', note: '' };
    for (let i = 0; i < 12 && result.status === 'unconfirmed'; i++) {
      await page.waitForTimeout(1000).catch(() => {});
      if (failed) { result = { status: 'failed', note: `the site answered with an error (${failed})` }; break; }
      if (await page.locator(CHALLENGE).first().isVisible().catch(() => false)) { result = { status: 'failed', note: 'the site asked to prove you are human, so you need to send this one yourself' }; break; }
      result = await outcome(context.pages(), before, p.form).catch(() => result);
    }
    return { status: result.status, site: p.site, ...(result.status === 'failed' ? { error: result.note } : { note: result.note }), url: page.url() };
  });
}
