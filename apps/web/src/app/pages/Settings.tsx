import { Button, Card, Segmented, Skeleton, Stagger, StaggerItem, Switch, TierBadge } from '@pah/ui';
import { Phone } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { data, keys, useAction, useMe, type Me, type Preset } from '../data/index.ts';

const PRESETS: Record<Preset, { help: string; rules: Array<['low' | 'medium' | 'high', string]> }> = {
  cautious: { help: 'A call for everything except reading. SMS code for any money or deletion.', rules: [['medium', 'Reads that leave your account'], ['medium', 'Every send, booking or change'], ['high', 'Money, deletes, merges, deploys']] },
  balanced: { help: 'Reads run on their own. A call for sends and changes; SMS code for money and irreversible actions.', rules: [['low', 'Reading mail, calendars, issues'], ['medium', 'Sends, bookings, edits'], ['high', 'Money, deletes, merges, deploys']] },
  custom: { help: 'Set limits per agent on the Agents page: allowed apps, amounts and quiet hours.', rules: [['low', 'You choose per agent'], ['medium', 'You choose per agent'], ['high', 'Always: money, deletes, merges, deploys']] },
};

export default function Settings() {
  const { data: me } = useMe();
  const save = useAction((p: Partial<Me>) => data.updateMe(p), [keys.me], () => 'Saved');
  const testCall = useAction(() => data.ringMe('test'), [], () => 'Calling you now. Say approve to pass the test.');
  if (!me) return <div className="page"><Skeleton h={300} /></div>;
  const paused = !!me.pausedUntil && new Date(me.pausedUntil) > new Date();
  const preset = PRESETS[me.preset];
  return (
    <div className="page">
      <PageHeader title="Safety & settings" lead="Decide what needs a call. The server sets each request's risk from the action itself; these settings only make it stricter."
        actions={<Button variant="secondary" loading={testCall.isPending} disabled={!me.phone} onClick={() => testCall.mutate([])}><Phone /> Test call</Button>} />
      <Card className="stack">
        <div className="row-between"><h2 className="h4">Safety preset</h2>
          <Segmented label="Safety preset" value={me.preset} onChange={(v) => save.mutate([{ preset: v }])} options={[{ value: 'cautious', label: 'Cautious' }, { value: 'balanced', label: 'Balanced' }, { value: 'custom', label: 'Custom' }]} /></div>
        <p className="caption" style={{ fontSize: 14 }}>{preset.help}</p>
        <Stagger className="grid" inView={false} key={me.preset}>
          {preset.rules.map(([t, text]) => <StaggerItem key={text} className="panel stack" ><TierBadge tier={t} /><span className="small" style={{ color: 'var(--ink)' }}>{text}</span></StaggerItem>)}
        </Stagger>
      </Card>
      <Card className="stack">
        <h2 className="h4">Calls</h2>
        <Switch label={paused ? `Paused until ${new Date(me.pausedUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Pause calls for 1 hour'} description="Agents keep working; their requests wait." checked={paused}
          onCheckedChange={(on) => save.mutate([{ pausedUntil: on ? new Date(Date.now() + 3600_000).toISOString() : undefined }])} />
        <hr className="divider" />
        <Switch label="SMS only" description="Get approvals as texts with a code instead of calls. High-risk actions still need the code." checked={me.smsOnly} onCheckedChange={(v) => save.mutate([{ smsOnly: v }])} />
      </Card>
      <Card tone="lilac" className="stack">
        <h2 className="h4">Always true, whatever you choose</h2>
        <ul className="square-list">
          <li>Only you can approve: on a call to your verified number, or here with a code from your phone</li>
          <li>High-risk actions always need a call and a code</li>
          <li>The AI on the call never decides for you</li>
          <li>Each yes covers one exact action; any change needs a new yes</li>
          <li>An unanswered request expires and never runs</li>
        </ul>
      </Card>
    </div>
  );
}
