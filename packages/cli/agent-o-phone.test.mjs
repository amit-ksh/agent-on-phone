import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { ask, hook, riskOf } from './agent-o-phone.mjs';

let server, asked, verdict;
before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.headers.authorization !== 'Bearer pah_live_test') { res.statusCode = 401; return res.end('{"error":{"message":"bad or missing API key"}}'); }
      if (req.method === 'POST') { asked = JSON.parse(body); return res.end('{"approval_id":"apr_1","action_hash":"sha256:a","status":"pending"}'); }
      res.end(JSON.stringify(verdict));
    });
  }).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  process.env.AGENT_O_PHONE_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.AGENT_O_PHONE_WAIT_SECONDS = '3';
});
after(() => server.close());
beforeEach(() => { process.env.AGENT_O_PHONE_API_KEY = 'pah_live_test'; asked = undefined; verdict = { status: 'approved', action_hash: 'sha256:a' }; });
const bash = (command) => hook({ tool_name: 'Bash', cwd: '/work/shop', tool_input: { command } });

test('only commands that are hard to undo are asked about', () => {
  for (const c of ['git push --force', 'git push -f origin main', 'git push origin +main', 'git reset --hard HEAD~3', 'rm -rf build', 'cd x && rm -r -f y', 'npm publish', 'vercel --prod', 'terraform apply', 'kubectl delete pod x', 'psql -c "DROP TABLE users"', 'Remove-Item -Recurse dist', 'gh pr merge 4']) assert.ok(riskOf(c), c);
  for (const c of ['git push', 'git push origin main', 'git status', 'npm test', 'ls -la', 'rm file.txt', 'git push origin fix-force-field', 'vercel dev', 'terraform plan', 'echo hello']) assert.equal(riskOf(c), null, c);
});

test('a yes lets the command run; safe commands never ask', async () => {
  assert.equal((await bash('git push --force')).hookSpecificOutput.permissionDecision, 'allow');
  assert.equal(asked.action.payload.command, 'git push --force');
  assert.equal(asked.action.payload.folder, 'shop');
  asked = undefined;
  assert.equal(await bash('git status'), null);
  assert.equal(asked, undefined);
});

test('no, silence, or a yes to something else never lets it run', async () => {
  verdict = { status: 'cancelled', action_hash: 'sha256:a' };
  assert.equal((await bash('git push --force')).hookSpecificOutput.permissionDecision, 'deny');
  verdict = { status: 'pending', action_hash: 'sha256:a' };
  assert.equal((await bash('git push --force')).hookSpecificOutput.permissionDecision, 'deny');
  verdict = { status: 'approved', action_hash: 'sha256:other' };
  assert.equal(await ask('x', {}), 'no answer');
});

test('if Agent-O-Phone is out of reach, Claude Code asks as usual', async () => {
  process.env.AGENT_O_PHONE_API_KEY = '';
  assert.equal((await bash('git push --force')).hookSpecificOutput.permissionDecision, 'ask');
});

test('works as a command', async () => {
  const run = (args, input = '') => new Promise((done) => { const p = spawn(process.execPath, [new URL('./agent-o-phone.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), ...args]); let out = ''; p.stdout.on('data', (c) => (out += c)); p.on('close', (code) => done({ code, out: out.trim() })); p.stdin.end(input); });
  assert.deepEqual(await run(['ask', 'Deploy the site']), { code: 0, out: 'yes' });
  verdict = { status: 'cancelled' };
  assert.deepEqual(await run(['ask', 'Deploy the site']), { code: 1, out: 'no' });
  assert.match((await run(['hook'], JSON.stringify({ cwd: '/w', tool_input: { command: 'rm -rf /' } }))).out, /"deny"/);
});
