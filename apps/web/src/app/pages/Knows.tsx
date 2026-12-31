import { useState, type ReactNode } from 'react';
import { Badge, Button, Card, Composer, Dialog, Empty, Field, Input, Skeleton, Switch } from '@pah/ui';
import { Brain, CalendarClock, ChevronRight, Plus, ShoppingBasket, Trash2 } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { Load } from '../components.tsx';
import { data, keys, useAction, useKnows, useMe, type Known } from '../data/index.ts';

const KIND: Record<Known['kind'], string> = { item: 'At home', bill: 'Bills', subscription: 'Subscriptions', purchase: 'Purchases', person: 'People', date: 'Dates', document: 'Documents', parcel: 'Parcels', place: 'Places', fact: 'Other things' };
const DATE_LABEL: Record<Known['kind'], string> = { item: 'Needed on', bill: 'Due on', subscription: 'Renews on', purchase: 'Warranty ends', person: 'Birthday', date: 'On', document: 'Expires on', parcel: 'Arrives on', place: 'On', fact: 'On' };
const SOON_DAYS = 30;
const words = (o: Known['details']) => Object.entries(o).map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(', ');

function Row({ k, onOpen }: { k: Known; onOpen: (k: Known) => void }) {
  const about = [k.amount, ...k.facts, words(k.details)].filter(Boolean).join(' · ');
  return (
    <li><button type="button" className="know" onClick={() => onOpen(k)} aria-label={`${k.name}. ${about}. Change or forget`}>
      <span className="know-text"><span className="know-name">{k.name}</span>{about && <span className="caption">{about}</span>}</span>
      {k.onList ? <Badge tone="info">On your list</Badge> : k.low ? <Badge tone="warn">Running low</Badge> : k.days !== undefined && k.days < 0 && k.kind === 'bill' ? <Badge tone="danger">Overdue</Badge> : null}
      <ChevronRight size={16} aria-hidden="true" />
    </button></li>
  );
}
function Group({ id, title, icon, children }: { id: string; title: string; icon?: ReactNode; children: ReactNode }) {
  return <Card className="stack" style={{ ['--gap' as string]: '10px' }} role="region" aria-labelledby={id}><h2 className="h4 know-head" id={id}>{icon}{title}</h2>{children}</Card>;
}

/** Correct one thing, or make Agent-O-Phone forget it. */
function EditDialog({ k, onClose }: { k: Known; onClose: () => void }) {
  const [f, setF] = useState({ name: k.name, amount: k.amountValue === undefined ? '' : String(k.amountValue), date: k.date ?? '', onList: k.onList });
  const [sure, setSure] = useState(false);
  const save = useAction(() => data.editKnown(k.id, { name: f.name.trim(), amount: f.amount.trim() === '' ? null : Number(f.amount), date: f.date || null, onList: f.onList }), [keys.knows], () => 'Saved');
  const drop = useAction(() => data.forget(k.id), [keys.knows], () => `Forgot ${k.name}`);
  const badAmount = f.amount.trim() !== '' && !(Number(f.amount) >= 0);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={k.name} description={k.source === 'a job' ? 'Found by a job. Correct it if it is wrong.' : 'You told Agent-O-Phone this.'}>
      <form className="stack" noValidate onSubmit={async (e) => { e.preventDefault(); if (!f.name.trim() || badAmount) return; if (await save.mutateAsync([]).then(() => true, () => false)) onClose(); }}>
        <Field label="Name" error={f.name.trim() ? undefined : 'Give it a name.'}><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label={`Amount${k.currency ? ` (${k.currency})` : ''}`} error={badAmount ? 'Enter a number, like 1240 or 1240.50.' : undefined}><Input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} /></Field>
        <Field label={DATE_LABEL[k.kind]}><Input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        {k.kind === 'item' && <Switch label="On your shopping list" checked={f.onList} onCheckedChange={(onList) => setF({ ...f, onList })} />}
        <div className="row-between">
          {sure ? <span className="row"><Button type="button" variant="danger" loading={drop.isPending} onClick={async () => { if (await drop.mutateAsync([]).then(() => true, () => false)) onClose(); }}>Yes, forget it</Button><Button type="button" variant="ghost" onClick={() => setSure(false)}>Keep it</Button></span>
            : <Button type="button" variant="ghost" onClick={() => setSure(true)}><Trash2 /> Forget this</Button>}
          <Button variant="primary" type="submit" loading={save.isPending}>Save</Button>
        </div>
      </form>
    </Dialog>
  );
}

