import { useDeferredValue, useMemo, useState } from 'react';
import { AppLogo, AppTile, Button, Card, Dialog, DialogClose, Empty, IconDot, Input, Menu, Skeleton, Stagger, StaggerItem, Typing, toast } from '@pah/ui';
import { Globe, MessageCircle, MoreHorizontal, Phone, Search, Trash2 } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { Load } from '../components.tsx';
import { data, keys, useAction, useApps, useMe, type AppInfo } from '../data/index.ts';

export default function Apps() {
  const appsQ = useApps();
  const apps = appsQ.data;
  const { data: me } = useMe();
  const [q, setQ] = useState('');
  const dq = useDeferredValue(q.toLowerCase());
  const [connecting, setConnecting] = useState<AppInfo | null>(null);
  const [removing, setRemoving] = useState<AppInfo | null>(null);
  const connect = useAction((slug: string, via: 'browser' | 'sms' | 'whatsapp') => data.connectApp(slug, via), [keys.apps]);
  const disconnect = useAction((slug: string) => data.disconnectApp(slug), [keys.apps], () => 'Disconnected');

  const connected = apps?.filter((a) => a.connected) ?? [];
  const groups = useMemo(() => {
    const rest = (apps ?? []).filter((a) => !a.connected && (!dq || a.name.toLowerCase().includes(dq) || a.group.toLowerCase().includes(dq)));
    return [...new Set(rest.map((a) => a.group))].map((g) => [g, rest.filter((a) => a.group === g)] as const);
  }, [apps, dq]);

  const suggested = apps?.filter((a) => a.why && !a.connected) ?? [];
  // Most people need one or two. The rest is there for those who already use them.
  const [more, setMore] = useState(false);
  const showAll = more || !!dq;

  const start = async (via: 'browser' | 'sms' | 'whatsapp') => {
    if (!connecting) return;
    const app = connecting;
    setConnecting(null);
    const r = await connect.mutateAsync([app.slug, via]).catch(() => null); // the error is already shown
    if (!r) return;
    if (via === 'browser') toast(`Opening ${app.name} sign-in…`, { description: r.url ? 'Finish in the new tab, then come back.' : undefined });
    else toast.success('Link sent to your phone', { description: `Tap it to sign in to ${app.name}. One use, expires in 15 minutes.` });
  };

  const sub = (a: AppInfo) => a.pendingLink
    ? <span className="row" style={{ ['--gap' as string]: '6px' }}><Typing /> Link sent by {a.pendingLink.via === 'sms' ? 'SMS' : 'WhatsApp'}, waiting for sign-in</span>
    : undefined;

  return (
    <div className="page">
      <PageHeader title="Apps" lead="One or two are enough. Lists, notes, reminders and calls need no app. Reading runs on its own; sending, changing or deleting always waits for your yes."
        actions={<div className="input-group" style={{ minWidth: 240 }}><Search size={16} aria-hidden="true" color="var(--ink-3)" /><Input type="search" placeholder="Search apps" aria-label="Search apps" value={q} onChange={(e) => setQ(e.target.value)} /></div>} />

      <Card tone="warm" className="row" style={{ flexWrap: 'nowrap', alignItems: 'flex-start' }}>
        <IconDot><Phone /></IconDot>
        <div className="stack" style={{ ['--gap' as string]: '2px' }}>
          <p className="h4">Tip: connect from a call</p>
          <p className="caption">Say "do this for my Gmail" and I'll text a one-time sign-in link to {me?.phone ?? 'your phone'}. The waiting task carries on once you sign in.</p>
        </div>
      </Card>

      <section aria-labelledby="connected-h" className="stack">
        <h2 className="h4" id="connected-h">Connected{apps ? ` (${connected.length})` : ''}</h2>
        <Load q={appsQ} what="your apps" skeleton={<><Skeleton h={64} /><Skeleton h={64} /></>}>{() => connected.length ? (
          <Stagger className="grid" inView={false}>
            {connected.map((a) => (
              <StaggerItem key={a.slug}>
                <div className="app-tile is-connected">
                  <AppLogo slug={a.slug} name={a.name} />
                  <div style={{ minWidth: 0 }}><div className="name">{a.name}</div><div className="sub">{[a.account, a.usedToday ? `used ${a.usedToday}× today` : ''].filter(Boolean).join(' · ') || 'Connected'}</div></div>
                  <Menu label={`${a.name} options`} trigger={<Button icon size="sm" variant="ghost" aria-label={`${a.name} options`}><MoreHorizontal /></Button>} items={[
                    { label: 'Reconnect', icon: <Globe />, onSelect: () => setConnecting(a) },
                    { separator: true, label: '' },
                    { label: 'Disconnect', icon: <Trash2 />, danger: true, onSelect: () => setRemoving(a) },
                  ]} />
                </div>
              </StaggerItem>
            ))}
          </Stagger>
        ) : <Empty title="No apps connected yet">Agent-O-Phone works without any. When something needs one, it asks you and sends the link.</Empty>}</Load>
      </section>

      {!dq && suggested.length > 0 && (
        <section aria-labelledby="suggested-h" className="stack">
          <h2 className="h4" id="suggested-h">{connected.length ? 'Goes well with it' : suggested.length > 1 ? 'Start with the one you use' : 'Start with this'}</h2>
          <div className="grid">{suggested.map((a) => <AppTile key={a.slug} slug={a.slug} name={a.name} connected={false} sub={sub(a) ?? a.why} busy={!!a.pendingLink} onConnect={() => setConnecting(a)} />)}</div>
        </section>
      )}

      {apps && !dq && <div><Button variant="ghost" aria-expanded={more} aria-controls="more-apps" onClick={() => setMore(!more)}>{more ? 'Hide other apps' : 'I use another app'}</Button></div>}
      <div id="more-apps" className="stack" hidden={!showAll} style={showAll ? { ['--gap' as string]: 'var(--s-6)' } : { display: 'none' }}>
      {groups.map(([g, list]) => (
        <section key={g} aria-labelledby={`g-${g}`} className="stack">
          <h2 className="h4" id={`g-${g}`}>{g}</h2>
          <div className="grid">{list.map((a) => <AppTile key={a.slug} slug={a.slug} name={a.name} connected={false} sub={sub(a)} busy={!!a.pendingLink} onConnect={() => setConnecting(a)} />)}</div>
        </section>
      ))}
      </div>
      {apps && dq && groups.length === 0 && <Empty title="No apps match">Try another name.</Empty>}

      <Dialog open={!!connecting} onOpenChange={(o) => !o && setConnecting(null)} title={connecting ? `Connect ${connecting.name}` : 'Connect'}
        description="Sign in once. Your agents can then read on their own and ask you before they send, change or delete anything.">
        {connecting && (
          <div className="stack" style={{ ['--gap' as string]: '10px' }}>
            <div className="row" style={{ ['--gap' as string]: '12px', marginBottom: 6 }}><AppLogo slug={connecting.slug} name={connecting.name} size={44} /><span className="caption">Sign-in is handled by Composio. We never see your password.</span></div>
            <button className="choice" onClick={() => void start('browser')}><Globe aria-hidden="true" /><span><b>Sign in here</b><span className="caption">Opens the sign-in page in a new tab</span></span></button>
            <button className="choice" onClick={() => void start('whatsapp')} disabled={!me?.phone}><MessageCircle aria-hidden="true" /><span><b>Send me a link on {me?.reachVia === 'sms' ? 'SMS' : 'WhatsApp'}</b><span className="caption">{me?.phone ? `To ${me.phone} · one use · expires in 15 min` : 'Add your phone number in Account first'}</span></span></button>
          </div>
        )}
      </Dialog>

      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title={removing ? `Disconnect ${removing.name}?` : ''}
        description="Agents will no longer use this app. Requests that need it will pause until you reconnect."
        actions={<><DialogClose asChild><Button variant="secondary">Keep connected</Button></DialogClose><Button variant="danger" onClick={() => { if (removing) disconnect.mutate([removing.slug]); setRemoving(null); }}><Trash2 /> Disconnect</Button></>} />
    </div>
  );
}
