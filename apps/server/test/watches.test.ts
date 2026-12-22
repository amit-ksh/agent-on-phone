import { test, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.OWNER_PHONE_NUMBER = '+15550000001';

const { ensureOwner, OWNER_ID } = await import('../src/core/users.ts');
const { all, one, run } = await import('../src/db/index.ts');
const { setAppsProvider } = await import('../src/integrations/apps.ts');
const { createGoal, GoalPlan, goalCommand, registerGoalJobs } = await import('../src/goals/index.ts');
const { setMonitors } = await import('../src/goals/watches.ts');
const { drainJobs } = await import('../src/jobs/queue.ts');
const { readFileText } = await import('../src/agent/files.ts');
type Change = import('../src/goals/watches.ts').Change;

setAppsProvider({ configured: true, getTool: async () => null, listTools: async () => [], execute: async () => ({ successful: true, data: {}, error: null }), connect: async () => ({ id: 'c', redirect_url: 'https://x.example' }), connections: async () => [], disconnect: async () => {} });

const open = new Set<string>();
let changes: Change[] = [];
let n = 0;
setMonitors({
  create: async () => { const id = `mon_${++n}`; open.add(id); return id; },
  remove: async (id) => { open.delete(id); },
  changes: async () => { if (n === 99) throw new Error('down'); return changes; },
});
const poll = async () => { run("UPDATE jobs SET run_at = '2000-01-01' WHERE kind = 'watch.poll' AND done_at IS NULL"); await drainPoll(); };
const drainPoll = () => drainJobs(['watch.poll', 'goal.run']);
const runs = () => all<{ prompt: string }>("SELECT prompt FROM tasks WHERE source = 'goal' ORDER BY rowid");
const change = (at: number, title: string): Change => ({ id: title, monitorId: 'mon_1', at: new Date(at).toISOString(), title, summary: 'Now $900', url: 'https://shop.example/desk' });

let goalId = '';
before(async () => {
  ensureOwner(); registerGoalJobs();
  const plan = GoalPlan.parse({ title: 'Buy the desk', each_run: 'Check the price and tell me.', watch: [{ url: 'https://shop.example/desk', look_for: 'price drops' }] });
  goalId = (await createGoal(OWNER_ID, 'Tell me when the desk gets cheaper', plan)).id;
  await drainJobs(['goal.run', 'goal.watch']);
});

test('a running goal watches its page, and a change starts one early run that is told what changed', async () => {
  assert.deepEqual([...open], ['mon_1']);
  assert.equal(runs().length, 1);
  changes = [change(Date.now() + 1000, 'Price dropped')];
  await poll();
  assert.equal(runs().length, 1, 'not within an hour of the last run');
  run('UPDATE goals SET last_run_at = ? WHERE id = ?', new Date(Date.now() - 2 * 3600_000).toISOString(), goalId);
  await poll();
  assert.equal(runs().length, 2);
  assert.match(runs()[1]!.prompt, /Changed: https:\/\/shop\.example\/desk: Price dropped\. Now \$900/);
});

test('the same change is never reported twice, and a failed check keeps the watch going', async () => {
  run('UPDATE goals SET last_run_at = NULL WHERE id = ?', goalId);
  await poll();
  assert.equal(runs().length, 2);
  n = 99; const quiet = console.error; console.error = () => {};
  await poll();
  console.error = quiet; n = 1;
  assert.equal(all("SELECT 1 FROM jobs WHERE kind = 'watch.poll' AND done_at IS NULL").length, 1);
});

test('pausing removes the monitor, resuming brings it back, stopping ends it and the polling', async () => {
  goalCommand(OWNER_ID, 'pause'); await drainJobs(['goal.watch']);
  assert.equal(open.size, 0);
  goalCommand(OWNER_ID, 'resume'); await drainJobs(['goal.watch']);
  assert.equal(open.size, 1);
  goalCommand(OWNER_ID, 'stop'); await drainJobs(['goal.watch']);
  assert.equal(open.size, 0);
  await poll();
  assert.equal(one("SELECT 1 FROM jobs WHERE kind = 'watch.poll' AND done_at IS NULL"), undefined);
});

test('a watch needs exactly one of a page or a search', () => {
  const w = (o: object) => GoalPlan.shape.watch.safeParse([{ look_for: 'changes', ...o }]).success;
  assert.equal(w({ url: 'https://a.example' }), true);
  assert.equal(w({ search: 'go jobs' }), true);
  assert.equal(w({}), false);
  assert.equal(w({ url: 'file:///etc/passwd' }), false);
  assert.equal(w({ url: 'https://a.example', search: 'go jobs' }), false);
});

test('text files are read on the server; unknown types are ignored', async () => {
  const bytes = new TextEncoder().encode(' Sam Rivera, Go and Postgres ');
  assert.deepEqual(await readFileText(bytes, 'cv.txt', 'application/octet-stream'), { name: 'cv.txt', text: 'Sam Rivera, Go and Postgres' });
  assert.equal(await readFileText(bytes, 'setup.exe', 'application/octet-stream'), null);
  assert.equal(await readFileText(new Uint8Array(6 * 1024 * 1024), 'big.txt', 'text/plain'), null);
});