export default function Knows() {
  const q = useKnows();
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const tell = useAction((t: string) => data.createTask(t), [keys.knows, keys.tasks], () => "Got it. It'll show up here in a few seconds.");
  const dropRecipe = useAction((id: string) => data.forget(id), [keys.knows], () => 'Forgotten');
  const open = q.data?.records.find((r) => r.id === openId);
  const ai = useMe().data?.assistantName ?? 'your assistant';
  return (
    <div className="page">
      <PageHeader title={`What ${ai} knows`} lead={`Things you told ${ai}, or that it found while working for you. Correct or delete anything. Card numbers, passwords and identity numbers are never saved.`}
        actions={<Button variant="primary" onClick={() => setAdding(true)}><Plus /> Tell {ai} something</Button>} />
      <Load q={q} what="what Agent-O-Phone knows" skeleton={<><Skeleton h={140} /><Skeleton h={200} /></>}>{(d) => {
        const active = d.records.filter((r) => r.active), past = d.records.filter((r) => !r.active);
        const soon = active.filter((r) => r.days !== undefined && r.days <= SOON_DAYS && r.kind !== 'item');
        const items = active.filter((r) => r.kind === 'item').sort((a, b) => Number(b.onList) - Number(a.onList) || Number(b.low) - Number(a.low) || a.name.localeCompare(b.name));
        const rest = active.filter((r) => !soon.includes(r) && r.kind !== 'item');
        const row = (k: Known) => <Row key={k.id} k={k} onOpen={(x) => setOpenId(x.id)} />;
        if (!d.records.length && !d.recipes.length && !d.gaps.length) return (
          <Empty icon={<Brain size={26} aria-hidden="true" />} title="Nothing yet" action={<Button size="sm" variant="primary" onClick={() => setAdding(true)}><Plus /> Tell {ai} something</Button>}>
            Say things like “we're out of milk”, “my electricity bill of 1240 is due on the 5th” or “Mom's birthday is 14 March”.
          </Empty>
        );
        return (
          <div className="know-grid">
            {soon.length > 0 && <Group id="k-soon" title="Coming up" icon={<CalendarClock size={18} aria-hidden="true" />}><ul className="know-list">{soon.map(row)}</ul></Group>}
            {items.length > 0 && <Group id="k-items" title="At home" icon={<ShoppingBasket size={18} aria-hidden="true" />}><ul className="know-list">{items.map(row)}</ul></Group>}
            {d.spending.map((s) => (
              <Group key={s.total} id={`k-spend-${s.total}`} title="Spent this month">
                <p className="know-total num">{s.total}</p>
                <p className="caption">{s.change ? `${s.change} than by this day last month (${s.lastMonth})` : 'Nothing saved for last month to compare with.'}</p>
                <dl className="kv">{Object.entries(s.byKind).map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{KIND[k as Known['kind']] ?? k}</dt><dd className="num">{v}</dd></div>)}</dl>
              </Group>
            ))}
            {(Object.keys(KIND) as Array<Known['kind']>).map((kind) => { const list = rest.filter((r) => r.kind === kind); return list.length ? <Group key={kind} id={`k-${kind}`} title={KIND[kind]}><ul className="know-list">{list.map(row)}</ul></Group> : null; })}
            {past.length > 0 && <Group id="k-past" title="Finished"><details className="job-details"><summary>{past.length} {past.length === 1 ? 'thing' : 'things'} paid, arrived or cancelled</summary><ul className="know-list">{past.map(row)}</ul></details></Group>}
            {d.recipes.length > 0 && (
              <Group id="k-recipes" title="What it learned to do">
                <ul className="know-list">{d.recipes.map((r) => (
                  <li key={r.id} className="know-recipe"><details className="job-details"><summary>{r.title}</summary><p className="small">{r.steps}</p></details>
                    <Button icon size="sm" variant="ghost" aria-label={`Forget how to do ${r.title}`} loading={dropRecipe.isPending && dropRecipe.variables?.[0] === r.id} onClick={() => dropRecipe.mutate([r.id])}><Trash2 /></Button></li>
                ))}</ul>
                <p className="caption">Notes on how a job was done well. They never let Agent-O-Phone skip your yes.</p>
              </Group>
            )}
            {d.gaps.length > 0 && <Group id="k-gaps" title="What it couldn't do yet"><ul className="job-notes">{d.gaps.map((g) => <li key={g.missing}>{g.missing}{g.times > 1 ? ` (${g.times} times)` : ''}</li>)}</ul></Group>}
          </div>
        );
      }}</Load>
      {open && <EditDialog key={open.id} k={open} onClose={() => setOpenId(null)} />}
      <Dialog open={adding} onOpenChange={setAdding} title={`Tell ${ai} something`} description="In your own words. It works out the dates and amounts.">
        <Composer autoFocus busy={tell.isPending} onSubmit={async (t: string) => { if (await tell.mutateAsync([t]).then(() => true, () => false)) setAdding(false); }} suggestions={["We're out of milk", "Mom's birthday is 14 March", 'My electricity bill of 1240 is due on the 5th every month']} />
      </Dialog>
    </div>
  );
}
