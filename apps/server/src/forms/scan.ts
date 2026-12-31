import { createHash } from 'node:crypto';
import type { FormField } from '@pah/core';
import type { Frame, Page } from 'playwright-core';

/** Reads the forms on a page the way a person sees them: visible fields, their labels, choices and the button. */
export interface ScannedField { key: string; label: string; type: FormField['type']; options?: string[]; required: boolean; max?: number; secret: boolean }
export interface ScannedForm { form: string; title: string; button: string; fields: ScannedField[]; problem?: string }
interface Raw { index: number; title: string; button: string; fields: Array<ScannedField & { hint: string }>; captcha: boolean }

/** Never filled in, whoever asks: secrets, cards, bank and identity numbers. */
const SECRET = /pass ?word|passcode|\bpin\b|one[- ]?time|\botp\b|security code|\bcvv\b|\bcvc\b|card ?(number|no)|credit card|debit card|expir(y|ation) ?(date|month)?|\biban\b|sort code|routing number|account number|\bssn\b|social security|passport|national id|aadhaar|\bpan (number|card)|driv(er|ing)('?s)? licen[cs]e number|tax id/i;
/** Buttons that go to another step instead of sending the form. */
const NEXT = /^(next|continue|save and continue|proceed|next step)\b/i;

/** Runs inside the page. Marks each field and button with a key so it can be found again. */
function scanInPage(): Raw[] {
  const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();
  const shown = (el: Element | null | undefined): boolean => {
    if (!el) return false;
    const r = el.getBoundingClientRect(), s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01 && r.right > 0 && r.bottom + window.scrollY > 0;
  };
  const textOf = (el: Element | null | undefined) => {
    if (!el) return '';
    const c = el.cloneNode(true) as Element;
    c.querySelectorAll('input,select,textarea,button,script,style,svg,[role=listbox]').forEach((x) => x.remove());
    return clean(c.textContent);
  };
  const labelEl = (el: HTMLElement) => (el as HTMLInputElement).labels?.[0] ?? el.closest('label');
  const labelOf = (el: HTMLElement): string => {
    const by = clean((el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id))).join(' '));
    if (by) return by;
    const own = textOf(labelEl(el));
    if (own) return own;
    const aria = clean(el.getAttribute('aria-label'));
    if (aria) return aria;
    for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
      if (p.querySelectorAll('input:not([type=hidden]),select,textarea').length > 1) break;
      const near = clean(p.querySelector('label,legend,[class*=label i]')?.textContent);
      if (near) return near;
    }
    return clean(el.getAttribute('placeholder')) || clean(el.getAttribute('title')) || clean((el.getAttribute('name') ?? '').replace(/[_\-[\].]+/g, ' '));
  };
  const groupLabel = (el: HTMLElement) => {
    const g = el.closest('fieldset,[role=radiogroup],[role=group]');
    const by = clean((g?.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((id) => textOf(document.getElementById(id))).join(' '));
    return textOf(g?.querySelector('legend')) || by || clean(g?.getAttribute('aria-label')) || clean((el.getAttribute('name') ?? '').replace(/[_\-[\].]+/g, ' '));
  };
  const starred = (s: string) => /\*\s*$|\(required\)/i.test(s);
  const tidy = (s: string) => s.replace(/\s*(\*|\(required\))\s*$/i, '').replace(/\s*\*\s*$/, '').slice(0, 300);

  const all = [...document.querySelectorAll('form')] as HTMLElement[];
  const roots = all.length ? all : [document.body];
  const out: Raw[] = [];
  roots.forEach((root, index) => {
    if (root.getAttribute('role') === 'search') return;
    const fields: Raw['fields'] = [];
    const radios = new Set<string>();
    root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input,select,textarea').forEach((el) => {
      const kind = el instanceof HTMLInputElement ? el.type : el instanceof HTMLSelectElement ? 'select' : 'textarea';
      if (['hidden', 'submit', 'button', 'reset', 'image', 'search'].includes(kind) || el.disabled || (el as HTMLInputElement).readOnly) return;
      // Styled choices and file pickers hide the real input behind a visible label. Other hidden fields are bot traps.
      const visible = shown(el) || (['radio', 'checkbox', 'file'].includes(kind) && (shown(labelEl(el)) || shown(el.parentElement)));
      if (!visible) return;
      const key = `${index}-${fields.length}`;
      const hint = [el.getAttribute('autocomplete'), el.getAttribute('name'), el.id, kind].filter(Boolean).join(' ');
      const add = (f: { label: string; type: ScannedField['type']; options?: string[]; required?: boolean; max?: number }) => {
        el.setAttribute('data-aop', key);
        const label = f.label || 'Unlabelled field';
        fields.push({ key, hint, secret: false, required: !!f.required || el.required || el.getAttribute('aria-required') === 'true' || starred(label), ...(f.options ? { options: f.options } : {}), ...(f.max ? { max: f.max } : {}), type: f.type, label: tidy(label) });
      };
      if (kind === 'radio') {
        const name = (el as HTMLInputElement).name;
        if (radios.has(name)) return;
        radios.add(name);
        const group = [...root.querySelectorAll<HTMLInputElement>('input[type=radio]')].filter((r) => r.name === name);
        group.forEach((r, i) => r.setAttribute('data-aop-option', `${key}:${i}`));
        return add({ label: groupLabel(el), type: 'choice', options: group.map((r) => labelOf(r).slice(0, 200)), required: group.some((r) => r.required) });
      }
      if (kind === 'checkbox') {
        const g = groupLabel(el), own = labelOf(el);
        const many = el.closest('fieldset,[role=group]')?.querySelectorAll('input[type=checkbox]').length ?? 0;
        return add({ label: many > 1 && g ? `${g}: ${own}` : own, type: 'checkbox' });
      }
      if (kind === 'file') {
        const own = labelOf(el), g = groupLabel(el);
        return add({ label: /^(attach|upload|browse|choose|select|drop)\b/i.test(own) && g ? g : own, type: 'file', required: el.closest('[role=group]')?.getAttribute('aria-required') === 'true' || starred(g) });
      }
      if (kind === 'select') return add({ label: labelOf(el), type: 'choice', options: [...(el as HTMLSelectElement).options].filter((o) => o.value !== '' && !o.disabled).map((o) => clean(o.textContent).slice(0, 200)).slice(0, 300) });
      const combo = el.getAttribute('role') === 'combobox' || el.getAttribute('aria-autocomplete') === 'list';
      const max = (el as HTMLInputElement).maxLength;
      return add({ label: labelOf(el), type: combo ? 'search_choice' : kind === 'textarea' ? 'long_text' : 'text', ...(max > 0 ? { max } : {}) });
    });
    if (!fields.length) return;
    const buttons = [...root.querySelectorAll<HTMLElement>('button,input[type=submit],input[type=image],[role=button]')].filter((b) => shown(b));
    const nameOf = (b: HTMLElement) => clean(b.textContent) || clean((b as HTMLInputElement).value) || clean(b.getAttribute('aria-label'));
    const isSubmit = (b: HTMLElement) => (b as HTMLButtonElement).type === 'submit' && !!b.closest('form');
    const pick = buttons.filter(isSubmit).at(-1) ?? buttons.filter((b) => /submit|send|apply|sign up|register|request|join|book|next|continue/i.test(nameOf(b))).at(-1);
    pick?.setAttribute('data-aop', `${index}-send`);
    // What the form is for: the page's own title, else the heading just above it, else the first one in it.
    const h1 = [...document.querySelectorAll('h1')].filter((h) => shown(h));
    const above = [...document.querySelectorAll('h1,h2,h3')].filter((h) => shown(h) && !root.contains(h) && h.compareDocumentPosition(root) & Node.DOCUMENT_POSITION_FOLLOWING);
    const heading = clean((h1.length === 1 ? h1[0] : above.at(-1) ?? [...root.querySelectorAll('h1,h2,h3')].find((h) => shown(h)))?.textContent);
    const captcha = [...document.querySelectorAll('iframe')].some((f) => shown(f) && /recaptcha\/(api2|enterprise)\/anchor(?!.*size=invisible)|hcaptcha\.com.*(checkbox|frame=checkbox)|challenges\.cloudflare\.com/i.test(f.src));
    out.push({ index, title: heading.slice(0, 200) || clean(document.title).slice(0, 200) || 'Form', button: pick ? nameOf(pick).slice(0, 100) || 'Submit' : '', fields, captcha });
  });
  return out;
}

