import { useId } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { cx } from './primitives.tsx';

/*
 * Agent-O-Phone's mark: a spinning black hole, drawn the way bent light shows one. A small dark horizon with a thin photon ring,
 * a wide flat accretion disk crossing in front of it, and the far side of the disk lensed up and over the top.
 * Everything an agent wants to do spirals into one point: your yes.
 * Geometry on a 64-unit grid, disk tilted -10° around the centre.
 */
export const MARK = {
  core: 11.5,
  tilt: -10,
  // Disk: band between two ellipses (evenodd), split into far (top) and near (bottom) halves by clip rects.
  disk: 'M2 32a30 6.5 0 1 0 60 0a30 6.5 0 1 0 -60 0ZM17 32a15 3 0 1 0 30 0a15 3 0 1 0 -30 0Z',
  lens: 'M13.5 32A18.5 18.5 0 0 1 50.5 32L45.6 32A13.6 13.6 0 0 0 18.4 32Z',
  lensLow: 'M20 34.5A12.6 12.6 0 0 0 44 34.5',
  streaks: { rx: 22.5, ry: 4.6 },
  check: 'M26.8 28.2l3.6 3.6L37.4 24.4',
} as const;

type MarkTone = 'brand' | 'mono' | 'white';
export interface LogoMarkProps {
  /** px, or a CSS length such as '100%' to fill the parent. */
  size?: number | string;
  tone?: MarkTone;
  /** loading: light streaks orbit the hole. done: a check forms in the core. */
  state?: 'idle' | 'loading' | 'done';
  /** Soft glow around the disk (hero, splash). */
  glow?: boolean;
  className?: string;
  title?: string;
}

export function LogoMark({ size = 32, tone = 'brand', state = 'idle', glow, className, title }: LogoMarkProps) {
  const id = useId().replace(/:/g, '');
  const brand = tone === 'brand';
  const light = brand ? `url(#${id}-d)` : tone === 'mono' ? 'var(--ink)' : 'var(--surface)';
  const lens = brand ? `url(#${id}-l)` : light;
  const core = tone === 'mono' ? 'var(--paper)' : 'var(--night)';
  const ring = brand ? 'var(--peach)' : light;
  const mark = tone === 'mono' ? 'var(--ink)' : 'var(--surface)';
  const half = (top: boolean) => <rect x="-4" y={top ? -4 : 32} width="72" height="36" />;
  return (
    <svg className={cx('logomark', `is-${state}`, className)} width={size} height={size} viewBox="0 0 64 64"
      role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false">
      <defs>
        <clipPath id={`${id}-far`}>{half(true)}</clipPath>
        <clipPath id={`${id}-near`}>{half(false)}</clipPath>
        {brand && <>
          <linearGradient id={`${id}-d`} x1="2" y1="32" x2="62" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0" style={{ stopColor: 'var(--violet)' }} />
            <stop offset="0.3" style={{ stopColor: 'var(--magenta)' }} />
            <stop offset="0.62" style={{ stopColor: 'var(--orange)' }} />
            <stop offset="1" style={{ stopColor: 'var(--peach)' }} />
          </linearGradient>
          <linearGradient id={`${id}-l`} x1="13" y1="14" x2="51" y2="32" gradientUnits="userSpaceOnUse">
            <stop offset="0" style={{ stopColor: 'var(--magenta)' }} />
            <stop offset="0.6" style={{ stopColor: 'var(--orange)' }} />
            <stop offset="1" style={{ stopColor: 'var(--peach)' }} />
          </linearGradient>
          <filter id={`${id}-g`} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="3" /></filter>
        </>}
      </defs>
      <g transform={`rotate(${MARK.tilt} 32 32)`}>
        {brand && glow && <g filter={`url(#${id}-g)`} opacity="0.6"><path d={MARK.disk} fillRule="evenodd" style={{ fill: light }} /><path d={MARK.lens} style={{ fill: lens }} /></g>}
        {/* far side: the lensed arc over the top, then the back half of the disk */}
        <path className="lm-lens" d={MARK.lens} style={{ fill: lens }} />
        <path d={MARK.disk} fillRule="evenodd" clipPath={`url(#${id}-far)`} style={{ fill: light, opacity: brand ? 0.75 : 1 }} />
        <ellipse className="lm-streak" cx="32" cy="32" rx={MARK.streaks.rx} ry={MARK.streaks.ry} fill="none" clipPath={`url(#${id}-far)`} style={{ stroke: mark }} strokeWidth="0.9" strokeLinecap="round" />
        {/* the horizon and its photon ring */}
        <circle className="lm-core" cx="32" cy="32" r={MARK.core} style={{ fill: core, stroke: ring }} strokeWidth="1.3" />
        <path d={MARK.lensLow} fill="none" style={{ stroke: lens, opacity: 0.8 }} strokeWidth="1.2" strokeLinecap="round" />
        {/* near side of the disk crosses in front */}
        <path d={MARK.disk} fillRule="evenodd" clipPath={`url(#${id}-near)`} style={{ fill: light }} />
        <ellipse className="lm-streak" cx="32" cy="32" rx={MARK.streaks.rx} ry={MARK.streaks.ry} fill="none" clipPath={`url(#${id}-near)`} style={{ stroke: mark }} strokeWidth="0.9" strokeLinecap="round" />
      </g>
      <AnimatePresence initial={false}>
        {state === 'done' && (
          <motion.path key="check" d={MARK.check} fill="none" style={{ stroke: mark }} strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round"
            initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.5, ease: [0.2, 0.8, 0.2, 1] }} />
        )}
      </AnimatePresence>
    </svg>
  );
}

/**
 * Decorative or status use of the mark at fixed sizes (replaces the old gradient orb).
 * live/spin: light streaks orbit, for anything in progress.
 */
export const Orb = ({ size, live, spin, className, tone = 'brand' }: { size?: 'xs' | 'sm' | 'lg' | 'xl'; live?: boolean; spin?: boolean; className?: string; tone?: MarkTone }) => (
  <span className={cx('orb', size, className)} aria-hidden="true">
    <LogoMark size="100%" tone={tone} state={live || spin ? 'loading' : 'idle'} glow={size === 'lg' || size === 'xl'} />
  </span>
);

/** Wordmark lockups. `stacked` for splash screens and stores. */
export function Logo({ onBrand, label = 'Agent-O-Phone', size = 28, layout = 'row' }: { onBrand?: boolean; label?: string; size?: number; layout?: 'row' | 'stacked' }) {
  return (
    <span className={cx('logo', onBrand && 'on-brand', layout === 'stacked' && 'stacked')} style={{ ['--logo-size' as string]: `${size}px` }}>
      <LogoMark size={Math.round(size * 1.3)} tone={onBrand ? 'white' : 'brand'} />
      <span className="logo-word">{label}</span>
    </span>
  );
}

/** Loading indicator built from the mark. Announces its label to screen readers. */
export function Loader({ size = 48, label = 'Loading', done, showLabel }: { size?: number; label?: string; done?: boolean; showLabel?: boolean }) {
  return (
    <span className="loader" role="status" aria-live="polite">
      <LogoMark size={size} state={done ? 'done' : 'loading'} glow={size >= 48} />
      {showLabel ? <span className="caption">{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}

/** Full-screen splash for first load. */
export const BootLoader = ({ label = 'Getting things ready…' }: { label?: string }) => (
  <div className="boot"><Loader size={96} label={label} showLabel /></div>
);
