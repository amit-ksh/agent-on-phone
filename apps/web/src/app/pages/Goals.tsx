import { useId, useState, type ReactNode } from 'react';
import { AppLogo, Badge, Button, Dialog, DialogClose, Empty, Field, Skeleton, Stagger, StaggerItem, Textarea } from '@pah/ui';
import { Check, Circle, Pause, Play, Plus, RotateCw, Square, Target } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { useRouter } from '../router.tsx';
import { ApprovalRow, ApprovalSheet, Load, isOpen } from '../components.tsx';
import { data, keys, useAction, useGoal, useGoals, type Approval, type Goal, type GoalAction, type TaskStatus } from '../data/index.ts';
import { timeAgo } from '../util.ts';

const STATUS: Record<Goal['status'], { label: string; tone?: 'ok' | 'warn' | 'info' }> = {
  setting_up: { label: 'Setting up', tone: 'warn' }, running: { label: 'Running', tone: 'ok' }, paused: { label: 'Paused', tone: 'info' }, stopped: { label: 'Stopped' },
};
const EVERY: Record<Goal['cadence'], string> = { hourly: 'Every hour', daily: 'Every day', weekly: 'Every week' };
const goalsUrl = (search: URLSearchParams, id?: string) => { const p = new URLSearchParams(search); if (id) p.set('goal', id); else p.delete('goal'); return `/app/goals${p.size ? `?${p}` : ''}`; };
const EXAMPLES = ['Help me get a new backend job. Keep applying until I say stop.', 'Every Monday, chase unpaid invoices older than 30 days.', 'Keep looking for a 2-bedroom flat under $2,500 near downtown.'];

function GoalCard({ g, onOpen }: { g: Goal; onOpen: () => void }) {
  const s = STATUS[g.status];
  const missing = g.needs.filter((n) => !n.answered).length;
  const news = g.waiting > 0 ? `${g.waiting} waiting for your yes`
    : g.status === 'setting_up' && missing ? `Needs ${missing} ${missing === 1 ? 'answer' : 'answers'} from you on WhatsApp`
    : g.notes[0] ?? g.request;
  return (
    <button type="button" className="card hover goal" onClick={onOpen} aria-label={`${g.title}. ${s.label}. ${news}. Open details`}>
      <span className="row-between" style={{ flexWrap: 'nowrap' }}>
        <span className="row" style={{ ['--gap' as string]: '10px', flexWrap: 'nowrap', minWidth: 0 }}>
          <span className="app-mark" aria-hidden="true"><Target size={18} /></span>
          <span style={{ minWidth: 0 }}><span className="h4 goal-title">{g.title}</span><span className="caption">{schedule(g)}</span></span>
        </span>
        <Badge tone={s.tone}>{s.label}</Badge>
      </span>
      <span className={`goal-news ${g.waiting > 0 ? 'is-waiting' : ''}`}>{news}</span>
    </button>
  );
}

const schedule = (g: Goal) => `${EVERY[g.cadence]} · ${g.runs} ${g.runs === 1 ? 'run' : 'runs'}${g.status === 'running' && g.nextRunAt ? ` · next ${timeAgo(g.nextRunAt)}` : ''}`;

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section className="stack" style={{ ['--gap' as string]: '6px' }} aria-labelledby={id}><h3 className="label" id={id}>{title}</h3>{children}</section>;
}

