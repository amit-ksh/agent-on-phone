import { Component, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { AppLogo, ApprovalCard, Button, Card, Empty, Field, Input, Menu, Orb, Sheet, Status, Textarea, TierBadge, Typing, Waveform, motion, type ApprovalView } from '@pah/ui';
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ExternalLink, FileText, Link2, MessageSquare, MoreHorizontal, Pencil, Phone, PhoneCall, Plug, RotateCw, ShoppingBasket, Sparkles, XCircle } from 'lucide-react';
import { data, keys, useAction, useApprovals, useMe, type ActivityEvent, type Approval, type Task } from './data/index.ts';
import { plainKey, timeAgo } from './util.ts';

export const toView = (a: Approval): ApprovalView => ({
  id: a.id, summary: a.summary, tier: a.tier, status: a.status, agent: a.agent, app: a.app?.name, fields: a.fields, body: a.body,
  reasons: a.reasons, via: a.via, when: timeAgo(a.createdAt), result: a.result,
});
/** What a page shows when something couldn't be loaded: what, why, and a way to try again. */
export function LoadError({ what, error, retrying, onRetry }: { what: string; error: unknown; retrying?: boolean; onRetry: () => void }) {
  return (
    <div role="alert">
      <Empty icon={<AlertTriangle size={26} aria-hidden="true" />} title={`Couldn't load ${what}`} action={<Button size="sm" variant="secondary" loading={retrying} onClick={onRetry}><RotateCw /> Try again</Button>}>
        {(error as Error | null)?.message ?? 'Something went wrong.'}
      </Empty>
    </div>
  );
}

interface Query<T> { data: T | undefined; error: unknown; isFetching: boolean; refetch: () => unknown }
/** Shows a query's result, a placeholder while it loads, or an error. Data already on screen stays there if a refresh fails. */
export function Load<T>({ q, what, skeleton, children }: { q: Query<T>; what: string; skeleton: ReactNode; children: (data: T) => ReactNode }) {
  if (q.data !== undefined) return <>{children(q.data)}</>;
  if (q.error) return <LoadError what={what} error={q.error} retrying={q.isFetching} onRetry={() => void q.refetch()} />;
  return <div className="stack" role="status" aria-label={`Loading ${what}`}>{skeleton}</div>;
}

/** Catches a page that crashes or whose code can't be downloaded, so the rest of the dashboard keeps working. */
export class PageBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="page" role="alert">
        <Empty icon={<AlertTriangle size={26} aria-hidden="true" />} title="This page stopped working" action={<Button size="sm" variant="secondary" onClick={() => window.location.reload()}><RotateCw /> Reload</Button>}>
          Nothing was lost. Reload the page to continue.
        </Empty>
      </div>
    );
  }
}

export const isOpen = (a: Approval) => a.status === 'pending' || a.status === 'calling';

export function useApprovalActions() {
  const callMe = useAction((id: string) => data.callMe(id), [['approvals']], () => 'Calling you now');
  const cancel = useAction((id: string) => data.cancelApproval(id), [['approvals'], keys.stats], () => "Cancelled. It won't be done.");
  return { callMe, cancel };
}

/** Compact, clickable approval row for lists. Opens the detail sheet. */
export function ApprovalRow({ a, onOpen }: { a: Approval; onOpen: (a: Approval) => void }) {
  const { callMe, cancel } = useApprovalActions();
  return (
    <motion.li layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.35 }} className={`ap-row ${a.status === 'calling' ? 'is-calling' : ''}`}>
      <button className="ap-main" onClick={() => onOpen(a)} aria-label={`${a.summary}. ${a.tier} risk. Open details`}>
        {a.app?.slug === 'form' ? <span className="app-mark"><FileText size={16} /></span> : a.app?.slug === 'store' ? <span className="app-mark"><ShoppingBasket size={16} /></span> : a.app?.slug === 'phone' ? <span className="app-mark"><Phone size={16} /></span> : a.app ? <AppLogo slug={a.app.slug} name={a.app.name} size={36} /> : <span className="app-mark"><Sparkles size={16} /></span>}
        <span className="ap-text">
          <span className="ap-title">{a.summary}</span>
          <span className="caption">{a.agent}{a.app ? ` · ${a.app.name}` : ''} · {timeAgo(a.createdAt)}</span>
        </span>
      </button>
      <span className="ap-meta"><TierBadge tier={a.tier} /><Status value={a.status} /></span>
      {isOpen(a) && (
        <Menu label={`Actions for ${a.summary}`} trigger={<Button icon size="sm" variant="ghost" aria-label={`More actions for ${a.summary}`}><MoreHorizontal /></Button>} items={[
          { label: 'Call me now', icon: <Phone />, onSelect: () => callMe.mutate([a.id]) },
          { separator: true, label: '' },
          { label: 'Cancel this request', icon: <XCircle />, danger: true, onSelect: () => cancel.mutate([a.id]) },
        ]} />
      )}
    </motion.li>
  );
}

