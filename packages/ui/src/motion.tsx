import { useEffect, useRef, useState, type ReactNode } from 'react';
import { MotionConfig, animate, motion, useInView, useReducedMotion, type Variants } from 'motion/react';

/** Wrap each app once: every Motion animation follows the user's reduced-motion setting. */
export const MotionProvider = ({ children }: { children: ReactNode }) => <MotionConfig reducedMotion="user" transition={{ type: 'spring', stiffness: 260, damping: 30 }}>{children}</MotionConfig>;

export const EASE = [0.2, 0.8, 0.2, 1] as const;

/** Fades and lifts its children in when they scroll into view (once). */
export function Reveal({ children, delay = 0, y = 24, className, as = 'div' }: { children: ReactNode; delay?: number; y?: number; className?: string; as?: 'div' | 'section' | 'li' | 'span' }) {
  const M = motion[as];
  return (
    <M className={className} initial={{ opacity: 0, y }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true, margin: '-60px' }} transition={{ duration: 0.8, ease: EASE, delay }}>
      {children}
    </M>
  );
}

const staggerParent: Variants = { hidden: {}, show: { transition: { staggerChildren: 0.08, delayChildren: 0.05 } } };
const staggerChild: Variants = { hidden: { opacity: 0, y: 18 }, show: { opacity: 1, y: 0, transition: { duration: 0.7, ease: EASE } } };
/** Children marked with <StaggerItem> appear one after another. */
export function Stagger({ children, className, as = 'div', inView = true }: { children: ReactNode; className?: string; as?: 'div' | 'ul' | 'ol'; inView?: boolean }) {
  const M = motion[as];
  return inView
    ? <M className={className} variants={staggerParent} initial="hidden" whileInView="show" viewport={{ once: true, margin: '-60px' }}>{children}</M>
    : <M className={className} variants={staggerParent} initial="hidden" animate="show">{children}</M>;
}
export function StaggerItem({ children, className, as = 'div' }: { children: ReactNode; className?: string; as?: 'div' | 'li' }) {
  const M = motion[as];
  return <M className={className} variants={staggerChild}>{children}</M>;
}

/** Counts up to a number when visible. The final value is always in the DOM for screen readers. */
export function CountUp({ to, decimals = 0, prefix = '', suffix = '', duration = 1.6 }: { to: number; decimals?: number; prefix?: string; suffix?: string; duration?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true });
  const reduce = useReducedMotion();
  const final = `${prefix}${to.toFixed(decimals)}${suffix}`;
  const [shown, setShown] = useState(reduce ? final : `${prefix}${(0).toFixed(decimals)}${suffix}`);
  useEffect(() => {
    if (!inView || reduce) { if (reduce) setShown(final); return; }
    const c = animate(0, to, { duration, ease: EASE, onUpdate: (v) => setShown(`${prefix}${v.toFixed(decimals)}${suffix}`) });
    return () => c.stop();
  }, [inView, reduce, to, decimals, prefix, suffix, duration, final]);
  return <span ref={ref}><span aria-hidden="true">{shown}</span><span className="sr-only">{final}</span></span>;
}

/** Splits a headline into words that rise in one after another. */
export function SplitWords({ text, className, delay = 0 }: { text: string; className?: string; delay?: number }) {
  const words = text.split(' ');
  return (
    <span className={className}>
      <span className="sr-only">{text}</span>
      {words.map((w, i) => (
        <span key={i} aria-hidden="true" style={{ display: 'inline-block', overflow: 'hidden', verticalAlign: 'top', paddingBottom: '0.08em' }}>
          <motion.span style={{ display: 'inline-block' }} initial={{ y: '105%' }} animate={{ y: 0 }} transition={{ duration: 0.7, ease: EASE, delay: delay + i * 0.045 }}>
            {w}{i < words.length - 1 ? '\u00a0' : ''}
          </motion.span>
        </span>
      ))}
    </span>
  );
}

/** Subtle pointer-follow tilt for hero cards. Disabled for reduced motion and touch. */
export function Tilt({ children, className, max = 6 }: { children: ReactNode; className?: string; max?: number }) {
  const reduce = useReducedMotion();
  const [r, setR] = useState({ x: 0, y: 0 });
  return (
    <motion.div className={className} style={{ transformPerspective: 900 }} animate={{ rotateX: r.x, rotateY: r.y }} transition={{ type: 'spring', stiffness: 150, damping: 18 }}
      onPointerMove={(e) => { if (reduce || e.pointerType !== 'mouse') return; const b = e.currentTarget.getBoundingClientRect(); setR({ x: -((e.clientY - b.top) / b.height - 0.5) * max, y: ((e.clientX - b.left) / b.width - 0.5) * max }); }}
      onPointerLeave={() => setR({ x: 0, y: 0 })}>
      {children}
    </motion.div>
  );
}

export { motion, AnimatePresence, useReducedMotion, useScroll, useTransform, useInView, LayoutGroup } from 'motion/react';
