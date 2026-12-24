import { useState } from 'react';
import { AnimatePresence, BarsChart, Button, Card, Composer, CountUp, Empty, Skeleton, Stagger, StaggerItem, Timeline } from '@pah/ui';
import { ArrowRight, Inbox } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { Link, useRouter } from '../router.tsx';
import { ApprovalRow, ApprovalSheet, EVENT_ICON, LiveCall, Load, TaskThread, isOpen } from '../components.tsx';
import { data, keys, useAction, useActivity, useApprovals, useMe, useStats, useTasks, type Approval } from '../data/index.ts';
import { firstName, greeting, timeAgo } from '../util.ts';

export default function Home() {
  const { data: me } = useMe();
  const approvalsQ = useApprovals({ status: 'waiting' });
  const approvals = approvalsQ.data;
  const tasksQ = useTasks();
  const statsQ = useStats();
  const stats = statsQ.data;
  const activityQ = useActivity();
  const { go } = useRouter();
  const [open, setOpen] = useState<Approval | null>(null);
  const create = useAction((p: string) => data.createTask(p), [keys.tasks], () => "Got it. I'll message you if it needs your yes.");
  const calling = approvals?.find((a) => a.status === 'calling');
  const waiting = approvals?.filter(isOpen) ?? [];

  return (
    <div className="page home">
      <PageHeader eyebrow={new Date().toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })}
        title={<>{greeting()}{firstName(me?.name) ? `, ${firstName(me?.name)}` : ''}.</>}
        lead={!approvals ? 'Give me a task, or let your agents work.' : waiting.length ? `${waiting.length} ${waiting.length === 1 ? 'request is' : 'requests are'} waiting for your yes. Everything else is handled.` : 'Nothing is waiting for you. Give me a task, or let your agents work.'} />

      <div className="home-grid">
        <div className="stack" style={{ ['--gap' as string]: '28px' }}>
          <Composer busy={create.isPending} onSubmit={async (t) => { await create.mutateAsync([t]); }} onCallMe={() => go('/app/settings')}
            suggestions={['Reply to Priya about Q3', 'Move my 3pm to Friday', 'Summarise unread email']} />

          <section aria-labelledby="needs-h" className="stack" style={{ ['--gap' as string]: '12px' }}>
            <div className="row-between"><h2 className="h4" id="needs-h">Needs you</h2><Link to="/app/approvals" className="link small">All approvals <ArrowRight size={14} style={{ display: 'inline', verticalAlign: '-2px' }} /></Link></div>
            <Load q={approvalsQ} what="your requests" skeleton={<Skeleton h={72} />}>{() => waiting.length ? (
              <ul className="ap-list"><AnimatePresence initial={false}>{waiting.map((a) => <ApprovalRow key={a.id} a={a} onOpen={setOpen} />)}</AnimatePresence></ul>
            ) : <Empty icon={<Inbox size={26} aria-hidden="true" />} title="All clear">When an agent wants to send, book, pay or delete something, it shows up here and you get a message.</Empty>}</Load>
          </section>

          <section aria-labelledby="tasks-h" className="stack" style={{ ['--gap' as string]: '12px' }}>
            <h2 className="h4" id="tasks-h">Your tasks</h2>
            <Load q={tasksQ} what="your tasks" skeleton={<><Skeleton h={90} /><Skeleton h={90} /></>}>{(tasks) => tasks.length ? (
              <div className="stack" style={{ ['--gap' as string]: '12px' }}><AnimatePresence initial={false}>{tasks.map((t) => <TaskThread key={t.id} t={t} />)}</AnimatePresence></div>
            ) : <Empty title="No tasks yet">Type one above, or send it to your assistant on WhatsApp.</Empty>}</Load>
          </section>
        </div>

        <aside className="rail" aria-label="Live">
          <AnimatePresence>{calling && <LiveCall key={calling.id} a={calling} phone={me?.phone} />}</AnimatePresence>
          <Stagger className="mini-stats" inView={false}>
            <StaggerItem className="card tight stat left"><span className="value num">{stats ? <CountUp to={stats.approvedToday} /> : '–'}</span><span className="label">approved today</span></StaggerItem>
            <StaggerItem className="card tight stat left"><span className="value num">{stats ? <CountUp to={stats.callsToday} /> : '–'}</span><span className="label">calls today</span></StaggerItem>
            <StaggerItem className="card tight stat left"><span className="value num">{stats ? <CountUp to={stats.avgDecisionSecs} suffix="s" /> : '–'}</span><span className="label">avg. to decide</span></StaggerItem>
          </Stagger>
          <Card className="stack" style={{ ['--gap' as string]: '8px' }}>
            <div className="row-between"><h2 className="h4">This week</h2><span className="caption">approvals</span></div>
            <Load q={statsQ} what="this week" skeleton={<Skeleton h={160} />}>{(s) => <BarsChart label="Approvals per day this week" data={s.byDay.map((d, i) => ({ ...d, hot: i === s.byDay.length - 1 }))} />}</Load>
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