/** Everything about one goal: what it does, what it needs, what it found, and what waits for a yes. */
function GoalDialog({ g, onClose }: { g: Goal; onClose: () => void }) {
  const detail = useGoal(g.id);
  const [stopping, setStopping] = useState(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const act = useAction((a: GoalAction) => data.goalAction(g.id, a), [keys.goals]);
  const s = STATUS[g.status];
  const busy = (a: GoalAction) => act.isPending && act.variables?.[0] === a;
  return (
    <Dialog wide open onOpenChange={(o) => !o && onClose()} title={g.title} description={<>“{g.request}”</>}>
      <div className="row-between">
        <div className="row" style={{ ['--gap' as string]: '10px' }}><Badge tone={s.tone}>{s.label}</Badge><span className="caption">{schedule(g)}</span></div>
        {g.status !== 'stopped' && (
          <div className="row" style={{ ['--gap' as string]: '6px' }}>
            {g.status === 'running' && <Button size="sm" variant="secondary" loading={busy('run')} onClick={() => act.mutate(['run'])}><RotateCw /> Run now</Button>}
            {g.status === 'running' && <Button size="sm" variant="ghost" loading={busy('pause')} onClick={() => act.mutate(['pause'])}><Pause /> Pause</Button>}
            {g.status === 'paused' && <Button size="sm" variant="secondary" loading={busy('resume')} onClick={() => act.mutate(['resume'])}><Play /> Resume</Button>}
            <Button size="sm" variant="ghost" loading={busy('stop')} onClick={() => setStopping(true)}><Square /> Stop</Button>
          </div>
        )}
      </div>

      <Load q={detail} what="this goal" skeleton={<><Skeleton h={64} /><Skeleton h={64} /><Skeleton h={110} /></>}>{(d) => {
        const waiting = d.approvals.filter(isOpen), decided = d.approvals.filter((a) => !isOpen(a));
        return <>
          {waiting.length > 0 && <Part title={`Waiting for your yes (${waiting.length})`}><ul className="ap-list">{waiting.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setApproval} />)}</ul></Part>}
          {d.answers.length > 0 && (
            <Part title={d.answers.some((n) => !n.answer) ? 'What it needs from you' : 'What you told it'}>
              <ul className="goal-needs">{d.answers.map((n) => (
                <li key={n.question} className={n.answer ? 'done' : ''}>{n.answer ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
                  <span>{n.question}{n.answer ? <span className="goal-answer">{n.answer}</span> : <span className="caption"> Reply on WhatsApp.</span>}</span></li>
              ))}</ul>
            </Part>
          )}
          <Part title="What it does each time"><p className="small">{g.eachRun}</p>{d.stopWhen && <p className="caption">Finished when: {d.stopWhen}</p>}</Part>
          {g.apps.length > 0 && <Part title="Uses"><div className="row" style={{ ['--gap' as string]: '6px' }}>{g.apps.map((a) => <AppLogo key={a} slug={a} name={a} size={26} />)}</div></Part>}
          {g.watching.length > 0 && <Part title="Watching">{g.watching.map((w) => <p key={w} className="small goal-watch">{w.replace(/^https?:\/\//, '')}</p>)}</Part>}
          <Part title="Found and done so far">{d.notes.length ? <ul className="goal-notes">{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul> : <p className="caption">Nothing yet.</p>}</Part>
          <Part title="Runs">{d.runs.length ? (
            <ul className="goal-runs">{d.runs.map((r) => <li key={r.id}><time className="caption" dateTime={r.at} title={new Date(r.at).toLocaleString()}>{timeAgo(r.at)}</time><span className="small">{r.result ?? RUN_TEXT[r.status] ?? 'Finished.'}</span></li>)}</ul>
          ) : <p className="caption">{g.status === 'setting_up' ? 'It starts once it has your answers.' : 'It has not run yet.'}</p>}</Part>
          {decided.length > 0 && <Part title="Already decided"><ul className="ap-list">{decided.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setApproval} />)}</ul></Part>}
        </>;
      }}</Load>

      <Dialog open={stopping} onOpenChange={setStopping} title={`Stop "${g.title}"?`} description="It stops for good. Requests already waiting stay here for you to decide, but you won't be asked about them again."
        actions={<><DialogClose asChild><Button variant="secondary">Keep going</Button></DialogClose><Button variant="danger" onClick={() => { act.mutate(['stop']); setStopping(false); }}>Stop goal</Button></>} />
      <ApprovalSheet a={approval} onClose={() => setApproval(null)} />
    </Dialog>
  );
}
const RUN_TEXT: Partial<Record<TaskStatus, string>> = { queued: 'Starting…', running: 'Working on it now…', failed: "This run didn't work.", cancelled: 'Cancelled.' };

export default function Goals() {
  const goalsQ = useGoals();
  const goals = goalsQ.data;
  // The open goal is in the address, so it can be linked to and Back closes it.
  const { search, go } = useRouter();
  const shown = goals?.find((g) => g.id === search.get('goal'));
  const openGoal = (id: string) => go(goalsUrl(search, id));
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const create = useAction((r: string) => data.createGoal(r), [keys.goals], () => "Goal created. I'll message you on WhatsApp for anything I need.");
  const active = goals?.filter((g) => g.status !== 'stopped') ?? [];
  const stopped = goals?.filter((g) => g.status === 'stopped') ?? [];

  return (
    <div className="page">
      <PageHeader title="Goals" lead="Things kerr keeps working on until you say stop. It plans each goal, asks for what it needs, and sends you one message when something needs your yes."
        actions={<Button variant="primary" onClick={() => { setText(''); setOpen(true); }}><Plus /> New goal</Button>} />
      <Load q={goalsQ} what="your goals" skeleton={<div className="goal-list"><Skeleton h={120} /><Skeleton h={120} /></div>}>{() => active.length ? (
        <Stagger className="goal-list" inView={false}>{active.map((g) => <StaggerItem key={g.id}><GoalCard g={g} onOpen={() => openGoal(g.id)} /></StaggerItem>)}</Stagger>
      ) : (
        <Empty icon={<Target size={26} aria-hidden="true" />} title={stopped.length ? 'No active goals' : 'No goals yet'} action={<Button size="sm" variant="primary" onClick={() => setOpen(true)}><Plus /> New goal</Button>}>
          Tell kerr something to keep working on, like finding a new job. You can also just say it on a call or on WhatsApp.
        </Empty>
      )}</Load>
      {stopped.length > 0 && (
        <section className="stack" aria-labelledby="stopped-h"><h2 className="h4" id="stopped-h">Stopped</h2><div className="goal-list">{stopped.map((g) => <GoalCard key={g.id} g={g} onOpen={() => openGoal(g.id)} />)}</div></section>
      )}

      {shown && <GoalDialog key={shown.id} g={shown} onClose={() => go(goalsUrl(search), { replace: true })} />}

      <Dialog open={open} onOpenChange={setOpen} title="New goal" description="Describe what should keep happening. kerr plans the steps, asks you for what it needs on WhatsApp, and connects the apps it needs.">
        <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (text.trim().length < 8) return; if (await create.mutateAsync([text.trim()]).then(() => true, () => false)) setOpen(false); }}>
          <Field label="Your goal"><Textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="Help me get a new job as a backend engineer…" required autoFocus /></Field>
          <div className="row" style={{ ['--gap' as string]: '6px' }}>{EXAMPLES.map((x) => <button key={x} type="button" className="tag" onClick={() => setText(x)}>{x}</button>)}</div>
          <div className="row" style={{ justifyContent: 'flex-end' }}><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose><Button variant="primary" type="submit" loading={create.isPending}>{create.isPending ? 'Planning…' : 'Create goal'}</Button></div>
        </form>
      </Dialog>
    </div>
  );
}
