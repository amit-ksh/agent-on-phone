import { useState } from 'react';
import { Button, Card, Field, Input, Select, Skeleton, Switch } from '@pah/ui';
import { X } from 'lucide-react';
import { CodeForm, Load } from '../components.tsx';
import { data, keys, useAction, useRules, type Rules } from '../data/index.ts';

const CURRENCIES = ['INR', 'USD', 'EUR', 'GBP', 'AED', 'SGD', 'AUD', 'CAD'];

/** The user's own rules. Stricter saves at once; anything that gives Agent-O-Phone more freedom asks for a code from their phone. */
export function RulesCard() {
  const q = useRules();
  return <Card className="stack"><h2 className="h4">Your rules</h2><Load q={q} what="your rules" skeleton={<><Skeleton h={60} /><Skeleton h={60} /></>}>{(r) => <Editor key={JSON.stringify(r)} rules={r} />}</Load></Card>;
}

function Editor({ rules }: { rules: Rules }) {
  const [limit, setLimit] = useState(String(rules.limit));
  const [never, setNever] = useState('');
  /** What waits for the code. */
  const [held, setHeld] = useState<Partial<Rules> | null>(null);
  const save = useAction((p: Partial<Rules>) => data.saveRules(p), [keys.rules], (r) => (r === 'saved' ? 'Rule saved' : undefined));
  const put = async (p: Partial<Rules>) => {
    const r = await save.mutateAsync([p]).catch(() => null);
    setHeld(r === 'code_needed' ? p : null);
    return r === 'saved';
  };
  const amount = Number(limit), badLimit = !limit.trim() || !(amount >= 0 && amount <= 1_000_000);
  if (held) return <CodeForm action="Save rule" why="This gives Agent-O-Phone more freedom, so it needs a code." onDone={() => put(held)} onBack={() => { setHeld(null); setLimit(String(rules.limit)); }} />;
  return <>
    <form className="rules-limit" noValidate onSubmit={(e) => { e.preventDefault(); if (!badLimit) void put({ limit: amount }); }}>
      <Field label="Most that one order may cost" error={badLimit ? 'Enter an amount.' : undefined}><Input inputMode="decimal" value={limit} onChange={(e) => setLimit(e.target.value)} /></Field>
      <Field label="Currency"><Select value={rules.currency} onChange={(e) => void put({ currency: e.target.value })}>{[...new Set([rules.currency, ...CURRENCIES])].map((c) => <option key={c}>{c}</option>)}</Select></Field>
      {!badLimit && amount !== rules.limit && <Button variant="secondary" type="submit" loading={save.isPending}>Save</Button>}
    </form>
    <p className="caption" style={{ fontSize: 14 }}>Every order still needs your yes on a call, with a code.</p>
    <hr className="divider" />
    <Switch label="Scheduled jobs may read my email" description="For things like finding bills on their own. Off, they only read email if you asked for a job about email." checked={rules.readEmail} onCheckedChange={(readEmail) => void put({ readEmail })} />
    <hr className="divider" />
    <div className="stack" style={{ ['--gap' as string]: '8px' }}>
      <h3 className="label">Never do this</h3>
      {rules.never.length > 0 && <ul className="know-list">{rules.never.map((n) => (
        <li key={n} className="know-recipe"><span className="small" style={{ color: 'var(--ink)' }}>{n}</span><Button icon size="sm" variant="ghost" aria-label={`Remove the rule: ${n}`} onClick={() => void put({ never: rules.never.filter((x) => x !== n) })}><X /></Button></li>
      ))}</ul>}
      <form className="rules-never" onSubmit={async (e) => { e.preventDefault(); if (never.trim().length >= 3) await put({ never: [...rules.never, never.trim()] }); }}>
        <Field label="New rule" hint="If it names an email address, website or phone number, Agent-O-Phone can't contact it at all. Other rules are instructions it follows."><Input value={never} onChange={(e) => setNever(e.target.value)} placeholder="Never email boss@acme.com" maxLength={200} /></Field>
        <Button variant="secondary" type="submit" disabled={never.trim().length < 3} loading={save.isPending}>Add</Button>
      </form>
    </div>
  </>;
}