const fingerprint = (f: Raw) => createHash('sha256').update(JSON.stringify([f.button, f.fields.map((x) => [x.label, x.type, x.options ?? null, x.required])])).digest('hex').slice(0, 24);

function problemWith(f: Raw): string | undefined {
  if (f.captcha) return 'it asks you to prove you are human, which only the user can do';
  if (f.fields.some((x) => /password/i.test(x.hint))) return 'it needs a password or a sign-in, which only the user should enter';
  const secret = f.fields.find((x) => x.secret && x.required);
  if (secret) return `it asks for "${secret.label}", which only the user should enter`;
  if (!f.button) return 'it has no button to send it';
  if (NEXT.test(f.button)) return 'it has more than one step, which Agent-O-Phone cannot do yet';
  return undefined;
}

export interface Found { frame: Frame; raw: ScannedForm }

/** Every usable form on the page, including ones embedded from another site (many job pages do this). */
export async function scan(page: Page): Promise<Found[]> {
  const found: Found[] = [];
  for (const frame of page.frames()) {
    const raws = await frame.evaluate(scanInPage).catch(() => [] as Raw[]);
    for (const r of raws) {
      for (const f of r.fields) f.secret = SECRET.test(f.label) || /\bcc-|current-password|new-password|one-time-code/.test(f.hint);
      const raw: ScannedForm = { form: fingerprint(r), title: r.title, button: r.button, fields: r.fields.map(({ hint: _hint, ...f }) => f) };
      const problem = problemWith(r);
      found.push({ frame, raw: problem ? { ...raw, problem } : raw });
    }
  }
  return found;
}
