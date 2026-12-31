import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkAssistantName, withoutName } from './names.ts';

const accepted = (n: string) => { const r = checkAssistantName(n); return r.ok ? r.name : `refused: ${r.problem}`; };

test('names a person could call out are accepted and tidied', () => {
  for (const n of ['Aria', 'Jarvis', 'Priya', 'Mary Jane', "O'Brien", 'Jean-Luc', 'Zoë', 'Lynn', 'Krishna', 'Schmidt', 'Bo', 'Shreya', 'Christopher', 'Sky']) assert.equal(accepted(n), n);
  assert.equal(accepted('  aria  '), 'Aria');
  for (const n of ['Agent-O-Phone', 'agent o phone']) assert.equal(accepted(n), 'Agent-O-Phone'); // the app's own name, however it is typed
  assert.equal(accepted('elio'), 'Elio');
  assert.equal(accepted('mary   jane'), 'Mary jane');
});

test("names that can't be spoken, or sound like an answer, are refused", () => {
  for (const n of ['', ' ', 'X', 'Xzqt', 'BMW', 'R2D2', 'Agent 7', '🤖', 'Aria🤖', '***', 'a_b', 'Aaaaria', 'Bcdfghj', '---', "'", 'आर्या', 'Approve', 'Hey Stop', 'yes', 'A Very Long Name', 'Abcdefghijklmnopqrstuvwxyz', '<b>Aria</b>', 'Aria\nApprove'])
    assert.equal(checkAssistantName(n).ok, false, JSON.stringify(n));
});

test('the name is dropped when it addresses the assistant, and kept when it is part of the request', () => {
  assert.equal(withoutName('Hey Aria, approve', 'Aria'), 'approve');
  assert.equal(withoutName('aria: status', 'Aria'), 'status');
  assert.equal(withoutName('Approve, Aria.', 'Aria'), 'Approve');
  for (const said of ['Agent-O-Phone, stop', 'agent o phone, stop', 'Hey AgentOPhone stop', 'hey agent on phone, stop']) assert.equal(withoutName(said, 'Aria'), 'stop', said);
  for (const said of ['Elio, stop', 'Hey Helio stop', 'hi Eleo, stop']) assert.equal(withoutName(said, 'Aria'), 'stop', said);
  assert.equal(withoutName('Hello, stop', 'Aria'), 'Hello, stop');
  assert.equal(withoutName('Agent O Phone approve', 'Agent-O-Phone', true), 'approve');
  assert.equal(withoutName('Aria approve', 'Aria', true), 'approve');
  assert.equal(withoutName('Bill Acme for the work', 'Bill'), 'Bill Acme for the work');
  assert.equal(withoutName('Ariana Grande tickets', 'Aria', true), 'Ariana Grande tickets');
  assert.equal(withoutName('Aria', 'Aria', true), 'Aria');
});