export function ApprovalSheet({ a: opened, onClose }: { a: Approval | null; onClose: () => void }) {
  // Follow the live version: an edit here or on a call changes the action and its hash.
  const { data: list } = useApprovals({ status: 'all' });
  const a = opened && (list?.find((x) => x.id === opened.id) ?? opened);
  return (
    <Sheet title="Approval details" open={!!a} onOpenChange={(o) => !o && onClose()}>
      {a && <>
        <ApprovalCard a={toView(a)} />
        <dl className="kv">
          <dt>Requested</dt><dd>{new Date(a.createdAt).toLocaleString()}</dd>
          <dt>{isOpen(a) ? 'Expires' : 'Expired'}</dt><dd>{timeAgo(a.expiresAt)}</dd>
        </dl>
        <Everything a={a} />
        {isOpen(a) && <Decide key={a.id} a={a} onClose={onClose} />}
      </>}
    </Sheet>
  );
}

/** Every value exactly as it will be sent, and the technical record. Shown only when asked for. */
function Everything({ a }: { a: Approval }) {
  // Money is kept in cents, but nobody should have to read "90000" as 900.
  const rows = Object.entries(a.args ?? {}).map(([k, v]) => k.endsWith('_cents') && typeof v === 'number' ? [plainKey(k.slice(0, -6)), (v / 100).toFixed(2)] as const
    : [plainKey(k), typeof v === 'object' ? JSON.stringify(v, null, 1) : String(v)] as const);
  return (
    <details className="everything">
      <summary>{rows.length ? 'See exactly what will be sent' : 'Technical details'}</summary>
      <dl className="kv">
        {rows.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd style={{ whiteSpace: 'pre-wrap' }}>{v}</dd></div>)}
        {a.tool && <><dt>Action</dt><dd className="mono">{a.tool}</dd></>}
        <dt>Fingerprint</dt><dd className="mono">{a.hash}</dd>
      </dl>
    </details>
  );
}

/** Asks for the code that only goes to the user's phone. It is sent as soon as this appears. */
export function CodeForm({ action, why, busy, onDone, onBack }: { action: string; why?: string; busy?: boolean; onDone: () => Promise<unknown>; onBack: () => void }) {
  const { data: me } = useMe();
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const channel = me?.reachVia === 'sms' ? 'text message' : 'WhatsApp';
  const send = useAction(() => data.sendUnlockCode(), [], () => `Code sent by ${channel}`);
  const sent = useRef(false);
  useEffect(() => { if (!sent.current) { sent.current = true; send.mutate([]); } }, [send]);
  const submit = async (code: string) => {
    if (!/^\d{6}$/.test(code)) { setError('Enter all 6 digits.'); return; }
    setChecking(true);
    try { await data.unlock(code); await onDone(); } catch (e) { setError((e as Error).message); } finally { setChecking(false); }
  };
  return (
    <form className="stack" noValidate onSubmit={(e) => { e.preventDefault(); void submit(String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '')); }}>
      <Field label="Code from your phone" error={error} hint={`${why ? `${why} ` : ''}We sent 6 digits by ${channel}. One code works here for 10 minutes.${me?.reachVia === 'whatsapp' ? ' Nothing arrived? Send your assistant a WhatsApp message first, then ask for a new code.' : ''}`}>
        <Input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus onChange={() => setError('')} />
      </Field>
      <div className="row">
        <Button variant="primary" type="submit" loading={checking || busy}>{action}</Button>
        <Button variant="secondary" type="button" loading={send.isPending} onClick={() => send.mutate([])}>New code</Button>
        <Button variant="ghost" type="button" onClick={onBack}>Back</Button>
      </div>
    </form>
  );
}

