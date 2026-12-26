import { useState } from 'react';
import { AnimatePresence, Button, Card, Composer, Empty, Skeleton, Timeline } from '@pah/ui';
import { ArrowRight, Inbox } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { Link } from '../router.tsx';
import { GetStarted } from '../GetStarted.tsx';
import { ApprovalRow, ApprovalSheet, EVENT_ICON, LiveCall, Load, TaskThread, isOpen } from '../components.tsx';
import { data, keys, useAction, useActivity, useApprovals, useJobs, useMe, useTasks, type Approval } from '../data/index.ts';
import { firstName, greeting, timeAgo } from '../util.ts';

export default function Home() {
  const { data: me } = useMe();
  const approvalsQ = useApprovals({ status: 'waiting' });
  const approvals = approvalsQ.data;
  const tasksQ = useTasks();
  const jobsQ = useJobs();
  const activityQ = useActivity();
  const [open, setOpen] = useState<Approval | null>(null);
  const create = useAction((p: string) => data.createTask(p), [keys.tasks, keys.jobs], () => "Got it. I'll message you if it needs your yes.");
  const ring = useAction(() => data.ringMe('intake'), [], () => 'Calling you now. Pick up and tell me what you need.');
  const calling = approvals?.find((a) => a.status === 'calling');
  const waiting = approvals?.filter(isOpen) ?? [];

  return (
    <div className="page home">
      <PageHeader eyebrow={new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
        title={<>{greeting()}{firstName(me?.name) ? `, ${firstName(me?.name)}` : ''}.</>}
        lead={waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'thing is' : 'things are'} waiting for your yes.` : 'What can I do for you?'} />

      <div className="home-grid">
        <div className="stack" style={{ ['--gap' as string]: '28px' }}>
          <GetStarted />
          <Composer busy={create.isPending} onSubmit={async (t) => { await create.mutateAsync([t]); }} onCallMe={() => ring.mutate([])}
            suggestions={['Remind me to pay rent on the 1st', 'What is on my calendar tomorrow?', 'Find a dentist near me']} />

          <section aria-labelledby="needs-h" className="stack" style={{ ['--gap' as string]: '12px' }}>
            <div className="row-between"><h2 className="h4" id="needs-h">Needs your yes</h2><Link to="/app/approvals" className="link small">All requests <ArrowRight size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /></Link></div>
            <Load q={approvalsQ} what="your requests" skeleton={<Skeleton h={72} />}>{() => waiting.length ? (
              <ul className="ap-list"><AnimatePresence initial={false}>{waiting.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setOpen} />)}</AnimatePresence></ul>
            ) : <Empty icon={<Inbox size={26} aria-hidden="true" />} title="Nothing is waiting">Before I send, book, pay or delete something, I ask you here and by message.</Empty>}</Load>
          </section>

          <section aria-labelledby="tasks-h" className="stack" style={{ ['--gap' as string]: '12px' }}>
            <h2 className="h4" id="tasks-h">What you asked for</h2>
            <Load q={tasksQ} what="your tasks" skeleton={<><Skeleton h={90} /><Skeleton h={90} /></>}>{(tasks) => tasks.length ? (
              <div className="stack" style={{ ['--gap' as string]: '12px' }}><AnimatePresence initial={false}>{tasks.map((t) => <TaskThread key={t.id} t={t} />)}</AnimatePresence></div>
            ) : <Empty title="Nothing yet">Type something above, or send it to your assistant on WhatsApp.</Empty>}</Load>
          </section>
        </div>

        <aside className="rail" aria-label="At a glance">
          <AnimatePresence>{calling && <LiveCall key={calling.id} a={calling} phone={me?.phone} />}</AnimatePresence>
          <Card className="stack" style={{ ['--gap' as string]: '8px' }}>
            <div className="row-between"><h2 className="h4">Coming up</h2><Button size="sm" variant="ghost" asChild><Link to="/app/jobs">See all</Link></Button></div>
            <Load q={jobsQ} what="what is coming up" skeleton={<><Skeleton h={40} /><Skeleton h={40} /></>}>{(jobs) => {
              const next = jobs.filter((j) => j.nextAt).sort((a, b) => a.nextAt!.localeCompare(b.nextAt!)).slice(0, 5);
              return next.length
                ? <ul className="coming-up">{next.map((j) => <li key={j.id}><Link to={`/app/jobs?job=${encodeURIComponent(j.id)}`}><span>{j.title}</span><span className="caption">{j.next}</span></Link></li>)}</ul>
                : <p className="caption">No reminders or plans yet. Try "Remind me to call Mom on Sunday".</p>;
            }}</Load>
          </Card>
          <Card className="stack" style={{ ['--gap' as string]: '4px' }}>
            <div className="row-between"><h2 className="h4">Recent activity</h2><Button size="sm" variant="ghost" asChild><Link to="/app/jobs?view=history">See all</Link></Button></div>
            <Load q={activityQ} what="recent activity" skeleton={<><Skeleton h={40} /><Skeleton h={40} /><Skeleton h={40} /></>}>{(d) => {
              const events = d.pages[0]?.items.slice(0, 6) ?? [];
              return events.length ? <Timeline label="Recent activity" items={events.map((e) => ({ id: e.id, ...EVENT_ICON[e.kind], what: e.title, detail: e.detail, when: timeAgo(e.at) }))} /> : <p className="caption">Nothing yet.</p>;
            }}</Load>
          </Card>
        </aside>
      </div>
      <ApprovalSheet a={open} onClose={() => setOpen(null)} />
    </div>
  );
}
