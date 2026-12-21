import { useState } from 'react';
import { Badge, Button, Card, Dialog, DialogClose, Field, Input, Meter, Segmented, Skeleton, Stagger, StaggerItem, Switch, TabPanel, Tabs, toast } from '@pah/ui';
import { CreditCard, Download, ExternalLink, ShieldCheck, Trash2 } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { useRouter } from '../router.tsx';
import { PLANS, data, keys, useAction, useBilling, useMe, type Plan } from '../data/index.ts';
import { fmtDate } from '../util.ts';

export default function Account() {
  const { search, go } = useRouter();
  const tab = search.get('tab') ?? 'profile';
  return (
    <div className="page">
      <PageHeader title="Account & billing" lead="Your details, plan, usage and how we reach you." />
      <Tabs label="Account sections" value={tab} onChange={(v) => go(`/app/account?tab=${v}`, { replace: true })}
        items={[{ value: 'profile', label: 'Profile' }, { value: 'billing', label: 'Plan & billing' }, { value: 'reach', label: 'How we reach you' }, { value: 'data', label: 'Your data' }]}>
        <div style={{ paddingTop: 24 }}>
          <TabPanel value="profile"><Profile /></TabPanel>
          <TabPanel value="billing"><BillingTab /></TabPanel>
          <TabPanel value="reach"><Reach /></TabPanel>
          <TabPanel value="data"><DataTab /></TabPanel>
        </div>
      </Tabs>
    </div>
  );
}

function Profile() {
  const { data: me } = useMe();
  const save = useAction((p: { name: string; email: string }) => data.updateMe(p), [keys.me], () => 'Saved');
  const [verify, setVerify] = useState(false);
  if (!me) return <Skeleton h={240} />;
  return (
    <div className="two-col">
      <Card as="section" className="stack" aria-labelledby="pf-h">
        <h2 className="h4" id="pf-h">Profile</h2>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); save.mutate([{ name: String(f.get('name')), email: String(f.get('email')) }]); }}>
          <Field label="Name" hint="Used when the assistant greets you on calls."><Input name="name" defaultValue={me.name} autoComplete="name" /></Field>
          <Field label="Email"><Input name="email" type="email" defaultValue={me.email} autoComplete="email" /></Field>
          <Button variant="primary" type="submit" loading={save.isPending} style={{ justifySelf: 'start' }}>Save changes</Button>
        </form>
      </Card>
      <Card as="section" className="stack" aria-labelledby="ph-h">
        <h2 className="h4" id="ph-h">Verified phone</h2>
        <div className="row-between"><span className="mono" style={{ color: 'var(--ink)', fontSize: 16 }}>{me.phone}</span>{me.phoneVerified && <Badge tone="ok"><ShieldCheck /> Verified</Badge>}</div>
        <p className="caption">Approvals are only ever placed as calls to this number. Save {me.assistantNumber} in your contacts so callbacks aren't marked as spam.</p>
        <Button variant="secondary" style={{ justifySelf: 'start' }} onClick={() => setVerify(true)}>Change number</Button>
      </Card>
      <Dialog open={verify} onOpenChange={setVerify} title="Change your verified number" description="We'll text a 6-digit code to the new number. Until you enter it, approvals keep going to the old one.">
        <form className="stack" onSubmit={(e) => { e.preventDefault(); setVerify(false); toast.success('Code sent', { description: 'Enter it from the text message to finish.' }); }}>
          <Field label="New phone number" hint="Include the country code, e.g. +1 415 555 0134"><Input type="tel" autoComplete="tel" required autoFocus /></Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose><Button variant="primary" type="submit">Send code</Button></div>
        </form>
      </Dialog>
    </div>
  );
}

