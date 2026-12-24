import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, Dialog, DialogClose, Empty, Field, Input, Meter, Skeleton, Stagger, StaggerItem, TabPanel, Tabs, toast } from '@pah/ui';
import { checkAssistantName } from '@pah/core/names';
import { PhoneInput, formatPhone } from '@pah/ui/phone';
import { CreditCard, Download, ExternalLink, FileText, ShieldCheck, Trash2, Upload, Volume2 } from 'lucide-react';
import { PageHeader } from '../Shell.tsx';
import { useRouter } from '../router.tsx';
import { Load } from '../components.tsx';
import { PLANS, data, keys, useAction, useBilling, useFiles, useMe, type Me, type PhoneStep, type Plan, type StoredFile } from '../data/index.ts';
import { fmtDate } from '../util.ts';

export default function Account() {
  const { search, go } = useRouter();
  const tab = search.get('tab') ?? 'profile';
  return (
    <div className="page">
      <PageHeader title="Account & billing" lead="Your details, plan, usage and how we reach you." />
      <Tabs label="Account sections" value={tab} onChange={(v) => go(`/app/account?tab=${v}`, { replace: true })}
        items={[{ value: 'profile', label: 'Profile' }, { value: 'files', label: 'Files' }, { value: 'billing', label: 'Plan & billing' }, { value: 'reach', label: 'How we reach you' }, { value: 'data', label: 'Your data' }]}>
        <div style={{ paddingTop: 24 }}>
          <TabPanel value="profile"><Profile /></TabPanel>
          <TabPanel value="files"><Files /></TabPanel>
          <TabPanel value="billing"><BillingTab /></TabPanel>
          <TabPanel value="reach"><Reach /></TabPanel>
          <TabPanel value="data"><DataTab /></TabPanel>
        </div>
      </Tabs>
    </div>
  );
}

const TwoCards = () => <div className="two-col"><Skeleton h={240} /><Skeleton h={240} /></div>;

function Profile() {
  const meQ = useMe();
  const me = meQ.data;
  const save = useAction((p: { name: string; email: string }) => data.updateMe(p), [keys.me], (m) => (m.pendingEmail ? `Saved. Open the link we sent to ${m.pendingEmail}.` : 'Saved'));
  const [verify, setVerify] = useState(false);
  if (!me) return <Load q={meQ} what="your account" skeleton={<TwoCards />}>{() => null}</Load>;
  return (
    <div className="two-col">
      <Card as="section" className="stack" aria-labelledby="pf-h">
        <h2 className="h4" id="pf-h">Profile</h2>
        <form className="stack" onSubmit={(e) => { e.preventDefault(); const f = new FormData(e.currentTarget); save.mutate([{ name: String(f.get('name')), email: String(f.get('email')).trim() }]); }}>
          <Field label="Name" hint="Used when the assistant greets you on calls."><Input name="name" defaultValue={me.name} autoComplete="name" /></Field>
          <Field label="Email" hint={me.pendingEmail ? `We sent a link to ${me.pendingEmail}. Open it to use this address.` : 'Long reports go here. A new address needs a tap on the link we send.'}><Input name="email" type="email" defaultValue={me.email} autoComplete="email" /></Field>
          <Button variant="primary" type="submit" loading={save.isPending} style={{ justifySelf: 'start' }}>Save changes</Button>
        </form>
      </Card>
      <Card as="section" className="stack" aria-labelledby="ph-h">
        <h2 className="h4" id="ph-h">Your phone</h2>
        <div className="row-between"><span className="mono" style={{ color: 'var(--ink)', fontSize: 16 }}>{me.phone ? formatPhone(me.phone) : 'Not set'}</span>{me.phoneVerified && <Badge tone="ok"><ShieldCheck /> Verified</Badge>}</div>
        <p className="caption">Approval messages, calls and codes only ever go to this number.{me.assistantNumber ? ` Save ${me.assistantNumber} in your contacts so calls aren't marked as spam.` : ''}</p>
        <Button variant="secondary" style={{ justifySelf: 'start' }} onClick={() => setVerify(true)}>{me.phone ? 'Change number' : 'Add number'}</Button>
      </Card>
      <AssistantName current={me.assistantName} />
      {verify && <ChangePhone me={me} onClose={() => setVerify(false)} />}
    </div>
  );
}

/**
 * Approvals and codes go to this number, so changing it takes two codes: one from the current phone (so someone who
 * only reaches the dashboard can't take over), then one from the new phone (so a typo can't lock you out).
 */
