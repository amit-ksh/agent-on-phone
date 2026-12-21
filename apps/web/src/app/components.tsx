import { useEffect, useState, type ReactNode } from 'react';
import { AppLogo, ApprovalCard, Button, Card, Menu, Orb, Sheet, Status, TierBadge, Typing, Waveform, motion, toast, type ApprovalView } from '@pah/ui';
import { AlertTriangle, CheckCircle2, Copy, Link2, MessageSquare, MoreHorizontal, Phone, PhoneCall, Plug, Sparkles, XCircle } from 'lucide-react';
import { data, keys, useAction, type ActivityEvent, type Approval, type Task } from './data/index.ts';
import { timeAgo } from './util.ts';

export const toView = (a: Approval): ApprovalView => ({
  id: a.id, summary: a.summary, tier: a.tier, status: a.status, agent: a.agent, app: a.app?.name, fields: a.fields, body: a.body,
  hash: a.hash, reasons: a.reasons, via: a.via, when: timeAgo(a.createdAt), result: a.result,
});
export const isOpen = (a: Approval) => a.status === 'pending' || a.status === 'calling';

export function useApprovalActions() {
  const callMe = useAction((id: string) => data.callMe(id), [['approvals']], () => 'Calling you now');
  const cancel = useAction((id: string) => data.cancelApproval(id), [['approvals'], keys.stats], () => 'Cancelled. The agent was told no.');
  return { callMe, cancel };
}

/** Compact, clickable approval row for lists. Opens the detail sheet. */
export function ApprovalRow({ a, onOpen }: { a: Approval; onOpen: (a: Approval) => void }) {
  const { callMe, cancel } = useApprovalActions();
  return (
    <motion.li layout initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.98 }} transition={{ duration: 0.35 }} className={`ap-row ${a.status === 'calling' ? 'is-calling' : ''}`}>
      <button className="ap-main" onClick={() => onOpen(a)} aria-label={`${a.summary}. ${a.tier} risk. Open details`}>
        {a.app ? <AppLogo slug={a.app.slug} name={a.app.name} size={36} /> : <span className="app-mark"><Sparkles size={16} /></span>}
        <span className="ap-text">
          <span className="ap-title">{a.summary}</span>
          <span className="caption">{a.agent}{a.app ? ` · ${a.app.name}` : ''} · {timeAgo(a.createdAt)}</span>
        </span>
      </button>
      <span className="ap-meta"><TierBadge tier={a.tier} /><Status value={a.status} /></span>
      {isOpen(a) && (
        <Menu label={`Actions for ${a.summary}`} trigger={<Button icon size="sm" variant="ghost" aria-label={`More actions for ${a.summary}`}><MoreHorizontal /></Button>} items={[
          { label: 'Call me now', icon: <Phone />, onSelect: () => callMe.mutate([a.id]) },
          { label: 'Copy action hash', icon: <Copy />, onSelect: () => { void navigator.clipboard?.writeText(a.hash); toast('Hash copied'); } },
          { separator: true, label: '' },
          { label: 'Cancel this request', icon: <XCircle />, danger: true, onSelect: () => cancel.mutate([a.id]) },
        ]} />
      )}
    </motion.li>
  );
}

export function ApprovalSheet({ a, onClose }: { a: Approval | null; onClose: () => void }) {
  const { callMe, cancel } = useApprovalActions();
  return (
    <Sheet title="Approval details" open={!!a} onOpenChange={(o) => !o && onClose()}>
      {a && <>
        <ApprovalCard a={toView(a)} />
        <dl className="kv">
          <dt>Tool</dt><dd className="mono">{a.tool ?? '—'}</dd>
          <dt>Requested</dt><dd>{new Date(a.createdAt).toLocaleString()}</dd>
          <dt>{isOpen(a) ? 'Expires' : 'Expired'}</dt><dd>{timeAgo(a.expiresAt)}</dd>
        </dl>
        <p className="caption">Approvals only happen on a call to your verified phone. Changing anything by voice creates a new approval with a new hash.</p>
        {isOpen(a) && (
          <div className="row">
            <Button variant="primary" loading={callMe.isPending} onClick={() => callMe.mutate([a.id])}><Phone /> Call me now</Button>
            <Button variant="danger" loading={cancel.isPending} onClick={() => { cancel.mutate([a.id]); onClose(); }}>Cancel request</Button>
          </div>
        )}
      </>}
    </Sheet>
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

const TASK_STATUS: Record<Task['status'], string> = { queued: 'queued', running: 'running', waiting_approval: 'waiting_approval', done: 'done', failed: 'failed' };
export function TaskThread({ t }: { t: Task }) {
  const working = t.status === 'queued' || t.status === 'running';
  return (
    <motion.article layout initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="task" aria-label={`Task: ${t.prompt}`}>
      <div className="task-prompt">{t.prompt}</div>
      <div className="task-reply">
        <div className="row" style={{ ['--gap' as string]: '8px' }}><Orb size="xs" live={working} /><Status value={TASK_STATUS[t.status]} /><span className="caption">· {timeAgo(t.createdAt)} · via {t.source}</span></div>
        {t.steps.length > 0 && (
          <ol className="task-steps">
            {t.steps.map((s, i) => <motion.li key={i} initial={{ opacity: 0, x: -6 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.05 }}><span className="cite">{i + 1}</span>{s}</motion.li>)}
            {working && <li><span className="cite"><Typing /></span><span className="muted">Working…</span></li>}
          </ol>
        )}
        {t.reply && <p className="task-answer">{t.reply}</p>}
      </div>
    </motion.article>
  );
}

export const EVENT_ICON: Record<ActivityEvent['kind'], { icon: ReactNode; tone?: 'ok' | 'danger' | 'live' }> = {
  executed: { icon: <CheckCircle2 />, tone: 'ok' }, call: { icon: <PhoneCall />, tone: 'live' }, approval: { icon: <Sparkles /> }, task: { icon: <CheckCircle2 />, tone: 'ok' },
  failed: { icon: <AlertTriangle />, tone: 'danger' }, app: { icon: <Plug /> }, sms: { icon: <MessageSquare /> },
};
export const LinkIcon = Link2;
