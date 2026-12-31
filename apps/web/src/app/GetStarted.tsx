import { useEffect, useState } from 'react';
import { Button, Card } from '@pah/ui';
import { ArrowRight, Check, X } from 'lucide-react';
import { Link } from './router.tsx';
import { data, keys, useAction, useApps, useJobs, useMe, usePush, useTasks } from './data/index.ts';

const HIDDEN = 'agent-o-phone:start-hidden';
const FIRST = 'Remind me to stretch in 10 minutes';

/** First steps for someone new, ticked off from what they have really done. Gone once all are done, or when closed. */
export function GetStarted() {
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN) === '1');
  return hidden ? null : <Steps onHide={() => { localStorage.setItem(HIDDEN, '1'); setHidden(true); }} />;
}

function Steps({ onHide }: { onHide: () => void }) {
  const { data: me } = useMe(), { data: tasks } = useTasks(), { data: jobs } = useJobs(), { data: apps } = useApps();
  const first = useAction(() => data.createTask(FIRST), [keys.tasks, keys.jobs], () => "Got it. I'll remind you in 10 minutes.");
  const { data: push } = usePush();
  const notify = useAction(() => data.setPush(true), [keys.push], (s) => (s === 'on' ? 'Notifications are on' : undefined));
  const ready = !!(me && tasks && jobs && apps);
  const did = { asked: !!tasks?.length || !!jobs?.length, app: !!apps?.some((a) => a.connected), email: !!(me?.email || me?.pendingEmail) };
  const all = ready && did.asked && did.app && did.email;
  useEffect(() => { if (all) localStorage.setItem(HIDDEN, '1'); }, [all]);
  if (!ready || all) return null;
  const steps = [
    { done: did.asked, title: 'Ask for something small', text: `Type anything below, or try "${FIRST}".`, action: <Button size="sm" variant="secondary" loading={first.isPending} onClick={() => first.mutate([])}>Try it</Button> },
    { done: did.app, title: 'Connect your email or calendar', text: 'One free account you already have is enough. Agent-O-Phone still asks before sending anything.', action: <Button size="sm" variant="secondary" asChild><Link to="/app/apps">Connect <ArrowRight aria-hidden="true" /></Link></Button> },
    { done: did.email, title: 'Add your email address', text: 'Long answers and reports go there.', action: <Button size="sm" variant="secondary" asChild><Link to="/app/account">Add <ArrowRight aria-hidden="true" /></Link></Button> },
    // Only where it can be done with one tap.
    ...(push === 'on' || push === 'off' ? [{ done: push === 'on', title: 'Get told when something needs you', text: 'A notification on this device, even when Agent-O-Phone is closed.', action: <Button size="sm" variant="secondary" loading={notify.isPending} onClick={() => notify.mutate([])}>Turn on</Button> }] : []),
  ];
  return (
    <Card as="section" className="stack get-started" aria-labelledby="gs-h">
      <div className="row-between"><h2 className="h4" id="gs-h">Get started</h2><Button icon size="sm" variant="ghost" aria-label="Hide these steps" onClick={onHide}><X /></Button></div>
      <ol>{steps.map((s, i) => (
        <li key={s.title} className={s.done ? 'is-done' : undefined}>
          <span className="gs-mark" aria-hidden="true">{s.done ? <Check size={15} /> : i + 1}</span>
          <div className="gs-text"><p>{s.title}{s.done && <span className="sr-only"> (done)</span>}</p>{!s.done && <p className="caption">{s.text}</p>}</div>
          {!s.done && s.action}
        </li>
      ))}</ol>
    </Card>
  );
}
