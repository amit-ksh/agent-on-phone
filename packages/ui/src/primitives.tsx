import { forwardRef, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { Slot } from 'radix-ui';
import { ArrowUpRight, Check, Clock, Loader, PhoneCall, X, AlertTriangle, Circle } from 'lucide-react';

export const cx = (...c: Array<string | false | null | undefined>) => c.filter(Boolean).join(' ');

/* ── Button ─────────────────────────────────────────── */
type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'glass' | 'dark' | 'danger';
export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md' | 'lg';
  pill?: boolean;
  icon?: boolean;
  block?: boolean;
  loading?: boolean;
  /** Shows the arrow chip used on calls to action. */
  arrow?: boolean;
  /** Render as the child element (e.g. a link) while keeping button styles. */
  asChild?: boolean;
}
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', pill, icon, block, loading, arrow, asChild, className, children, disabled, ...rest }, ref,
) {
  const Comp = asChild ? Slot.Root : 'button';
  return (
    <Comp
      ref={ref}
      className={cx('btn', `btn-${variant}`, size !== 'md' && `btn-${size}`, pill && 'btn-pill', icon && 'btn-icon', block && 'btn-block', loading && 'is-loading', className)}
      disabled={asChild ? undefined : disabled || loading}
      aria-busy={loading || undefined}
      {...(asChild ? {} : { type: rest.type ?? 'button' })}
      {...rest}
    >
      {asChild ? <Slot.Slottable>{children}</Slot.Slottable> : children}
      {arrow && <span className="chip" aria-hidden="true"><ArrowUpRight /></span>}
    </Comp>
  );
});

/* ── Badges ─────────────────────────────────────────── */
export const Badge = ({ tone, outline, className, ...p }: HTMLAttributes<HTMLSpanElement> & { tone?: 'ok' | 'warn' | 'danger' | 'info' | 'night'; outline?: boolean }) =>
  <span className={cx('badge', tone, outline && 'outline', className)} {...p} />;

export type Tier = 'low' | 'medium' | 'high';
const TIER_TEXT: Record<Tier, string> = { low: 'Low risk', medium: 'Needs your yes', high: 'Call + SMS code' };
/** Risk tier: words + bar icon, never colour alone. */
export const TierBadge = ({ tier, short }: { tier: Tier; short?: boolean }) => (
  <span className={cx('tier', tier)}>
    <span className="bars" aria-hidden="true"><i /><i /><i /></span>
    {short ? `${tier[0]!.toUpperCase()}${tier.slice(1)}` : TIER_TEXT[tier]}
  </span>
);

const STATUS: Record<string, { label: string; tone: string; icon: ReactNode }> = {
  pending: { label: 'Waiting for you', tone: 'warn', icon: <Clock /> },
  calling: { label: 'Calling you now', tone: 'live', icon: <PhoneCall /> },
  approved: { label: 'Approved', tone: 'ok', icon: <Check /> },
  edited: { label: 'Approved with edits', tone: 'ok', icon: <Check /> },
  executed: { label: 'Done', tone: 'ok', icon: <Check /> },
  done: { label: 'Done', tone: 'ok', icon: <Check /> },
  cancelled: { label: 'Declined', tone: '', icon: <X /> },
  expired: { label: 'Expired, not run', tone: '', icon: <Clock /> },
  failed: { label: 'Failed', tone: 'danger', icon: <AlertTriangle /> },
  queued: { label: 'Queued', tone: '', icon: <Circle /> },
  running: { label: 'Working', tone: 'live', icon: <Loader /> },
  waiting_approval: { label: 'Needs your yes', tone: 'warn', icon: <Clock /> },
  waiting_connection: { label: 'Waiting for you to connect an app', tone: 'warn', icon: <Clock /> },
  waiting_answer: { label: 'Has a question for you', tone: 'warn', icon: <Clock /> },
  connected: { label: 'Connected', tone: 'ok', icon: <Check /> },
  not_connected: { label: 'Not connected', tone: '', icon: <Circle /> },
};
/** Status: dot + words; live states pulse. */
export const Status = ({ value, label }: { value: string; label?: string }) => {
  const s = STATUS[value] ?? { label: value, tone: '', icon: null };
  return <span className={cx('status', s.tone)}><span className="dot" aria-hidden="true" />{label ?? s.label}</span>;
};

export const Tag = ({ glass, className, ...p }: HTMLAttributes<HTMLSpanElement> & { glass?: boolean }) => <span className={cx('tag', glass && 'glass', className)} {...p} />;
export const Kbd = (p: HTMLAttributes<HTMLElement>) => <kbd className="kbd" {...p} />;
export const StepNum = ({ n }: { n: number }) => <span className="step-num" aria-hidden="true">{String(n).padStart(2, '0')}</span>;
export const Count = ({ n, label }: { n: number; label: string }) => n > 0 ? <span className="count pop" key={n} aria-label={`${n} ${label}`}>{n}</span> : null;

/* ── Surfaces ──────────────────────────────────────── */
type CardTone = 'warm' | 'blush' | 'lilac' | 'night' | 'brand';
export const Card = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { tone?: CardTone; hover?: boolean; tight?: boolean; flush?: boolean; as?: 'div' | 'article' | 'section' | 'li' }>(
  function Card({ tone, hover, tight, flush, as: As = 'div', className, ...p }, ref) {
    const Tag = As as 'div';
    return <Tag ref={ref} className={cx('card', tone, hover && 'hover', tight && 'tight', flush && 'flush', className)} {...p} />;
  });
export const Hatch = ({ className, ...p }: HTMLAttributes<HTMLDivElement>) => <div className={cx('hatch', className)} aria-hidden="true" {...p} />;
export const IconDot = ({ night, children }: { night?: boolean; children: ReactNode }) => <span className={cx('icon-dot', night && 'night')} aria-hidden="true">{children}</span>;

export const Meter = ({ value, label }: { value: number; label: string }) => (
  <div className="meter" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(value)} aria-label={label}>
    <i style={{ ['--value' as string]: `${Math.min(100, value)}%` }} />
  </div>
);
export const Skeleton = ({ w = '100%', h = 12 }: { w?: number | string; h?: number }) => <span className="skeleton" style={{ display: 'block', width: w, height: h }} aria-hidden="true" />;
export const Avatar = ({ name }: { name: string }) => <span className="avatar" aria-hidden="true">{name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase()}</span>;
export const ProgressDots = ({ count, active, label }: { count: number; active: number; label?: string }) => (
  <span className="progress-dots" role="img" aria-label={label ?? `Step ${active + 1} of ${count}`}>
    {Array.from({ length: count }, (_, i) => <i key={i} className={i === active ? 'on' : ''} />)}
  </span>
);
export const Waveform = ({ bars = 18, idle }: { bars?: number; idle?: boolean }) => (
  <span className={cx('waveform', idle && 'idle')} aria-hidden="true">
    {Array.from({ length: bars }, (_, i) => <i key={i} style={{ animationDelay: `${(i * 73) % 600}ms` }} />)}
  </span>
);
export const Typing = () => <span className="typing" role="img" aria-label="Typing"><i /><i /><i /></span>;

export const Empty = ({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="empty">{icon}<p className="h4">{title}</p>{children && <p className="caption" style={{ maxWidth: '42ch' }}>{children}</p>}{action}</div>
);
