/**
 * How long people waited for the first word of each answer on real calls, from the call records. Only reads.
 *
 *   pnpm --filter @pah/server calls:speed        the last 7 days
 *   pnpm --filter @pah/server calls:speed 1      the last day
 *
 * It counts from the moment the finished sentence reaches Agent-O-Phone to the moment its first words leave. Hearing the end of a
 * sentence and making the voice are Twilio's part and come on top.
 */
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.ts';

const days = Number(process.argv[2] ?? 7) || 7;
const file = config.DATABASE_URL.replace(/^file:/, '');
const db = new DatabaseSync(/^([a-z]:|\/)/i.test(file) ? file : fileURLToPath(new URL(`../${file}`, import.meta.url)), { readOnly: true });
const calls = db.prepare('SELECT purpose, transcript_json t FROM calls WHERE created_at > ?').all(new Date(Date.now() - days * 86_400_000).toISOString()) as { purpose: string; t: string }[];
const by = new Map<string, number[]>();
for (const c of calls) for (const l of JSON.parse(c.t) as { ms?: number }[]) if (l.ms !== undefined) for (const k of [c.purpose, 'all calls']) by.set(k, [...(by.get(k) ?? []), l.ms]);
if (!by.size) console.log(`No answers were timed on calls in the last ${days} day${days === 1 ? '' : 's'}.`);
for (const [what, ms] of [...by].sort((a, b) => a[1].length - b[1].length)) {
  ms.sort((a, b) => a - b);
  console.log(`${what.padEnd(10)} ${String(ms.length).padStart(4)} answers   typical ${ms[ms.length >> 1]} ms   9 in 10 within ${ms[Math.floor(ms.length * 0.9)]} ms   slowest ${ms.at(-1)} ms`);
}
