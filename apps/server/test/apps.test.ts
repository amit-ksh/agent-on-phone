import { test, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'https://example.test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';

const { buildApp } = await import('../src/index.ts');
const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { createAgentWithKey } = await import('../src/core/apikeys.ts');
const { decide, applyEdit, getApproval, effectiveAction } = await import('../src/approvals/engine.ts');
const { executeApproval } = await import('../src/executors/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { describeAction } = await import('../src/voice/speech.ts');
const { run, all } = await import('../src/db/index.ts');
type ToolMeta = import('../src/integrations/apps.ts').ToolMeta;

/** Offline stand-in for Composio. */
const TOOLS: Record<string, ToolMeta> = {
  GITHUB_CREATE_AN_ISSUE: { slug: 'GITHUB_CREATE_AN_ISSUE', toolkit: 'github', name: 'Create issue', description: 'Create an issue', tags: ['createHint'], input: { properties: { owner: {}, repo: {}, title: {}, body: {} }, required: ['owner', 'repo', 'title'] } },
  GITHUB_LIST_ISSUES: { slug: 'GITHUB_LIST_ISSUES', toolkit: 'github', name: 'List issues', description: 'List issues', tags: ['readOnlyHint'], input: { properties: { owner: {}, repo: {} }, required: ['owner', 'repo'] } },
  GITHUB_DELETE_A_REPOSITORY: { slug: 'GITHUB_DELETE_A_REPOSITORY', toolkit: 'github', name: 'Delete repo', description: 'Delete', tags: ['destructiveHint'], input: { properties: { owner: {}, repo: {} }, required: ['owner', 'repo'] } },
  SLACK_SEND_MESSAGE: { slug: 'SLACK_SEND_MESSAGE', toolkit: 'slack', name: 'Send', description: 'Send', tags: ['createHint'], input: { properties: { channel: {}, markdown_text: {} }, required: ['channel'] } },
};
const executed: { slug: string; args: Record<string, unknown> }[] = [];
setAppsProvider({
  configured: true,
  getTool: async (slug) => TOOLS[slug] ?? null,
  listTools: async ({ toolkits }) => Object.values(TOOLS).filter((t) => toolkits.includes(t.toolkit)),
  execute: async (_u, slug, args) => {
    executed.push({ slug, args });
    await new Promise((r) => setTimeout(r, 20));
    return { successful: true, data: { ok: true, slug }, error: null };
  },
  connect: async () => ({ id: 'ca_1', redirect_url: 'https://connect.example/x' }),
  connections: async () => [{ id: 'ca_gh', toolkit: 'github', status: 'ACTIVE', created_at: null }],
  disconnect: async () => {},
});

let app: Awaited<ReturnType<typeof buildApp>>;
let key: string;
let slackOnlyKey: string;

before(async () => {
  ensureOwner();
  key = createAgentWithKey(OWNER_ID, 'Dev agent').key;
  slackOnlyKey = createAgentWithKey(OWNER_ID, 'Slack bot', { allowed_toolkits: ['slack'] }).key;
  app = await buildApp();
});

const post = (url: string, body: unknown, auth = key) => app.inject({ method: 'POST', url, payload: body as object, headers: { authorization: `Bearer ${auth}` } });
const issue = { tool: 'GITHUB_CREATE_AN_ISSUE', arguments: { owner: 'acme', repo: 'web', title: 'Login bug' }, summary: 'Open an issue about the login bug.' };

test('a write tool becomes a pending approval with a server-computed tier', async () => {
  const r = await post('/v1/apps/use', issue);
  assert.equal(r.statusCode, 202);
  const body = r.json();
  assert.equal(body.status, 'pending_approval');
  assert.equal(body.tier, 'medium');
  assert.equal(executed.length, 0, 'nothing runs before the call');
});

test('a destructive tool is high risk and needs the extra code', async () => {
  const r = (await post('/v1/apps/use', { tool: 'GITHUB_DELETE_A_REPOSITORY', arguments: { owner: 'acme', repo: 'web' }, summary: 'Delete the repo.' })).json();
  assert.equal(r.tier, 'high');
  run("UPDATE approvals SET status = 'calling' WHERE id = ?", r.approval_id);
  await assert.rejects(decide(r.approval_id, 'approve', ['voice']), /need the code/);
});

test('a read-only tool runs at once and returns its result', async () => {
  const r = await post('/v1/apps/use', { tool: 'GITHUB_LIST_ISSUES', arguments: { owner: 'acme', repo: 'web' }, summary: 'List issues.' });
  assert.equal(r.statusCode, 200);
  assert.equal(r.json().status, 'done');
  assert.equal(r.json().result.status, 'succeeded');
  assert.equal(executed.at(-1)?.slug, 'GITHUB_LIST_ISSUES');
});

test('unknown tools, bad arguments, unconnected apps and policy are rejected before any call', async () => {
  assert.equal((await post('/v1/apps/use', { ...issue, tool: 'GITHUB_FROBNICATE' })).statusCode, 422);
  assert.equal((await post('/v1/apps/use', { ...issue, arguments: { owner: 'acme', repo: 'web' } })).statusCode, 422, 'missing title');
  assert.equal((await post('/v1/apps/use', { ...issue, arguments: { ...issue.arguments, admin: true } })).statusCode, 422, 'undeclared argument');
  assert.equal((await post('/v1/apps/use', { tool: 'SLACK_SEND_MESSAGE', arguments: { channel: '#general' }, summary: 'Post.' })).statusCode, 409, 'slack not connected');
  assert.equal((await post('/v1/apps/use', issue, slackOnlyKey)).statusCode, 403, 'agent limited to slack');
  assert.equal((await post('/v1/approvals', { summary: 'x', action: { type: 'tool_call', payload: { toolkit: 'slack', tool: 'GITHUB_CREATE_AN_ISSUE', arguments: issue.arguments } } })).statusCode, 422, 'toolkit mismatch');
});

test('an approved tool runs exactly once, even if executed twice at the same time', async () => {
  const { approval_id } = (await post('/v1/apps/use', { ...issue, arguments: { ...issue.arguments, title: 'Once only' } })).json();
  run("UPDATE approvals SET status = 'calling' WHERE id = ?", approval_id);
  const before = executed.length;
  const a = await decide(approval_id, 'approve', ['voice']);
  await Promise.all([executeApproval(a.id, a.action_hash), executeApproval(a.id, a.action_hash), executeApproval(a.id, a.action_hash)]);
  assert.equal(executed.length - before, 1);
  assert.equal(JSON.parse(getApproval(a.id)!.execution_json!).status, 'succeeded');
});

test('edits cannot switch the tool, and a new hash is required', async () => {
  const { approval_id } = (await post('/v1/apps/use', { ...issue, arguments: { ...issue.arguments, title: 'Edit me' } })).json();
  const cur = effectiveAction(getApproval(approval_id)!);
  const beforeHash = getApproval(approval_id)!.action_hash;
  await assert.rejects(applyEdit(approval_id, { type: 'tool_call', payload: { toolkit: 'github', tool: 'GITHUB_DELETE_A_REPOSITORY', arguments: { owner: 'acme', repo: 'web' } } }), /cannot change which app/);
  const edited = await applyEdit(approval_id, { ...cur, payload: { ...(cur as { payload: object }).payload, arguments: { ...issue.arguments, title: 'Edited title' } } } as never);
  assert.notEqual(edited.action_hash, beforeHash);
  assert.match(describeAction(effectiveAction(edited)), /Edited title/);
});

test('spoken summaries come from templates, with a generic fallback', () => {
  assert.equal(describeAction({ type: 'tool_call', payload: { toolkit: 'github', tool: 'GITHUB_MERGE_A_PULL_REQUEST', arguments: { owner: 'acme', repo: 'web', pull_number: 42 } } }), 'merge pull request 42 in acme/web');
  assert.equal(describeAction({ type: 'tool_call', payload: { toolkit: 'notion', tool: 'NOTION_ARCHIVE_A_PAGE', arguments: {} } }), 'use Notion to archive page');
});

test('MCP exposes the app tools', async () => {
  const r = await app.inject({ method: 'POST', url: '/mcp', payload: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream', 'content-type': 'application/json' } });
  const names = r.json().result.tools.map((t: { name: string }) => t.name);
  for (const n of ['list_apps', 'find_app_tools', 'use_app']) assert.ok(names.includes(n), n);
  assert.ok(all("SELECT 1 FROM audit_log WHERE event = 'approval.created'").length > 0);
});
