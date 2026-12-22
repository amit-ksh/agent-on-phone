import { useState } from 'react';
import { AppLogo, Badge, Button, Card, Dialog, DialogClose, Empty, Field, Skeleton, Stagger, StaggerItem, Textarea } from '@pah/ui';
import { Check, Circle, Pause, Play, Plus, RotateCw, Square, Target } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { Link } from '../router.tsx';
import { data, keys, useAction, useGoals, type Goal, type GoalAction } from '../data/index.ts';
import { timeAgo } from '../util.ts';

const STATUS: Record<Goal['status'], { label: string; tone?: 'ok' | 'warn' | 'info' }> = {
  setting_up: { label: 'Setting up', tone: 'warn' }, running: { label: 'Running', tone: 'ok' }, paused: { label: 'Paused', tone: 'info' }, stopped: { label: 'Stopped' },
};
const EVERY: Record<Goal['cadence'], string> = { hourly: 'Every hour', daily: 'Every day', weekly: 'Every week' };
const EXAMPLES = ['Help me get a new backend job. Keep applying until I say stop.', 'Every Monday, chase unpaid invoices older than 30 days.', 'Keep looking for a 2-bedroom flat under $2,500 near downtown.'];

function GoalCard({ g }: { g: Goal }) {
  const [stopping, setStopping] = useState(false);
  const act = useAction((a: GoalAction) => data.goalAction(g.id, a), [keys.goals]);
  const s = STATUS[g.status];
  const missing = g.needs.filter((n) => !n.answered);
  return (
    <Card as="article" className="goal" aria-labelledby={`goal-${g.id}`}>
      <div className="row-between">
        <div className="row" style={{ ['--gap' as string]: '10px', flexWrap: 'nowrap' }}>
          <span className="app-mark" aria-hidden="true"><Target size={18} /></span>
          <div style={{ minWidth: 0 }}><h2 className="h4" id={`goal-${g.id}`}>{g.title}</h2><p className="caption">{EVERY[g.cadence]} · {g.runs} {g.runs === 1 ? 'run' : 'runs'}{g.status === 'running' && g.nextRunAt ? ` · next ${timeAgo(g.nextRunAt)}` : ''}</p></div>
        </div>
        <Badge tone={s.tone}>{s.label}</Badge>
      </div>
      <p className="caption goal-request">“{g.request}”</p>

      {g.status === 'setting_up' && missing.length > 0 && (
        <div className="stack" style={{ ['--gap' as string]: '6px' }}>
          <span className="label">Waiting for your answers on WhatsApp</span>
          <ul className="goal-needs">{g.needs.map((n) => <li key={n.question} className={n.answered ? 'done' : ''}>{n.answered ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}<span>{n.question}<span className="sr-only">{n.answered ? ' (answered)' : ' (waiting)'}</span></span></li>)}</ul>
        </div>
      )}

      <div className="goal-meta">
        <div><span className="label">Each run</span><p className="small">{g.eachRun}</p></div>
        {g.apps.length > 0 && <div><span className="label">Uses</span><div className="row" style={{ ['--gap' as string]: '6px', marginTop: 4 }}>{g.apps.map((a) => <AppLogo key={a} slug={a} name={a} size={26} />)}</div></div>}
        {g.watching.length > 0 && <div><span className="label">Watching</span>{g.watching.map((w) => <p key={w} className="small goal-watch">{w.replace(/^https?:\/\//, '')}</p>)}</div>}
      </div>

      {g.waiting > 0 && (
        <div className="goal-waiting row-between">
          <span className="small"><b>{g.waiting}</b> {g.waiting === 1 ? 'item is' : 'items are'} waiting for your yes. kerr will call you to go through them.</span>
          <Button size="sm" variant="secondary" asChild><Link to="/app/approvals">Review</Link></Button>
        </div>
      )}

      {g.notes.length > 0 && (
        <div className="stack" style={{ ['--gap' as string]: '6px' }}>
          <span className="label">Recent progress</span>
          <ul className="goal-notes">{g.notes.slice(0, 5).map((n, i) => <li key={i}>{n}</li>)}</ul>
        </div>
      )}

      {g.status !== 'stopped' && (
        <div className="row">
          {g.status === 'running' && <Button size="sm" variant="secondary" loading={act.isPending && act.variables?.[0] === 'run'} onClick={() => act.mutate(['run'])}><RotateCw /> Run now</Button>}
          {g.status === 'running' && <Button size="sm" variant="ghost" onClick={() => act.mutate(['pause'])}><Pause /> Pause</Button>}
          {g.status === 'paused' && <Button size="sm" variant="secondary" onClick={() => act.mutate(['resume'])}><Play /> Resume</Button>}
          <Button size="sm" variant="ghost" onClick={() => setStopping(true)}><Square /> Stop</Button>
        </div>
      )}
      <Dialog open={stopping} onOpenChange={setStopping} title={`Stop "${g.title}"?`} description="kerr stops working on it for good. Items already waiting for your yes are kept; nothing new is prepared."
        actions={<><DialogClose asChild><Button variant="secondary">Keep going</Button></DialogClose><Button variant="danger" onClick={() => { act.mutate(['stop']); setStopping(false); }}>Stop goal</Button></>} />
    </Card>
  );
}

export default function Goals() {
  const { data: goals, isLoading } = useGoals();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const create = useAction((r: string) => data.createGoal(r), [keys.goals], () => "Goal created. I'll message you on WhatsApp for anything I need.");
  const active = goals?.filter((g) => g.status !== 'stopped') ?? [];
  const stopped = goals?.filter((g) => g.status === 'stopped') ?? [];

  return (
    <div className="page">
      <PageHeader title="Goals" lead="Things kerr keeps working on until you say stop. It plans each goal, asks for what it needs, and calls you once to approve everything it prepares."
        actions={<Button variant="primary" onClick={() => { setText(''); setOpen(true); }}><Plus /> New goal</Button>} />
      {isLoading ? <Skeleton h={220} /> : active.length ? (
        <Stagger className="goal-list" inView={false}>{active.map((g) => <StaggerItem key={g.id}><GoalCard g={g} /></StaggerItem>)}</Stagger>
      ) : (
        <Empty icon={<Target size={26} aria-hidden="true" />} title="No goals yet" action={<Button size="sm" variant="primary" onClick={() => setOpen(true)}><Plus /> New goal</Button>}>
          Tell kerr something to keep working on, like finding a new job. You can also just say it on a call or on WhatsApp.
        </Empty>
      )}
      {stopped.length > 0 && (
        <section className="stack" aria-labelledby="stopped-h"><h2 className="h4" id="stopped-h">Stopped</h2><div className="goal-list">{stopped.map((g) => <GoalCard key={g.id} g={g} />)}</div></section>
      )}

      <Dialog open={open} onOpenChange={setOpen} title="New goal" description="Describe what should keep happening. kerr plans the steps, asks you for what it needs on WhatsApp, and connects the apps it needs.">
        <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (text.trim().length < 8) return; await create.mutateAsync([text.trim()]); setOpen(false); }}>
          <Field label="Your goal"><Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Help me get a new job as a backend engineer…" required autoFocus /></Field>
          <div className="row" style={{ ['--gap' as string]: '6px' }}>{EXAMPLES.map((x) => <button key={x} type="button" className="tag" onClick={() => setText(x)}>{x}</button>)}</div>
          <div className="row" style={{ justifyContent: 'flex-end' }}><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose><Button variant="primary" type="submit" loading={create.isPending}>{create.isPending ? 'Planning…' : 'Create goal'}</Button></div>
        </form>
      </Dialog>
    </div>
  );
}
