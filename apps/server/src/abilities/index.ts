import type { ToolDef } from '../llm/index.ts';
import { apps } from './apps.ts';
import { calls } from './calls.ts';
import { email } from './email.ts';
import { forms } from './forms.ts';
import { memory } from './memory.ts';
import { research } from './research.ts';
import { shop } from './shop.ts';
import { talk } from './talk.ts';
import type { Ability, Job } from './types.ts';

/** Everything Agent-O-Phone can do, in the order it should try: what it knows, connected apps, lookups and the web, stores, forms, calls. */
export const ABILITIES: Ability[] = [...memory, ...apps, ...research, ...email, ...shop, ...forms, ...calls, ...talk];

const THEN = { type: 'string', description: 'What is still left to do for this task after this is approved and done, e.g. "add it to the calendar". Not the steps you prepare in this same turn. Leave empty if this is the last step.' };

/** The abilities this job can use now, and how the model sees them. */
export async function abilitiesFor(j: Job): Promise<{ find(name: string): Ability | undefined; tools: ToolDef[] }> {
  const usable = (await Promise.all(ABILITIES.map(async (a) => (!a.available || await a.available(j) ? a : null)))).filter((a): a is Ability => !!a);
  return {
    find: (name) => usable.find((a) => a.tool.name === name),
    tools: usable.map((a) => {
      if (!a.acts || j.goal) return a.tool;
      const p = a.tool.parameters as { properties: Record<string, unknown> };
      return { ...a.tool, parameters: { ...p, properties: { ...p.properties, then: THEN } } };
    }),
  };
}
export { emailProblem } from './email.ts';
export type { Ability, Job, Outcome } from './types.ts';
