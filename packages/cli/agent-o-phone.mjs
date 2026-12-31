#!/usr/bin/env node
/**
 * Agent-O-Phone on the command line, for coding agents and scripts. No dependencies.
 *
 *   Agent-O-Phone ask "Deploy the site to production"        asks for your yes; exit code 0 = yes, 1 = no, 2 = no answer
 *   Agent-O-Phone run -- git push --force                    runs a command only after your yes
 *   Agent-O-Phone hook                                       Claude Code PreToolUse hook: asks before risky commands
 *
 * Needs AGENT_O_PHONE_API_KEY (Agents & keys in the dashboard). AGENT_O_PHONE_URL defaults to http://localhost:8080.
 */
import { spawnSync } from 'node:child_process';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { realpathSync } from 'node:fs';

const env = process.env;
const URL_ = () => (env.AGENT_O_PHONE_URL || 'http://localhost:8080').replace(/\/$/, '');
const WAIT_S = () => Number(env.AGENT_O_PHONE_WAIT_SECONDS) || 540;

/** Commands that are hard to undo or reach other people. Everything else runs without asking. */
const RISKY = [
  [/\bgit\s+push\b[^|;&]*(\s--force(-with-lease)?\b|\s-f\b|\s\+\S)/, 'force-push'],
  [/\bgit\s+push\b[^|;&]*\s(--delete|-d|:\S)/, 'delete a remote branch'],
  [/\bgit\s+(reset\s+--hard|clean\s+-\w*f|checkout\s+--\s|restore\s+\.)/, 'throw away local changes'],
  [/\brm\s+(-\w*[rf]\w*\s+)+/, 'delete files'],
  [/\b(Remove-Item|rd|rmdir|del)\b[^|;&]*(-Recurse|-Force|\/s|\/q)/i, 'delete files'],
  [/\b(npm|pnpm|yarn|cargo|gem|twine)\s+publish\b|\btwine\s+upload\b/, 'publish a package'],
  [/\b(vercel|netlify|wrangler|flyctl|fly|cdk|serverless|sls)\s+(--prod|deploy|publish)\b|\bvercel\b[^|;&]*--prod/, 'deploy'],
  [/\b(terraform|tofu|pulumi)\s+(apply|destroy|up)\b/, 'change live infrastructure'],
  [/\bkubectl\s+(delete|apply|scale|drain)\b|\bhelm\s+(upgrade|uninstall)\b/, 'change a live cluster'],
  [/\baws\s+\S+\s+(delete|terminate|remove|put|create)-?\w*/, 'change your AWS account'],
  [/\b(drop\s+(table|database|schema)|truncate\s+table|delete\s+from)\b/i, 'delete data'],
  [/\bgh\s+(repo\s+delete|release\s+create|pr\s+merge)\b/, 'change your GitHub repository'],
];
export const riskOf = (command) => RISKY.find(([re]) => re.test(command))?.[1] ?? null;

async function api(path, body) {
  if (!env.AGENT_O_PHONE_API_KEY) throw new Error('Set AGENT_O_PHONE_API_KEY (create one under Agents & keys in the dashboard).');
  const r = await fetch(`${URL_()}/v1${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${env.AGENT_O_PHONE_API_KEY}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message ?? `Agent-O-Phone answered ${r.status}`);
  return j;
}

/** Asks and waits. Only a yes to exactly this request counts: the answer must carry the hash that was asked about. */
export async function ask(summary, payload) {
  const wait = WAIT_S();
  const asked = await api('/approvals', { summary: summary.slice(0, 500), action: { type: 'custom', payload }, options: ['approve', 'cancel'], expires_in: Math.max(60, wait) });
  const until = Date.now() + wait * 1000;
  while (Date.now() < until) {
    const a = await api(`/approvals/${asked.approval_id}`).catch(() => null); // a short outage is not an answer
    if (a?.status === 'approved' && a.action_hash === asked.action_hash) return 'yes';
    if (a && ['cancelled', 'edited', 'failed'].includes(a.status)) return 'no';
    if (a?.status === 'expired') return 'no answer';
    await new Promise((r) => setTimeout(r, 2000));
  }
  return 'no answer';
}

/** Claude Code calls this before each tool use. No output means "carry on as usual". */
export async function hook(input) {
  const command = input?.tool_input?.command;
  if (typeof command !== 'string') return null;
  const risk = riskOf(command);
  if (!risk) return null;
  const decide = (permissionDecision, permissionDecisionReason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason } });
  try {
    const answer = await ask(`Let the coding agent ${risk} in ${basename(input.cwd ?? process.cwd())}`, { does: risk, command: command.slice(0, 2000), folder: basename(input.cwd ?? process.cwd()) });
    return answer === 'yes' ? decide('allow', 'The user approved this command in Agent-O-Phone.')
      : decide('deny', answer === 'no' ? 'The user said no in Agent-O-Phone. Do not try another way to do the same thing.' : 'The user has not answered in Agent-O-Phone yet, so this was not run. Carry on with something else, or ask them.');
  } catch (e) {
    // Without an answer the command must not run by itself; the normal permission prompt takes over.
    return decide('ask', `Agent-O-Phone couldn't be reached (${e.message}).`);
  }
}

async function main([command, ...args]) {
  if (command === 'hook') {
    let text = '';
    for await (const chunk of process.stdin) text += chunk;
    const out = await hook(JSON.parse(text || '{}'));
    if (out) console.log(JSON.stringify(out));
    return 0;
  }
  if (command === 'ask' && args.length) {
    const answer = await ask(args.join(' '), { does: args.join(' ').slice(0, 2000) });
    console.log(answer);
    return answer === 'yes' ? 0 : answer === 'no' ? 1 : 2;
  }
  if (command === 'run' && args.length) {
    const cmd = args[0] === '--' ? args.slice(1) : args;
    const answer = await ask(`Run "${cmd.join(' ')}" in ${basename(process.cwd())}`, { does: 'run a command', command: cmd.join(' ').slice(0, 2000), folder: basename(process.cwd()) });
    if (answer !== 'yes') { console.error(`Not run: ${answer}.`); return answer === 'no' ? 1 : 2; }
    return spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', shell: process.platform === 'win32' }).status ?? 1;
  }
  console.log('Usage: agent-o-phone ask "what you want to do" | agent-o-phone run -- <command> | agent-o-phone hook');
  return 64;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(e.message); process.exitCode = 3; });
}
