import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'test';
const { classifyRisk } = await import('@pah/core');
const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { saveFile } = await import('../src/files/store.ts');
const { closeBrowser, isPublicUrl, visit } = await import('../src/forms/browser.ts');
const { agreesTo, prepareForm, readForms, submitForm, withValues } = await import('../src/forms/index.ts');
const { createApproval } = await import('../src/approvals/engine.ts');
const { explain, oneLine, resultLine } = await import('../src/orchestrator/summary.ts');

ensureOwner();
let site: Server, base = '', hasBrowser = true;
let posts: string[] = [];
let extra = ''; // a change to the page between reading and sending
let answer = '<h1>Thank you, we received your application.</h1>';

const APPLY = () => `<title>Jobs</title><h1>Frontend Engineer</h1>
<form action="/send" method="post" enctype="multipart/form-data">
  <label>Full name * <input name="name" required maxlength="40"></label>
  <label for="e">Email</label><input id="e" name="email" type="email" required>
  <label>Country <select name="country"><option value="">Pick one</option><option>Germany</option><option>Spain</option></select></label>
  <fieldset><legend>Do you need a visa?</legend><label><input type="radio" name="visa" value="1"> Yes</label><label><input type="radio" name="visa" value="0"> No</label></fieldset>
  <label>Why us? <textarea name="why"></textarea></label>
  <label>Resume <input type="file" name="cv"></label>
  <label><input type="checkbox" name="terms" required> I agree to the privacy policy</label>
  <div style="position:absolute;left:-9999px"><label>Leave empty <input name="website"></label></div>
  <input type="hidden" name="token" value="t">${extra}
  <button type="button">Save draft</button><button type="submit">Submit application</button>
</form>`;
const PAGES: Record<string, () => string> = {
  '/apply': APPLY,
  '/embedded': () => '<h1>Careers</h1><iframe src="/apply" style="width:900px;height:900px"></iframe>',
  '/login': () => '<form><label>Email <input name="e"></label><label>Password <input type="password" name="p"></label><button>Sign in</button></form>',
  '/card': () => '<form><label>Name <input name="n"></label><label>Card number <input name="c" required></label><button>Send</button></form>',
  '/steps': () => '<form><label>Name <input name="n"></label><button>Next</button></form>',
  '/inside': () => '<script>fetch("http://10.0.0.1/").catch(()=>{document.title="blocked"})</script>',
};
before(async () => {
  site = createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.method === 'POST') { const parts: Buffer[] = []; req.on('data', (c) => parts.push(c)); req.on('end', () => { posts.push(Buffer.concat(parts).toString()); res.end(answer); }); return; }
    res.end(PAGES[req.url!]?.() ?? '');
  }).listen(0, '127.0.0.1');
  await new Promise((r) => site.once('listening', r));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  hasBrowser = await visit(`${base}/steps`, async () => true).catch(() => false);
});
after(async () => { await closeBrowser(); site.close(); });

const file = () => saveFile({ userId: OWNER_ID, name: 'resume.pdf', mime: 'application/pdf', bytes: Buffer.from('my resume'), text: 'my resume', source: 'dashboard' });
/** Answers by label, as the worker would give them by key. */
async function fill(answers: Record<string, string>, path = '/apply') {
  const { forms: [f] } = await readForms(base + path);
  return prepareForm(OWNER_ID, { url: base + path, form: f!.form, values: Object.entries(answers).map(([l, value]) => ({ key: f!.fields.find((x) => x.label.startsWith(l))!.key, value })) });
}
const GOOD = { 'Full name': 'Sam Rivera', Email: 'sam@acme.example', Country: 'spain', 'Do you': 'no', Why: 'I like\nforms', 'I agree': 'yes' };
const it = (name: string, fn: () => Promise<void>) => test(name, async (t) => { if (!hasBrowser) return t.skip('no browser on this computer'); posts = []; extra = ''; await fn(); });

test('Agent-O-Phone only opens public web addresses', async () => {
  for (const bad of ['http://localhost:8080/api/me', 'http://10.1.2.3/', 'http://169.254.169.254/latest', 'http://[::1]/', 'http://[::ffff:192.168.0.1]/', 'file:///etc/passwd', 'http://user:pw@93.184.216.34/', 'nonsense']) assert.equal(await isPublicUrl(bad), false, bad);
  assert.equal(await isPublicUrl('https://93.184.216.34/'), true);
});