function ChangePhone({ me, onClose }: { me: Me; onClose: () => void }) {
  const [number, setNumber] = useState<string | null>(null);
  const [sent, setSent] = useState<PhoneStep | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const qc = useQueryClient();
  const attempt = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } setBusy(false); };
  const start = (via: 'message' | 'call') => attempt(async () => { setSent(await data.startPhoneChange(number!, via)); });
  const channel = me.reachVia === 'sms' ? 'text message' : 'WhatsApp';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={!sent ? 'Your phone number' : sent.step === 'current' ? 'Code from your current phone' : 'Code from your new phone'}
      description={!sent ? 'kerr calls this number for approvals and sends codes and links to it on WhatsApp.'
        : sent.step === 'current' ? `We sent 6 digits to the number ending ${sent.ending}, so nobody else can change it.`
        : `We're calling the number ending ${sent.ending} and will read out 6 digits.`}>
      {!sent ? (
        <form key="number" className="stack" noValidate onSubmit={(e) => { e.preventDefault(); if (!number) { setError("That number isn't complete for the country you chose."); return; } void start('message'); }}>
          <Field label="Phone number" hint="Pick your country, then type your number." error={error}><PhoneInput defaultValue={me.phone} onChange={(v) => { setNumber(v); setError(''); }} autoFocus /></Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}><DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose><Button variant="primary" type="submit" loading={busy}>Continue</Button></div>
        </form>
      ) : (
        <form key={sent.step} className="stack" noValidate onSubmit={(e) => {
          e.preventDefault();
          const code = String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '');
          if (!/^\d{6}$/.test(code)) { setError('Enter all 6 digits.'); return; }
          void attempt(async () => {
            const r = await data.confirmPhoneChange(code);
            if (r !== 'done') { setSent(r); return; }
            await qc.invalidateQueries({ queryKey: keys.me });
            toast.success('Number changed. Approvals go here now.');
            onClose();
          });
        }}>
          <Field label="6-digit code" error={error} hint={sent.step === 'current' ? `Sent by ${channel}. It works for 10 minutes.` : "Didn't get the call? Close this and start again."}><Input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus onChange={() => setError('')} /></Field>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            {sent.step === 'current' && <Button variant="ghost" type="button" disabled={busy} onClick={() => void start('call')}>Call me with the code</Button>}
            <Button variant="primary" type="submit" loading={busy}>{sent.step === 'current' ? 'Continue' : 'Change number'}</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

const SOURCE: Record<StoredFile['source'], string> = { whatsapp: 'from WhatsApp', dashboard: 'added here', googledrive: 'from Google Drive' };
const sizeOf = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** Files kerr may attach to emails or upload in forms, always after a yes. */
function Files() {
  const q = useFiles();
  const picker = useRef<HTMLInputElement>(null);
  const add = useAction((f: File) => data.addFile(f), [keys.files], (f) => `${f.name} added`);
  const remove = useAction((id: string) => data.deleteFile(id), [keys.files], () => 'File deleted');
  const [removing, setRemoving] = useState<StoredFile | null>(null);
  const pick = <Button variant="secondary" size="sm" loading={add.isPending} onClick={() => picker.current?.click()}><Upload /> Add a file</Button>;
  return (
    <Card as="section" className="stack" aria-labelledby="fl-h">
      <div className="row-between"><h2 className="h4" id="fl-h">Your files</h2>{!!q.data?.length && pick}</div>
      <p className="caption">Your resume, a cover letter, a contract. kerr can attach them to emails and forms, and tells you which file before you say yes.</p>
      <input ref={picker} type="file" hidden accept=".pdf,.doc,.docx,.xls,.xlsx,.pptx,.rtf,.txt,.jpg,.jpeg,.png,.webp" onChange={(e) => {
        const f = e.target.files?.[0]; e.target.value = '';
        if (f && f.size > 5 * 1024 * 1024) toast.error('Files can be up to 5 MB.'); else if (f) add.mutate([f]);
      }} />
      <Load q={q} what="your files" skeleton={<><Skeleton h={44} /><Skeleton h={44} /></>}>{(files) => files.length ? (
        <ul className="file-list">{files.map((f) => (
          <li key={f.id}><FileText size={18} aria-hidden="true" /><span className="file-name"><span>{f.name}</span><span className="caption">{sizeOf(f.size)} · {SOURCE[f.source]} · {fmtDate(f.createdAt)}</span></span>
            <Button icon size="sm" variant="ghost" aria-label={`Delete ${f.name}`} onClick={() => setRemoving(f)}><Trash2 /></Button></li>
        ))}</ul>
      ) : <Empty title="No files yet" action={pick}>Add one here, or send it to your assistant on WhatsApp.</Empty>}</Load>
      <Dialog open={!!removing} onOpenChange={(o) => !o && setRemoving(null)} title={`Delete ${removing?.name ?? 'file'}?`} description="Requests waiting to send this file will fail."
        actions={<><DialogClose asChild><Button variant="secondary">Keep</Button></DialogClose><Button variant="danger" onClick={() => { if (removing) remove.mutate([removing.id]); setRemoving(null); }}><Trash2 /> Delete</Button></>} />
    </Card>
  );
}

