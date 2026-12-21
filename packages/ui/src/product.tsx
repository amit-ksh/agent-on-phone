import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { AnimatePresence, motion, useInView, useReducedMotion } from 'motion/react';
import { ArrowUp, Check, Mic, MicOff, Phone, PhoneOff, Plus, ShieldCheck, X } from 'lucide-react';
import { Button, Card, Status, TierBadge, Waveform, cx, type Tier } from './primitives.tsx';
import { Orb } from './brand.tsx';
import { EASE } from './motion.tsx';

/* ── Approval card ─────────────────────────────────── */
export interface ApprovalView {
  id: string; summary: string; tier: Tier; status: string; app?: string; agent?: string;
  fields?: Array<[string, ReactNode]>; body?: string; args?: unknown; hash: string; reasons?: string[];
  via?: string[]; when: string; result?: { ok: boolean; text: string };
}
export function ApprovalCard({ a, actions, compact }: { a: ApprovalView; actions?: ReactNode; compact?: boolean }) {
  return (
    <Card as="article" className="approval" aria-labelledby={`ap-${a.id}`}>
      <div className="row-between" style={{ alignItems: 'center' }}>
        <TierBadge tier={a.tier} />
        <Status value={a.status} />
      </div>
      {a.agent && <span className="caption" style={{ marginBottom: -8 }}>{a.agent}{a.app ? ` · ${a.app}` : ''}</span>}
      <p className="summary" id={`ap-${a.id}`}>{a.summary}</p>
      {!compact && a.fields && (
        <dl className="kv">{a.fields.map(([k, v]) => <div key={k} style={{ display: 'contents' }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      )}
      {!compact && a.body && <div className="quote">{a.body}</div>}
      {!compact && a.args !== undefined && <pre className="code" style={{ margin: 0 }}>{JSON.stringify(a.args, null, 2)}</pre>}
      {!compact && a.reasons && a.reasons.length > 0 && <p className="caption">Why this level: {a.reasons.join(' · ')}</p>}
      {a.result && (
        <div className={cx('receipt', a.result.ok ? 'ok' : 'danger')} role="status">
          {a.result.ok ? <Check size={15} aria-hidden="true" /> : <X size={15} aria-hidden="true" />}{a.result.text}
        </div>
      )}
      <div className="row-between">
        <span className="hash" title={`Action hash ${a.hash}`}>{a.hash.slice(0, 18)}…</span>
        <span className="caption">{a.via?.length ? `Approved by ${a.via.join(' + ')}` : a.when}</span>
      </div>
      {actions && <div className="row">{actions}</div>}
    </Card>
  );
}

/* ── Live call scene ──────────────────────────────────
 * A scripted approval call used on the landing page and in the dashboard's empty state.
 * Plays when visible, loops, and shows the finished call for reduced motion. */
export interface CallLine { who: 'ai' | 'me'; text: string }
const DEFAULT_SCRIPT: CallLine[] = [
  { who: 'ai', text: 'Hi Sam, your research agent wants to email Priya the Q3 report. Want to hear it?' },
  { who: 'me', text: 'Yes, read it.' },
  { who: 'ai', text: '"Hi Priya, attached is the Q3 report. Revenue is up 18%." Send it?' },
  { who: 'me', text: 'Change 18 to 17, then send.' },
  { who: 'ai', text: 'Changed to 17%. Sending now. I\'ll text you the receipt.' },
];
export function CallScene({ script = DEFAULT_SCRIPT, caller = 'kerr', loop = true, className, tone = 'dark' }: { script?: CallLine[]; caller?: string; loop?: boolean; className?: string; tone?: 'dark' | 'light' }) {
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { margin: '-80px' });
  const reduce = useReducedMotion();
  const [step, setStep] = useState(reduce ? script.length + 1 : 0); // 0 = ringing, 1..n lines, n+1 = done
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    if (reduce || !inView) return;
    const wait = step === 0 ? 1800 : step <= script.length ? 1700 + (script[step - 1]?.text.length ?? 0) * 18 : 3200;
    const t = setTimeout(() => setStep((s) => (s > script.length ? (loop ? 0 : s) : s + 1)), wait);
    return () => clearTimeout(t);
  }, [step, inView, reduce, script, loop]);
  useEffect(() => {
    if (step === 0) { setSecs(0); return; }
    if (reduce || !inView || step > script.length) return;
    const t = setInterval(() => setSecs((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [step, inView, reduce, script.length]);
  const ringing = step === 0;
  const done = step > script.length;
  const lines = script.slice(0, Math.min(step, script.length)).map((l, i) => ({ ...l, i }));
  const mm = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  // Every region has a fixed height, so nothing above or below moves while the call plays.
  return (
    <div ref={ref} className={cx('call', tone === 'light' && 'light', className)} role="group" aria-label="Example approval call">
      <div className="call-head">
        <span className="ring-pulse"><Orb size="lg" live={!done} /></span>
        <span className="who">{caller}</span>
        <span className="timer" aria-live="off">{ringing ? 'Incoming call…' : done ? 'Call ended · approved' : mm}</span>
      </div>
      <div className="call-wave"><Waveform idle={ringing || done} /></div>
      <div className="transcript" aria-live="polite">
        <AnimatePresence initial={false} mode="popLayout">
          {lines.slice(-2).map((l) => (
            <motion.p key={`${l.i}`} className={l.who} layout="position" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.4, ease: EASE }}>
              <span className="sr-only">{l.who === 'ai' ? 'Assistant: ' : 'You: '}</span>{l.text}
            </motion.p>
          ))}
        </AnimatePresence>
      </div>
      <div className="call-foot">
        <AnimatePresence initial={false}>
          {ringing ? (
            <motion.div key="ring" className="actions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <span className="call-btn decline" aria-hidden="true"><PhoneOff /></span>
              <span className="call-btn accept" aria-hidden="true"><Phone /></span>
            </motion.div>
          ) : done ? (
            <motion.div key="done" className="actions"  initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <span className="receipt ok"><ShieldCheck size={15} aria-hidden="true" /> Approved · receipt sent by SMS</span>
            </motion.div>
          ) : (
            <motion.div key="live" className="actions" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              <span className="call-btn mute" aria-hidden="true"><MicOff /></span>
              <span className="call-btn decline" aria-hidden="true"><PhoneOff /></span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

/* ── App logo + tile ───────────────────────────────
 * Logos come from Composio's logo service (one per toolkit slug); a letter mark shows if it fails. */
export const appLogoUrl = (slug: string) => `https://logos.composio.dev/api/${encodeURIComponent(slug)}`;
export function AppLogo({ slug, name, size = 36 }: { slug: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="app-mark" style={{ width: size, height: size }} aria-hidden="true">
      {failed ? name.slice(0, 1).toUpperCase() : <img src={appLogoUrl(slug)} alt="" width={size * 0.56} height={size * 0.56} loading="lazy" decoding="async" onError={() => setFailed(true)} />}
    </span>
  );
}
export function AppTile({ slug, name, connected, sub, onConnect, onManage, busy }: { slug: string; name: string; connected: boolean; sub?: ReactNode; onConnect?: () => void; onManage?: () => void; busy?: boolean }) {
  return (
    <div className={cx('app-tile', connected && 'is-connected')}>
      <AppLogo slug={slug} name={name} />
      <div style={{ minWidth: 0 }}>
        <div className="name">{name}</div>
        <div className="sub">{sub ?? <Status value={connected ? 'connected' : 'not_connected'} />}</div>
      </div>
      {connected
        ? <Button size="sm" variant="ghost" onClick={onManage} aria-label={`Manage ${name}`}>Manage</Button>
        : <Button size="sm" variant="secondary" onClick={onConnect} loading={busy} aria-label={`Connect ${name}`}>Connect</Button>}
    </div>
  );
}

/* ── Timeline ──────────────────────────────────────── */
export interface TimelineItem { id: string; icon: ReactNode; tone?: 'ok' | 'danger' | 'live'; what: ReactNode; detail?: ReactNode; when: string; isNew?: boolean }
export function Timeline({ items, label }: { items: TimelineItem[]; label: string }) {
  return (
    <ol className="timeline" aria-label={label}>
      <AnimatePresence initial={false}>
        {items.map((it) => (
          <motion.li key={it.id} layout initial={{ opacity: 0, x: 16 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.45, ease: EASE }}>
            <span className={cx('node', it.tone)} aria-hidden="true">{it.icon}</span>
            <div style={{ minWidth: 0 }}><div className="what">{it.what}</div>{it.detail && <div className="caption">{it.detail}</div>}</div>
            <span className="when">{it.when}</span>
          </motion.li>
        ))}
      </AnimatePresence>
    </ol>
  );
}

/* ── Composer ──────────────────────────────────────── */
export function Composer({ onSubmit, onCallMe, busy, placeholder = 'Give me a task… e.g. "Reply to Priya and move our call to Friday"', suggestions = [], autoFocus }: {
  onSubmit: (text: string) => void | Promise<void>; onCallMe?: () => void; busy?: boolean; placeholder?: string; suggestions?: string[]; autoFocus?: boolean;
}) {
  const [text, setText] = useState('');
  const inputId = useId();
  const submit = async () => { const t = text.trim(); if (!t || busy) return; await onSubmit(t); setText(''); };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(); } };
  return (
    <form className="composer" onSubmit={(e) => { e.preventDefault(); void submit(); }} aria-label="New task">
      <label className="sr-only" htmlFor={inputId}>Task for your assistant</label>
      <textarea id={inputId} rows={2} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder={placeholder} autoFocus={autoFocus} />
      {suggestions.length > 0 && !text && (
        <div className="row" style={{ ['--gap' as string]: '6px' }}>
          {suggestions.map((s) => <button key={s} type="button" className="tag" onClick={() => setText(s)}>{s}</button>)}
        </div>
      )}
      <div className="tools">
        <Button size="sm" variant="ghost" icon aria-label="Attach context" type="button"><Plus /></Button>
        {onCallMe && <Button size="sm" variant="ghost" type="button" onClick={onCallMe}><Mic /> Call me instead</Button>}
        <span className="spacer" />
        <span className="caption enter-hint" aria-hidden="true">Enter to send</span>
        <button className="send" type="submit" disabled={!text.trim() || busy} aria-label="Send task"><ArrowUp /></button>
      </div>
    </form>
  );
}

/* ── Bars chart ────────────────────────────────────── */
export function BarsChart({ data, label }: { data: Array<{ label: string; value: number; hot?: boolean }>; label: string }) {
  const max = Math.max(...data.map((d) => d.value), 1);
  return (
    <div className="bars-chart" role="img" aria-label={`${label}: ${data.map((d) => `${d.label} ${d.value}`).join(', ')}`}>
      {data.map((d, i) => (
        <div key={d.label} className={cx('bar', d.hot && 'hot')}>
          <i style={{ ['--h' as string]: `${(d.value / max) * 100}%`, ['--delay' as string]: `${i * 90}ms` }} />
          <span aria-hidden="true">{d.label}</span>
        </div>
      ))}
    </div>
  );
}