it('reads a form as a person sees it, without bot traps, and sends nothing', async () => {
  const { forms } = await readForms(`${base}/apply`);
  assert.equal(forms.length, 1);
  assert.equal(forms[0]!.title, 'Frontend Engineer');
  assert.equal(forms[0]!.button, 'Submit application');
  assert.deepEqual(forms[0]!.fields.map((f) => [f.label, f.type, f.required]), [
    ['Full name', 'text', true], ['Email', 'text', true], ['Country', 'choice', false], ['Do you need a visa?', 'choice', false],
    ['Why us?', 'long_text', false], ['Resume', 'file', false], ['I agree to the privacy policy', 'checkbox', true],
  ]);
  assert.deepEqual(forms[0]!.fields[3]!.options, ['Yes', 'No']);
  assert.equal(posts.length, 0);
});

it('sends exactly what was approved, once', async () => {
  const p = await fill({ ...GOOD, Resume: file().id });
  assert.equal(p.fields.find((f) => f.label === 'Country')!.value, 'Spain');
  const r = await submitForm(OWNER_ID, p);
  assert.equal(r.status, 'succeeded');
  assert.equal(posts.length, 1);
  for (const part of ['Sam Rivera', 'sam@acme.example', 'Spain', 'my resume', 'filename="resume.pdf"', 'name="terms"']) assert.ok(posts[0]!.includes(part), part);
  assert.match(posts[0]!, /name="visa"\s+0/);
  assert.match(posts[0]!, /name="website"\s+--/); // the trap stayed empty
});

it('works for a form embedded in another page', async () => {
  assert.equal((await submitForm(OWNER_ID, await fill(GOOD, '/embedded'))).status, 'succeeded');
});

it('sends nothing if the form changed after it was approved', async () => {
  const p = await fill(GOOD);
  extra = '<label>Expected salary <input name="salary"></label>';
  await assert.rejects(submitForm(OWNER_ID, p), /changed since you approved it, so nothing was sent/);
  assert.equal(posts.length, 0);
});

it('never reports success it did not see', async () => {
  const p = await fill(GOOD);
  answer = '<p>Loading</p>';
  assert.equal((await submitForm(OWNER_ID, p)).status, 'unconfirmed');
  answer = `<div role="alert">Email is not valid</div>${APPLY()}`;
  const r = await submitForm(OWNER_ID, p);
  assert.deepEqual([r.status, (r as { error?: string }).error], ['failed', 'Email is not valid']);
  answer = '<h1>Thank you, we received your application.</h1>';
});

it('refuses missing answers, invented choices and forms only the user should fill in', async () => {
  await assert.rejects(fill({ 'Full name': 'Sam' }), /"Email" is required.*"I agree to the privacy policy" is required.*never make one up/);
  await assert.rejects(fill({ ...GOOD, Country: 'Narnia' }), /must be one of: Germany, Spain/);
  await assert.rejects(fill({ Email: 'a@b.example', Password: 'x' }, '/login'), /password or a sign-in/);
  await assert.rejects(fill({ Name: 'Sam' }, '/card'), /"Card number", which only the user should enter/);
  await assert.rejects(fill({ Name: 'Sam' }, '/steps'), /more than one step/);
  assert.equal(posts.length, 0);
});

it('a page cannot reach the network Agent-O-Phone runs in', async () => {
  assert.equal(await visit(`${base}/inside`, async (page) => { await page.waitForTimeout(300); return page.title(); }), 'blocked');
});

it('the user hears about files and terms, and a change can only touch the answers', async () => {
  const p = await fill({ ...GOOD, Resume: file().id });
  assert.deepEqual(agreesTo(p), ['I agree to the privacy policy']);
  const action = { type: 'submit_form' as const, payload: p };
  assert.match(await oneLine(action), /^Send the "Frontend Engineer" form on 127\.0\.0\.1 with resume\.pdf attached, which also agrees to their terms/);
  assert.ok((await explain(action)).length > 10);
  assert.match(await resultLine(action, 'the form on that page has changed since you approved it, so nothing was sent'), /wasn't sent: .*approved it\. Do it yourself here: http/);
  const name = p.fields[0]!.key;
  const edited = withValues(p, new Map([[name, 'Sam R.']]));
  assert.equal(edited.fields[0]!.value, 'Sam R.');
  assert.deepEqual({ ...edited, fields: edited.fields.slice(1) }, { ...p, fields: p.fields.slice(1) });
  assert.throws(() => withValues(p, new Map([[name, '']])), /required/);
  assert.equal(classifyRisk(action, { preset: 'balanced' }).tier, 'medium');
  assert.equal(classifyRisk({ ...action, payload: { ...p, button: 'Place order' } }, { preset: 'balanced' }).tier, 'high');
  // Labels must come from the page, so an outside agent can't submit its own description of a form.
  await assert.rejects(createApproval({ userId: OWNER_ID, summary: 'x', action, expires_in: 3600, options: ['approve'] } as never), /forms are prepared by Agent-O-Phone/);
});
