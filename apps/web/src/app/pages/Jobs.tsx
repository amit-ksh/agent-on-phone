import { useId, useState, type ReactNode } from 'react';
import { AppLogo, Badge, Button, Composer, Dialog, DialogClose, Empty, Field, Segmented, Skeleton, Stagger, StaggerItem, Textarea } from '@pah/ui';
import { Check, CheckCircle2, Circle, CircleAlert, Clock, ListChecks, Loader, Pause, Pencil, Play, Plus, RotateCw, Square } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { useRouter } from '../router.tsx';
import { ApprovalRow, ApprovalSheet, Doing, Load, Steps, WithLinks, isOpen } from '../components.tsx';
import { data, keys, useAction, useJob, useJobs, type Approval, type Job, type JobAction, type TaskStatus } from '../data/index.ts';
import { timeAgo } from '../util.ts';
import { History } from './History.tsx';

const GROUPS: Array<{ id: Job['group']; title: string; icon: ReactNode; tone?: 'ok' | 'warn' | 'info' }> = [
  { id: 'waiting', title: 'Waiting for you', icon: <Circle size={18} />, tone: 'warn' }, { id: 'working', title: 'Working on it', icon: <Loader size={18} />, tone: 'info' },
  { id: 'scheduled', title: 'Scheduled', icon: <Clock size={18} />, tone: 'ok' }, { id: 'done', title: 'Done', icon: <CheckCircle2 size={18} /> },
];
const FAILED = "Didn't work";
const groupOf = (j: Job) => { const g = GROUPS.find((x) => x.id === j.group)!; return j.status === FAILED ? { ...g, icon: <CircleAlert size={18} />, tone: 'danger' as const } : g; };
const EXAMPLES = ["We're out of milk and eggs", 'Remind me to pay rent on the 1st of every month', 'Call Mum every day at 9 and ask how she is', 'Help me get a new job as a backend engineer'];
const DONE_SHOWN = 6;

const urlFor = (search: URLSearchParams, change: Record<string, string | null>) => {
  const p = new URLSearchParams(search);
  for (const [k, v] of Object.entries(change)) { if (v) p.set(k, v); else p.delete(k); }
  return `/app/jobs${p.size ? `?${p}` : ''}`;
};
const line = (j: Job) => [j.when && j.when[0]!.toUpperCase() + j.when.slice(1), j.next && `next ${j.next}`, !j.when && timeAgo(j.at)].filter(Boolean).join(' · ');