function BillingTab() {
  const { data: b } = useBilling();
  const [choose, setChoose] = useState(false);
  const change = useAction((p: Plan['id']) => data.changePlan(p), [keys.billing], (r) => `You're on ${r.plan.name}`);
  if (!b) return <Skeleton h={300} />;
  const u = b.usage;
  const meters: Array<[string, number, number, string]> = [['Approval calls', u.calls, b.plan.calls, 'calls'], ['Call minutes', u.minutes, b.plan.calls / 2, 'min'], ['Tasks', u.tasks, 2000, 'tasks'], ['Texts (receipts, links)', u.sms, 1000, 'SMS']];
  return (
    <div className="stack" style={{ ['--gap' as string]: '16px' }}>
      <div className="two-col">
        <Card tone="night" className="stack plan-card">
          <div className="row-between"><span className="caption" style={{ color: 'var(--on-night-2)' }}>Current plan</span><Badge tone="night">Renews {fmtDate(b.renewsAt)}</Badge></div>
          <p className="mega grad-text">{b.plan.name}</p>
          <p className="small" style={{ color: 'var(--on-night-2)' }}>{b.plan.price}{b.plan.price.startsWith('$') ? ' / month' : ''} · {b.plan.calls} approval calls · {b.plan.apps === 'all' ? 'all apps' : `${b.plan.apps} apps`}</p>
          <div className="row"><Button variant="primary" arrow onClick={() => setChoose(true)}>Change plan</Button><Button variant="glass" onClick={() => toast('Opening Stripe customer portal…', { description: 'Test mode: no real charges.' })}><ExternalLink /> Manage billing</Button></div>
        </Card>
        <Card className="stack">
          <div className="row-between"><h2 className="h4">Usage this period</h2><span className="caption">{fmtDate(u.periodStart)} – {fmtDate(u.periodEnd)}</span></div>
          <Stagger className="stack" inView={false}>
            {meters.map(([label, used, cap, unit]) => (
              <StaggerItem key={label} className="stack" >
                <div className="row-between small"><span style={{ color: 'var(--ink)' }}>{label}</span><span className="num muted">{used} / {cap} {unit}</span></div>
                <Meter value={(used / cap) * 100} label={`${label}: ${used} of ${cap}`} />
              </StaggerItem>
            ))}
          </Stagger>
        </Card>
      </div>
      <div className="two-col">
        <Card className="stack">
          <h2 className="h4">Payment method</h2>
          {b.card ? <div className="row"><CreditCard aria-hidden="true" /><span>{b.card.brand} ending {b.card.last4}</span></div> : <p className="caption">No card on file.</p>}
          <p className="caption">Cards are handled by Stripe. We never see or store the number.</p>
        </Card>
        <Card flush>
          <table className="table">
            <caption className="sr-only">Invoices</caption>
            <thead><tr><th>Date</th><th>Amount</th><th>Status</th><th><span className="sr-only">Download</span></th></tr></thead>
            <tbody>{b.invoices.map((i) => <tr key={i.id}><td>{fmtDate(i.date)}</td><td className="num">{i.amount}</td><td><Badge tone={i.status === 'paid' ? 'ok' : 'warn'}>{i.status === 'paid' ? 'Paid' : 'Open'}</Badge></td><td><Button size="sm" variant="ghost" aria-label={`Download invoice from ${fmtDate(i.date)}`}><Download /></Button></td></tr>)}</tbody>
          </table>
        </Card>
      </div>
      <Dialog open={choose} onOpenChange={setChoose} title="Choose a plan" description="Changes apply now; we prorate the difference. Test mode: no real charges.">
        <div className="stack" style={{ ['--gap' as string]: '10px' }}>
          {PLANS.map((p) => (
            <button key={p.id} className="choice" aria-pressed={b.plan.id === p.id} onClick={() => { if (p.id !== b.plan.id) change.mutate([p.id]); setChoose(false); }}>
              <span className="choice-price">{p.price}</span>
              <span><b>{p.name}{b.plan.id === p.id ? ' (current)' : ''}</b><span className="caption">{p.calls} approval calls · {p.apps === 'all' ? 'all apps' : `${p.apps} apps`}</span></span>
            </button>
          ))}
        </div>
      </Dialog>
    </div>
  );
}

function Reach() {
  const { data: me } = useMe();
  const save = useAction((p: Parameters<typeof data.updateMe>[0]) => data.updateMe(p), [keys.me], () => 'Saved');
  if (!me) return <Skeleton h={240} />;
  return (
    <div className="two-col">
      <Card className="stack">
        <h2 className="h4">Links and receipts</h2>
        <div className="stack" style={{ ['--gap' as string]: '6px' }}>
          <span className="label">Send texts by</span>
          <Segmented label="Send texts by" value={me.reachVia} onChange={(v) => save.mutate([{ reachVia: v }])} options={[{ value: 'sms', label: 'SMS' }, { value: 'whatsapp', label: 'WhatsApp' }]} />
          <span className="caption">Used for sign-in links, SMS codes for high-risk actions, and receipts.</span>
        </div>
        <Switch label="Text me a receipt after each action" checked={me.receipts} onCheckedChange={(v) => save.mutate([{ receipts: v }])} />
      </Card>
      <Card className="stack">
        <h2 className="h4">Quiet hours</h2>
        <p className="caption">During quiet hours, medium-risk requests wait until morning. High-risk ones still call, so nothing urgent is missed.</p>
        <form className="row" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); save.mutate([{ quietHours: { from: String(f.get('from')), to: String(f.get('to')) } }]); }}>
          <Field label="From"><Input type="time" name="from" defaultValue={me.quietHours?.from} /></Field>
          <Field label="To"><Input type="time" name="to" defaultValue={me.quietHours?.to} /></Field>
          <Button type="submit" variant="secondary" style={{ alignSelf: 'flex-end' }}>Save</Button>
        </form>
      </Card>
    </div>
  );
}

function DataTab() {
  const [del, setDel] = useState(false);
  const [confirm, setConfirm] = useState('');
  return (
    <div className="two-col">
      <Card className="stack">
        <h2 className="h4">Export</h2>
        <p className="caption">Download every approval, call record and receipt as JSON.</p>
        <Button variant="secondary" style={{ justifySelf: 'start' }} onClick={() => toast('Export started', { description: "We'll email you a link when it's ready." })}><Download /> Export my data</Button>
      </Card>
      <Card className="stack">
        <h2 className="h4">Delete account</h2>
        <p className="caption">Revokes every agent key, disconnects every app and deletes your data after 30 days.</p>
        <Button variant="danger" style={{ justifySelf: 'start' }} onClick={() => { setConfirm(''); setDel(true); }}><Trash2 /> Delete account</Button>
      </Card>
      <Dialog open={del} onOpenChange={setDel} title="Delete your account?" description="This can't be undone after 30 days. Type DELETE to confirm."
        actions={<><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose><Button variant="danger" disabled={confirm !== 'DELETE'} onClick={() => { setDel(false); toast('Account scheduled for deletion'); }}>Delete account</Button></>}>
        <Field label="Type DELETE"><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" /></Field>
      </Dialog>
    </div>
  );
}
