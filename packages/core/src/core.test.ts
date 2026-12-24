import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Action, actionHash, canonicalize, classifyRisk, canTransition, classifyTool } from './index.ts';

const email = Action.parse({ type: 'send_email', payload: { to: ['support@acme.com'], subject: 'Cancel my trial', body: 'Please cancel.' } });

test('canonicalize sorts keys and drops undefined', () => {
  assert.equal(canonicalize({ b: 1, a: [1, { d: undefined, c: 'x' }] }), '{"a":[1,{"c":"x"}],"b":1}');
});

test('hash is stable across key order and changes on edit', () => {
  const reordered = { payload: { body: 'Please cancel.', subject: 'Cancel my trial', to: ['support@acme.com'] }, type: 'send_email' } as Action;
  assert.equal(actionHash(email), actionHash(reordered));
  const edited = Action.parse({ ...email, payload: { ...email.payload, body: 'Please cancel. Order 1234.' } });
  assert.notEqual(actionHash(email), actionHash(edited));
  assert.match(actionHash(email), /^sha256:[0-9a-f]{64}$/);
});

test('strict payloads reject unknown fields', () => {
  assert.throws(() => Action.parse({ type: 'send_email', payload: { to: ['a@b.co'], subject: 's', body: 'b', bcc_everyone: true } }));
});

test('risk is derived from the action, not claimed', () => {
  assert.equal(classifyRisk(email, { preset: 'balanced' }).tier, 'medium');
  const pay = Action.parse({ type: 'payment', payload: { amount_cents: 4900, currency: 'USD', payee: 'Acme' } });
  assert.equal(classifyRisk(pay, { preset: 'balanced' }).tier, 'high');
  assert.equal(classifyRisk(Action.parse({ type: 'custom', payload: {} }), { preset: 'balanced' }).tier, 'medium');
});

test('terminal approvals cannot move', () => {
  assert.equal(canTransition('approved', 'cancelled'), false);
  assert.equal(canTransition('calling', 'approved'), true);
});

test('connected-app tools: reads are low only when slug and app hint agree', () => {
  const t = (tool: string, tags: string[], preset: 'cautious' | 'balanced' = 'balanced') => classifyTool({ toolkit: tool.split('_')[0]!.toLowerCase(), tool, tags, preset }).tier;
  assert.equal(t('GMAIL_FETCH_EMAILS', ['readOnlyHint']), 'low');
  assert.equal(t('GMAIL_FETCH_EMAILS', ['readOnlyHint'], 'cautious'), 'medium');
  assert.equal(t('GMAIL_FETCH_EMAILS', []), 'high', 'a read without the app hint is unknown');
  assert.equal(t('GMAIL_SEND_EMAIL', ['createHint', 'readOnlyHint']), 'medium', 'a lying hint cannot lower a write');
  assert.equal(t('GITHUB_CREATE_AN_ISSUE', ['createHint']), 'medium');
  assert.equal(t('GITHUB_MERGE_A_PULL_REQUEST', ['updateHint']), 'high');
  assert.equal(t('GITHUB_DELETE_A_REPOSITORY', ['destructiveHint']), 'high');
  assert.equal(t('GOOGLECALENDAR_UPDATE_EVENT', ['updateHint', 'destructiveHint']), 'high');
  assert.equal(t('STRIPE_CREATE_REFUND', ['createHint']), 'high');
  assert.equal(t('VERCEL_CREATE_NEW_DEPLOYMENT', ['createHint']), 'high');
  assert.equal(t('GITHUB_ADD_A_REPOSITORY_COLLABORATOR', ['createHint']), 'high');
  assert.equal(t('NOTION_FETCH_BLOCK_CHILDREN', ['readOnlyHint']), 'low');
  assert.equal(t('ACME_FROBNICATE_WIDGET', []), 'high');
});

test('tool_call actions are strict and go through classifyRisk', () => {
  const action = Action.parse({ type: 'tool_call', payload: { toolkit: 'github', tool: 'GITHUB_CREATE_AN_ISSUE', arguments: { owner: 'a', repo: 'b', title: 'c' } } });
  assert.equal(classifyRisk(action, { preset: 'balanced', toolTags: ['createHint'] }).tier, 'medium');
  assert.throws(() => Action.parse({ type: 'tool_call', payload: { toolkit: 'GitHub', tool: 'x', arguments: {} } }));
  assert.throws(() => Action.parse({ type: 'tool_call', payload: { toolkit: 'github', tool: 'GITHUB_X', arguments: {}, tier: 'low' } }));
});

test('an order is always high risk, and its total must add up', () => {
  const order = (total_cents: number) => ({ type: 'order', payload: { store: 'shop', store_name: 'Shop', items: [{ id: 'm', name: 'Milk', qty: 2, price_cents: 6000 }], fees: [{ label: 'Delivery', cents: 2500 }], total_cents, currency: 'INR', address: '12 Park Street', pay_with: 'cash on delivery' } });
  assert.equal(classifyRisk(Action.parse(order(14500)), { preset: 'balanced' }).tier, 'high');
  assert.throws(() => Action.parse(order(9900)), /sum of the items/);
});