/**
 * Decide without a call: approve, change or cancel. Approving needs a code from the user's phone once every
 * few minutes, so a program that can reach the dashboard still can't approve its own request.
 */
function Decide({ a, onClose }: { a: Approval; onClose: () => void }) {
  const { callMe, cancel } = useApprovalActions();
  const fields = a.editable ?? [];
  const [mode, setMode] = useState<'choose' | 'code' | 'edit'>('choose');
  const refresh = [['approvals'], keys.stats, keys.tasks];
  const approve = useAction(() => data.approve(a.id, a.hash), refresh, (r) => (r === 'approved' ? 'Approved. Doing it now.' : undefined));
  const edit = useAction((f: Record<string, string>) => data.editApproval(a.id, a.hash, f), refresh, () => 'Changed. Check it, then approve.');

  const onApprove = async () => {
    const r = await approve.mutateAsync([]).catch(() => null);
    if (r === 'approved') onClose();
    if (r === 'code_needed') setMode('code');
  };
  if (a.status === 'calling') return <p className="caption" role="status">You're on a call about this. Answer there, or hang up to decide here.</p>;

  if (mode === 'code') return <CodeForm action="Approve" busy={approve.isPending} onBack={() => setMode('choose')} onDone={async () => { setMode('choose'); await onApprove(); return true; }} />;

  if (mode === 'edit') return (
    <form className="stack" onSubmit={async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const changed = Object.fromEntries(fields.map((x) => [x.key, String(f.get(x.key) ?? '')] as const).filter(([k, v]) => v !== fields.find((x) => x.key === k)!.value));
      if (Object.keys(changed).length && !(await edit.mutateAsync([changed]).then(() => true, () => false))) return;
      setMode('choose');
    }}>
      {fields.map((x, i) => (
        <Field key={x.key} label={x.label}>
          {x.long ? <Textarea name={x.key} defaultValue={x.value} rows={Math.min(14, Math.max(3, Math.ceil(x.value.length / 60)))} autoFocus={i === 0} /> : <Input name={x.key} defaultValue={x.value} autoFocus={i === 0} />}
        </Field>
      ))}
      <div className="row">
        <Button variant="primary" type="submit" loading={edit.isPending}>Save changes</Button>
        <Button variant="ghost" type="button" onClick={() => setMode('choose')}>Back</Button>
      </div>
    </form>
  );

  return (
    <div className="stack">
      <div className="row">
        {a.tier !== 'high' && <Button variant="primary" loading={approve.isPending} onClick={() => void onApprove()}><Check /> Approve</Button>}
        <Button variant={a.tier === 'high' ? 'primary' : 'secondary'} loading={callMe.isPending} onClick={() => callMe.mutate([a.id])}><Phone /> Call me now</Button>
        {fields.length > 0 && <Button variant="secondary" onClick={() => setMode('edit')}><Pencil /> Edit</Button>}
        <Button variant="danger" loading={cancel.isPending} onClick={() => { cancel.mutate([a.id]); onClose(); }}>Cancel request</Button>
      </div>
      <p className="caption">{a.tier === 'high' ? 'High-risk actions are approved on a call, with a code.' : 'Your yes covers exactly this and nothing else. Any change needs a new yes.'}</p>
    </div>
  );
}

/** Live call panel shown while an approval call is ringing or in progress. */
export function LiveCall({ a, phone }: { a: Approval; phone?: string }) {
  const [secs, setSecs] = useState(0);
  useEffect(() => { const t = setInterval(() => setSecs((s) => s + 1), 1000); return () => clearInterval(t); }, []);
  const masked = phone ? phone.replace(/(\+\d+ \d{3}) \d{3} (\d{2})(\d{2})/, '$1 ··· ··$3') : 'your phone';
  return (
    <Card tone="night" className="live-call" aria-live="polite">
      <div className="row-between"><Status value="calling" label="On a call" /><span className="mono small" style={{ color: 'var(--on-night-2)' }}>{Math.floor(secs / 60)}:{String(secs % 60).padStart(2, '0')}</span></div>
      <div className="live-call-body">
        <span className="ring-pulse"><Orb size="lg" live spin /></span>
        <div className="stack" style={{ ['--gap' as string]: '4px' }}>
          <span className="small" style={{ color: 'var(--on-night-2)' }}>Calling {masked}</span>
          <p className="h4" style={{ color: 'var(--on-night)' }}>{a.summary}</p>
          <span className="small" style={{ color: 'var(--on-night-2)' }}>{a.agent} · <TierBadge tier={a.tier} short /></span>
        </div>
      </div>
      <Waveform bars={28} />
    </Card>
  );
}

