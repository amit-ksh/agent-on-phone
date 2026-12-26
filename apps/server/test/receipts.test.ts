import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const { issueReceipt, verifyReceipt } = await import('../src/core/receipts.ts');

test('the first approvals ever, at the same moment, all get a receipt that can be checked', async () => {
  const hashes = ['a', 'b', 'c'];
  const receipts = await Promise.all(hashes.map((actionHash) => issueReceipt({ userId: 'u', agentId: null, actionHash, tier: 'high', approvedVia: ['voice'] })));
  for (const [i, r] of receipts.entries()) assert.equal((await verifyReceipt(r, hashes[i]!)).action_hash, hashes[i]);
});
