import { Button, Card, Field, Input, Segmented, Select, Skeleton, Stagger, StaggerItem, Switch, TierBadge } from '@pah/ui';
import { Phone } from 'lucide-react';
import { useState } from 'react';
import { PageHeader } from '../Shell.tsx';
import { Load } from '../components.tsx';
import { RulesCard } from './Rules.tsx';
import { data, keys, useAction, useMe, type Me } from '../data/index.ts';

const PRESETS: Record<'cautious' | 'balanced', { help: string; rules: Array<['low' | 'medium' | 'high', string]> }> = {
  cautious: { help: "Your yes for almost everything. A call and a code for bookings, money and anything that can't be undone.", rules: [['medium', 'Every email, message or change'], ['high', 'Bookings, website forms and calls to a business'], ['high', 'Money, and anything that deletes']] },
  balanced: { help: "Looking things up needs nothing from you. Your yes for anything that is sent or changed. A call and a code for money and anything that can't be undone.", rules: [['low', 'Reading your mail and calendar, searching'], ['medium', 'Emails, messages, bookings, changes'], ['high', 'Money, and anything that deletes']] },
};

const CALLS: Record<Me['calls'], string> = {
  smart: 'Your assistant sends one WhatsApp message for everything that needs your yes. It only calls if something is urgent, high risk, or you asked for a call.',
  always: 'Every request for your yes is a phone call. Several at once share one call.',
  never: 'Only messages. High-risk actions wait until you reply CALL ME.',
};

function languageHint(me: Me) {
  const now = me.languages.find((l) => l.code === me.languageNow.split('-')[0] || l.code === me.languageNow);
  return `${me.language === 'auto' && now ? `Now ${now.name}. ` : ''}${now && !now.calls ? `Calls are in English: ${now.name} isn't available on calls yet.` : ''}`;
}

/** Saves when a time field is left, not on every key. */
function QuietTimes({ value, onSave }: { value: NonNullable<Me['quietHours']>; onSave: (v: NonNullable<Me['quietHours']>) => void }) {
  const [t, setT] = useState(value);
  const same = t.from === t.to;
  const commit = () => { if (t.from && t.to && !same && (t.from !== value.from || t.to !== value.to)) onSave(t); };
  return (
    <div className="quiet-times">
      <Field label="From"><Input type="time" value={t.from} onChange={(e) => setT({ ...t, from: e.target.value })} onBlur={commit} /></Field>
      <Field label="Until" error={same ? 'Pick a different time.' : undefined}><Input type="time" value={t.to} onChange={(e) => setT({ ...t, to: e.target.value })} onBlur={commit} /></Field>
    </div>
  );
}

export default function Settings() {
  const meQ = useMe();
  const me = meQ.data;
  const save = useAction((p: Partial<Me>) => data.updateMe(p), [keys.me], () => 'Saved');
  const testCall = useAction(() => data.ringMe('test'), [], () => 'Calling you now. Say approve to pass the test.');
  if (!me) return <div className="page"><PageHeader title="Safety & settings" /><Load q={meQ} what="your settings" skeleton={<><Skeleton h={220} /><Skeleton h={160} /></>}>{() => null}</Load></div>;
  const paused = !!me.pausedUntil && new Date(me.pausedUntil) > new Date();
  const safety = me.preset === 'cautious' ? 'cautious' : 'balanced', preset = PRESETS[safety];
  return (
    <div className="page">
      <PageHeader title="Safety & settings" lead="Decide what needs your yes, and when Agent-O-Phone may call you."
        actions={<Button variant="secondary" loading={testCall.isPending} disabled={!me.phone} onClick={() => testCall.mutate([])}><Phone /> Test call</Button>} />
      <Card className="stack">
        <div className="row-between"><h2 className="h4">How careful to be</h2>
          <Segmented label="How careful to be" value={safety} onChange={(v) => save.mutate([{ preset: v }])} options={[{ value: 'cautious', label: 'Cautious' }, { value: 'balanced', label: 'Balanced' }]} /></div>
        <p className="caption" style={{ fontSize: 14 }}>{preset.help}</p>
        <Stagger className="grid" inView={false} key={safety}>
          {preset.rules.map(([t, text]) => <StaggerItem key={text} className="panel stack" ><TierBadge tier={t} /><span className="small" style={{ color: 'var(--ink)' }}>{text}</span></StaggerItem>)}
        </Stagger>
      </Card>
      <Card className="stack">
        <div className="row-between"><h2 className="h4">When to call you</h2>
          <Segmented label="When to call you" value={me.calls} onChange={(v) => save.mutate([{ calls: v }])} options={[{ value: 'smart', label: 'When it matters' }, { value: 'always', label: 'Always' }, { value: 'never', label: 'Never' }]} /></div>
        <p className="caption" style={{ fontSize: 14 }}>{CALLS[me.calls]}</p>
        <hr className="divider" />
        <Switch label={paused ? `Paused until ${new Date(me.pausedUntil!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Pause calls for 1 hour'} description="Work goes on; anything that needs you comes as a message." checked={paused}
          onCheckedChange={(on) => save.mutate([{ pausedUntil: on ? new Date(Date.now() + 3600_000).toISOString() : undefined }])} />
        <hr className="divider" />
        <Switch label="Quiet hours" description="Nothing that can wait buzzes your phone. Only something you called urgent can still ring." checked={!!me.quietHours}
          onCheckedChange={(on) => save.mutate([{ quietHours: on ? { from: '22:00', to: '08:00' } : undefined }])} />
        {me.quietHours && <QuietTimes key={`${me.quietHours.from}${me.quietHours.to}`} value={me.quietHours} onSave={(quietHours) => save.mutate([{ quietHours }])} />}
      </Card>
      <RulesCard />
      <Card className="stack">
        <h2 className="h4">Your language</h2>
        <Field label="Language for messages and calls" hint={languageHint(me)}>
          <Select value={me.language} onChange={(e) => save.mutate([{ language: e.target.value }])}>
            <option value="auto">Automatic: the language I write in</option>
            {me.languages.map((l) => <option key={l.code} value={l.code}>{l.name}{l.calls ? '' : ' (messages only)'}</option>)}
          </Select>
        </Field>
        <p className="caption" style={{ fontSize: 14 }}>Write, or send a voice message on WhatsApp, in your own language. To approve something, type YES: a voice message can't approve, in case it was misheard.</p>
      </Card>
      <Card tone="lilac" className="stack">
        <h2 className="h4">Always true, whatever you choose</h2>
        <ul className="square-list">
          <li>Only you can approve: on a call, by answering Agent-O-Phone on WhatsApp, or here with a code from your phone</li>
          <li>High-risk actions always need a call and a code</li>
          <li>The AI on the call never decides for you</li>
          <li>Each yes covers one exact action; any change needs a new yes</li>
          <li>An unanswered request expires and never runs</li>
        </ul>
      </Card>
    </div>
  );
}