const STATE_TEXT: Partial<Record<Task['status'], string>> = {
  queued: 'Starting…', running: 'Working on it…', waiting_approval: 'Waiting for your yes.',
  waiting_connection: 'Waiting for you to connect an app.', waiting_answer: 'Waiting for your answer on WhatsApp.', failed: "This didn't work.", cancelled: 'Cancelled. Nothing was done.', done: 'Done.',
};
const VIA: Record<Task['source'], string> = { web: 'dashboard', call: 'call', sms: 'text message', whatsapp: 'WhatsApp', email: 'email', agent: 'agent' };

/** Text with its web addresses shown as short links. */
export function WithLinks({ text }: { text: string }) {
  return <>{text.split(/(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)])/).map((part, i) => {
    if (i % 2 === 0) return part;
    let host = part;
    try { host = new URL(part).hostname.replace(/^www\./, ''); } catch { /* shown as written */ }
    return <a key={i} className="link" href={part} target="_blank" rel="noreferrer">{host} <ExternalLink size={13} aria-hidden="true" style={{ display: 'inline', verticalAlign: '-1px' }} /><span className="sr-only"> (opens in a new tab)</span></a>;
  })}</>;
}

/** What Agent-O-Phone is doing at this moment. Each new step slides in where the last one was. */
export const Doing = ({ text }: { text: string }) => <span className="doing" key={text}>{text}</span>;

/** What Agent-O-Phone did step by step, hidden until asked for. */
export function Steps({ steps, working, open = false }: { steps: string[]; working: boolean; open?: boolean }) {
  const [show, setShow] = useState(open);
  const id = useId();
  return (
    <div>
      <button type="button" className="task-toggle" aria-expanded={show} aria-controls={id} onClick={() => setShow(!show)}><ChevronDown size={14} aria-hidden="true" />{show ? 'Hide steps' : 'Show steps'}</button>
      <ol className="task-steps" id={id} hidden={!show}>
        {steps.map((s, i) => <li key={i}><span className="cite">{i + 1}</span>{s}</li>)}
        {working && <li><span className="cite"><Typing /></span><span className="muted">Working…</span></li>}
      </ol>
    </div>
  );
}

/** A task shows what came of it in a line or two. The steps stay hidden until asked for. */
export function TaskThread({ t }: { t: Task }) {
  const working = t.status === 'queued' || t.status === 'running';
  return (
    <motion.article layout initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="task" aria-label={`Task: ${t.prompt}`}>
      <div className="task-prompt">{t.prompt}</div>
      <div className="task-reply">
        <div className="row" style={{ ['--gap' as string]: '8px' }}><Orb size="xs" live={working} /><Status value={t.status} /><span className="caption">· {timeAgo(t.createdAt)} · via {VIA[t.source]}</span></div>
        <p className="task-answer" aria-live="polite">{working && t.doing ? <Doing text={t.doing} /> : <WithLinks text={t.reply ?? STATE_TEXT[t.status] ?? ''} />}</p>
        {t.status === 'waiting_answer' && t.reply && <p className="caption">Reply on WhatsApp and I'll carry on.</p>}
        {t.steps.length > 0 && <Steps steps={t.steps} working={working} />}
      </div>
    </motion.article>
  );
}

export const EVENT_ICON: Record<ActivityEvent['kind'], { icon: ReactNode; tone?: 'ok' | 'danger' | 'live' }> = {
  executed: { icon: <CheckCircle2 />, tone: 'ok' }, call: { icon: <PhoneCall />, tone: 'live' }, approval: { icon: <Sparkles /> }, task: { icon: <CheckCircle2 />, tone: 'ok' },
  failed: { icon: <AlertTriangle />, tone: 'danger' }, app: { icon: <Plug /> }, sms: { icon: <MessageSquare /> },
};
export const LinkIcon = Link2;