/** What the user calls their assistant. Only names that can be said and heard on a call are accepted. */
function AssistantName({ current }: { current: string }) {
  const [value, setValue] = useState(current);
  const [error, setError] = useState('');
  const save = useAction((assistantName: string) => data.updateMe({ assistantName }), [keys.me], (m) => `Your assistant is now called ${m.assistantName}`);
  const check = checkAssistantName(value);
  const spoken = check.ok ? check.name : current;
  const hear = () => { window.speechSynthesis.cancel(); window.speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(`Hi, this is ${spoken}.`), { lang: 'en-US' })); };
  return (
    <Card as="section" className="stack" aria-labelledby="as-h">
      <h2 className="h4" id="as-h">Your assistant's name</h2>
      <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); if (!check.ok) { setError(check.problem); return; } save.mutate([check.name]); setValue(check.name); }}>
        <Field label="Name" hint="One or two words you can say out loud, like Aria." error={error}><Input value={value} maxLength={40} autoComplete="off" onChange={(e) => { setValue(e.target.value); setError(''); }} /></Field>
        <p className="caption">On calls: "Hi, this is {spoken}." You can say "Hey {spoken}, approve", or message "{spoken}, status".</p>
        <div className="row">
          <Button variant="primary" type="submit" loading={save.isPending}>Save name</Button>
          {'speechSynthesis' in window && <Button variant="secondary" type="button" disabled={!check.ok} onClick={hear}><Volume2 /> Hear it</Button>}
        </div>
      </form>
    </Card>
  );
}

function BillingTab() {
  const billingQ = useBilling();
  const b = billingQ.data;
  const [choose, setChoose] = useState(false);
  const change = useAction((p: Plan['id']) => data.changePlan(p), [keys.billing], (r) => `You're on ${r.plan.name}`);
  if (!b) return <Load q={billingQ} what="your plan" skeleton={<TwoCards />}>{() => null}</Load>;
  const u = b.usage;
  const meters: Array<[string, number, number, string]> = [['Approval calls', u.calls, b.plan.calls, 'calls'], ['Call minutes', u.minutes, b.plan.calls / 2, 'min'], ['Tasks', u.tasks, 2000, 'tasks'], ['Texts (receipts, links)', u.sms, 1000, 'SMS']];
  return (
    <div className="stack" style={{ ['--gap' as string]: '16px' }}>
      <div className="two-col">
        <Card tone="night" className="stack plan-card">
          <div className="row-between"><span className="caption" style={{ color: 'var(--on-night-2)' }}>Current plan · preview</span><Badge tone="night">Billing comes later</Badge></div>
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
  const meQ = useMe();
  const me = meQ.data;
  if (!me) return <Load q={meQ} what="your settings" skeleton={<TwoCards />}>{() => null}</Load>;
  const whatsapp = me.reachVia === 'whatsapp';
  return (
    <div className="two-col">
      <Card className="stack">
        <h2 className="h4">Messages from kerr</h2>
        <p>Codes for high-risk actions, receipts, recaps and sign-in links go to <b>{whatsapp ? 'WhatsApp' : 'text messages'}</b>{me.phone ? <> at <span className="mono">{me.phone}</span></> : ''}. If a message can't be delivered, kerr emails you instead.</p>
        <p className="caption">Reports and anything kerr makes for you go to your email{me.email ? ` (${me.email})` : ''}. Emails to other people go out from your own Gmail or Outlook, after you approve them.</p>
      </Card>
      {whatsapp && (
        <Card tone="warm" className="stack">
          <h2 className="h4">Start the chat on WhatsApp</h2>
          <p>Send any message, like "hi", to <b className="mono">{me.assistantNumber || 'your assistant'}</b> from your phone.</p>
          <p className="caption">WhatsApp only lets kerr write freely for 24 hours after your last message. After that you may get a short notice or an email instead; reply to it to see the rest.</p>
        </Card>
      )}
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
