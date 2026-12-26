import { test, before } from 'node:test';
import assert from 'node:assert/strict';

// Must run before any server module loads: in-memory database, no .env, no live server or queue.
process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';

const { buildApp } = await import('../src/index.ts');
const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { createAgentWithKey } = await import('../src/core/apikeys.ts');
const { all, run } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { forgetConnections } = await import('../src/integrations/tools.ts');

// No mail app connected yet; the test connects one later.
const connections: { id: string; toolkit: string; status: string; created_at: string | null }[] = [];
setAppsProvider({
  configured: true,
  getTool: async () => null,
  listTools: async () => [],
  execute: async () => ({ successful: true, data: {}, error: null }),
  connect: async () => ({ id: 'cr_1', redirect_url: 'https://connect.example/gmail' }),
  connections: async () => connections,
  disconnect: async () => {},
});

let app: Awaited<ReturnType<typeof buildApp>>;
let key: string;
const email = { type: 'send_email', payload: { to: ['priya@example.com'], subject: 'Q3 report', body: 'Attached.' } };
const ask = () => app.inject({ method: 'POST', url: '/v1/approvals', payload: { summary: 'Email Priya the Q3 report', action: email }, headers: { authorization: `Bearer ${key}` } });
const links = () => all<{ token: string; toolkit: string; status: string }>('SELECT token, toolkit, status FROM connect_links WHERE user_id = ?', OWNER_ID);

before(async () => {
  ensureOwner();
  key = createAgentWithKey(OWNER_ID, 'Connect test agent').key;
  app = await buildApp();
});

test('an email with no mail app connected is refused before any call, and a sign-in link is sent', async () => {
  const r = await ask();
  assert.equal(r.statusCode, 409);
  assert.equal(r.json().error.code, 'app_not_connected');
  assert.deepEqual(links().map((l) => l.toolkit), ['gmail', 'outlook']); // nothing says which one they use
  assert.equal(all('SELECT id FROM approvals WHERE summary = ?', 'Email Priya the Q3 report').length, 0);
});

test('asking again reuses the live link instead of messaging twice', async () => {
  await ask();
  assert.equal(links().length, 2);
});

test('the link opens the app sign-in and is watched until connected', async () => {
  const { token } = links()[0]!;
  const r = await app.inject({ method: 'GET', url: `/c/${token}` });
  assert.equal(r.statusCode, 302);
  assert.equal(r.headers.location, 'https://connect.example/gmail');
  assert.equal(links()[0]!.status, 'opened');
  assert.equal(all("SELECT id FROM jobs WHERE kind = 'connect.watch'").length, 1);
});

test('expired or unknown links show a friendly page, never a sign-in', async () => {
  run("UPDATE connect_links SET expires_at = '2000-01-01T00:00:00.000Z'");
  for (const t of [links()[0]!.token, 'nope']) {
    const r = await app.inject({ method: 'GET', url: `/c/${t}` });
    assert.equal(r.statusCode, 410);
    assert.match(r.body, /expired/);
  }
});

test('once Gmail is connected, the same request goes ahead', async () => {
  connections.push({ id: 'ca_gmail', toolkit: 'gmail', status: 'ACTIVE', created_at: null });
  forgetConnections(OWNER_ID);
  const r = await ask();
  assert.equal(r.statusCode, 202); // accepted: the user will be called
  assert.equal(r.json().status, 'pending');
});