function JobCard({ j, onOpen }: { j: Job; onOpen: () => void }) {
  const g = groupOf(j);
  const news = j.waiting ? `${j.waiting} ${j.waiting === 1 ? 'thing needs' : 'things need'} your yes` : j.news;
  return (
    <button type="button" className={`card hover job ${j.group === 'done' ? 'is-done' : ''}`} onClick={onOpen} aria-label={`${j.title}. ${j.status}. ${news ?? ''} Open details`}>
      <span className="job-top">
        <span className="app-mark" aria-hidden="true">{g.icon}</span>
        <span className="job-text"><span className="h4 job-title">{j.title}</span><span className="caption">{line(j)}</span></span>
        <Badge tone={g.tone}>{j.status}</Badge>
      </span>
      {j.group === 'working' && j.doing ? <span className="job-news"><Doing text={j.doing} /></span> : news && <span className={`job-news ${j.waiting ? 'is-waiting' : ''}`}>{news}</span>}
    </button>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return <section className="stack" style={{ ['--gap' as string]: '6px' }} aria-labelledby={id}><h3 className="label" id={id}>{title}</h3>{children}</section>;
}
const RUN_TEXT: Partial<Record<TaskStatus, string>> = { queued: 'Starting…', running: 'Working on it now…', failed: "This run didn't work.", cancelled: 'Cancelled.' };

/** Everything about one job: what it does, what it needs, what it did and what waits for a yes. */
function JobDialog({ j, onClose }: { j: Job; onClose: () => void }) {
  const detail = useJob(j.id);
  const [stopping, setStopping] = useState(false);
  const [changing, setChanging] = useState(false);
  const [text, setText] = useState('');
  const [approval, setApproval] = useState<Approval | null>(null);
  const act = useAction((a: JobAction, t?: string) => data.jobAction(j.id, a, t), [keys.jobs, keys.tasks, ['approvals']], (said) => (said ? `Changed: ${said}` : undefined));
  const busy = (a: JobAction) => act.isPending && act.variables?.[0] === a;
  const can = (a: JobAction) => j.actions.includes(a);
  return (
    <Dialog wide open onOpenChange={(o) => !o && onClose()} title={j.title} description={j.request.trim() !== j.title ? <>“{j.request}”</> : undefined}>
      <div className="row-between">
        <div className="row" style={{ ['--gap' as string]: '10px' }}><Badge tone={groupOf(j).tone}>{j.status}</Badge><span className="caption">{line(j)}{j.repeats && j.runs ? ` · ${j.runs} ${j.runs === 1 ? 'run' : 'runs'}` : ''}</span></div>
        <div className="row" style={{ ['--gap' as string]: '6px' }}>
          {can('run') && <Button size="sm" variant="secondary" loading={busy('run')} onClick={() => act.mutate(['run'])}><RotateCw /> Run now</Button>}
          {can('resume') && <Button size="sm" variant="secondary" loading={busy('resume')} onClick={() => act.mutate(['resume'])}><Play /> Resume</Button>}
          {can('change') && <Button size="sm" variant="ghost" aria-expanded={changing} onClick={() => setChanging(!changing)}><Pencil /> Change</Button>}
          {can('pause') && <Button size="sm" variant="ghost" loading={busy('pause')} onClick={() => act.mutate(['pause'])}><Pause /> Pause</Button>}
          {can('stop') && <Button size="sm" variant="ghost" loading={busy('stop')} onClick={() => setStopping(true)}><Square /> Stop</Button>}
        </div>
      </div>
      {changing && (
        <form className="stack" onSubmit={async (e) => { e.preventDefault(); if (text.trim().length < 3) return; if (await act.mutateAsync(['change', text.trim()]).then(() => true, () => false)) { setChanging(false); setText(''); } }}>
          <Field label="What should change?" hint="Say it in your own words. Nothing that already happened is undone."><Textarea rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder="Move it to 10 at night" autoFocus required /></Field>
          <div className="row"><Button size="sm" variant="primary" type="submit" loading={busy('change')}>{busy('change') ? 'Changing…' : 'Change it'}</Button><Button size="sm" variant="ghost" type="button" onClick={() => setChanging(false)}>Back</Button></div>
        </form>
      )}

      <Load q={detail} what="this job" skeleton={<><Skeleton h={64} /><Skeleton h={64} /><Skeleton h={110} /></>}>{(d) => {
        const waiting = d.approvals.filter(isOpen), decided = d.approvals.filter((a) => !isOpen(a));
        return <>
          {waiting.length > 0 && <Part title={`Waiting for your yes (${waiting.length})`}><ul className="ap-list">{waiting.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setApproval} />)}</ul></Part>}
          {!j.repeats && !j.when && j.news && <Part title="What came of it"><p className="small job-answer-full"><WithLinks text={j.news} /></p>{d.details && d.details !== j.news && <details className="job-details"><summary>Everything it found</summary><p className="small"><WithLinks text={d.details} /></p></details>}</Part>}
          {d.answers.length > 0 && (
            <Part title={d.answers.some((n) => !n.answer) ? 'What it needs from you' : 'What you told it'}>
              <ul className="job-needs">{d.answers.map((n) => (
                <li key={n.question} className={n.answer ? 'done' : ''}>{n.answer ? <Check aria-hidden="true" /> : <Circle aria-hidden="true" />}
                  <span>{n.question}{n.answer ? <span className="job-answer">{n.answer}</span> : <span className="caption"> Reply on WhatsApp.</span>}</span></li>
              ))}</ul>
            </Part>
          )}
          {d.does && <Part title={j.repeats ? 'What it does each time' : 'What it does'}><p className="small">{d.does}</p>{d.stopWhen && <p className="caption">Finished when: {d.stopWhen}</p>}{d.recipe && <p className="caption">Uses the recipe “{d.recipe}”.</p>}</Part>}
          {d.uses.length > 0 && <Part title="Uses"><div className="row" style={{ ['--gap' as string]: '6px' }}>{d.uses.map((a) => <AppLogo key={a} slug={a} name={a} size={26} />)}</div></Part>}
          {d.watching.length > 0 && <Part title="Watching">{d.watching.map((w) => <p key={w} className="small job-watch">{w.replace(/^https?:\/\//, '')}</p>)}</Part>}
          {d.notes.length > 0 && <Part title="Found and done so far"><ul className="job-notes">{d.notes.map((n, i) => <li key={i}>{n}</li>)}</ul></Part>}
          {j.when && <Part title="Runs">{d.runs.length ? (
            <ul className="job-runs">{d.runs.map((r) => <li key={r.id}><time className="caption" dateTime={r.at} title={new Date(r.at).toLocaleString()}>{timeAgo(r.at)}</time><span className="small">{r.result ?? RUN_TEXT[r.status] ?? 'Finished.'}</span></li>)}</ul>
          ) : <p className="caption">{j.group === 'waiting' && !j.runs ? 'It starts once it has what it needs from you.' : 'It has not run yet.'}</p>}</Part>}
          {decided.length > 0 && <Part title="Already decided"><ul className="ap-list">{decided.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setApproval} />)}</ul></Part>}
          {d.steps.length > 0 && <Steps steps={d.steps} working={j.group === 'working'} open={j.group === 'working'} />}
        </>;
      }}</Load>

      <Dialog open={stopping} onOpenChange={setStopping} title={`Stop "${j.title}"?`} description={j.when ? "It stops for good. Requests already waiting stay in Approvals for you to decide, but you won't be asked about them again." : 'It stops now, and anything it was waiting for is cancelled. What is already done stays done.'}
        actions={<><DialogClose asChild><Button variant="secondary">Keep going</Button></DialogClose><Button variant="danger" onClick={() => { act.mutate(['stop']); setStopping(false); }}>Stop job</Button></>} />
      <ApprovalSheet a={approval} onClose={() => setApproval(null)} />
    </Dialog>
  );
}

export default function Jobs() {
  const jobsQ = useJobs();
  const jobs = jobsQ.data ?? [];
  // The open job and the view are in the address, so they can be linked to and Back works.
  const { search, go } = useRouter();
  const view = search.get('view') === 'history' ? 'history' : 'jobs';
  const shown = jobs.find((j) => j.id === search.get('job'));
  const [open, setOpen] = useState(false);
  const [allDone, setAllDone] = useState(false);
  const create = useAction((t: string) => data.createTask(t), [keys.jobs, keys.tasks], () => "Got it. I'll message you if I need anything.");
  return (
    <div className="page">
      <PageHeader title="Jobs" lead="Everything Agent-O-Phone does for you: one-time tasks, reminders, and things it keeps working on. Tell it in your own words, here, on WhatsApp or on a call."
        actions={<Button variant="primary" onClick={() => setOpen(true)}><Plus /> New job</Button>} />
      <div><Segmented label="View" value={view} onChange={(v) => go(urlFor(search, { view: v === 'history' ? v : null, job: null }), { replace: true })} options={[{ value: 'jobs', label: 'Jobs' }, { value: 'history', label: 'History' }]} /></div>
      {view === 'history' ? <History /> : (
        <Load q={jobsQ} what="your jobs" skeleton={<div className="job-list"><Skeleton h={110} /><Skeleton h={110} /><Skeleton h={110} /></div>}>{() => jobs.length ? GROUPS.map((g) => {
          const list = jobs.filter((j) => j.group === g.id);
          if (!list.length) return null;
          const some = g.id === 'done' && !allDone ? list.slice(0, DONE_SHOWN) : list;
          return (
            <section key={g.id} className="stack" aria-labelledby={`jobs-${g.id}`}>
              <h2 className="h4" id={`jobs-${g.id}`}>{g.title} <span className="muted num">{list.length}</span></h2>
              <Stagger className="job-list" inView={false}>{some.map((j) => <StaggerItem key={j.id}><JobCard j={j} onOpen={() => go(urlFor(search, { job: j.id }))} /></StaggerItem>)}</Stagger>
              {some.length < list.length && <div><Button size="sm" variant="ghost" onClick={() => setAllDone(true)}>Show {list.length - some.length} more</Button></div>}
            </section>
          );
        }) : (
          <Empty icon={<ListChecks size={26} aria-hidden="true" />} title="No jobs yet" action={<Button size="sm" variant="primary" onClick={() => setOpen(true)}><Plus /> New job</Button>}>
            Ask for anything: something to do now, a reminder, or something to keep working on.
          </Empty>
        )}</Load>
      )}
      {shown && <JobDialog key={shown.id} j={shown} onClose={() => go(urlFor(search, { job: null }), { replace: true })} />}
      <Dialog open={open} onOpenChange={setOpen} title="New job" description="Something for now, for later, or to keep doing. I'll ask if I need anything.">
        <Composer autoFocus busy={create.isPending} onSubmit={async (t: string) => { if (await create.mutateAsync([t]).then(() => true, () => false)) setOpen(false); }} suggestions={EXAMPLES} />
      </Dialog>
    </div>
  );
}
