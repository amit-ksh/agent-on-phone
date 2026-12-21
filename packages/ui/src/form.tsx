import { cloneElement, forwardRef, isValidElement, useId, type InputHTMLAttributes, type ReactElement, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { Switch as RSwitch, ToggleGroup, Tabs as RTabs } from 'radix-ui';
import { AlertCircle } from 'lucide-react';
import { cx } from './primitives.tsx';

/** Wires label, hint and error to the control with ids, so screen readers announce all three. */
export function Field({ label, hint, error, children }: { label: string; hint?: ReactNode; error?: string; children: ReactElement<Record<string, unknown>> }) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const errId = error ? `${id}-err` : undefined;
  const control = isValidElement(children)
    ? cloneElement(children, { id, 'aria-describedby': [hintId, errId].filter(Boolean).join(' ') || undefined, 'aria-invalid': error ? true : undefined })
    : children;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {control}
      {hint && !error && <span className="hint" id={hintId}>{hint}</span>}
      {error && <span className="error" id={errId} role="alert"><AlertCircle size={13} aria-hidden="true" />{error}</span>}
    </div>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cx('input', className)} {...p} />;
});
export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cx('textarea', className)} {...p} />;
});
/** Native select: best keyboard and screen-reader support on every platform, including mobile pickers. */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, ...p }, ref) {
  return <select ref={ref} className={cx('select', className)} {...p} />;
});

export function Checkbox({ label, ...p }: InputHTMLAttributes<HTMLInputElement> & { label: ReactNode }) {
  return <label className="checkbox"><input type="checkbox" {...p} />{label}</label>;
}

/** Radix switch: Space/Enter toggles, role=switch, labelled by its visible text. */
export function Switch({ label, description, checked, onCheckedChange, disabled }: { label: string; description?: string; checked: boolean; onCheckedChange: (v: boolean) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="row-between" style={{ alignItems: 'flex-start' }}>
      <div style={{ display: 'grid', gap: 2 }}>
        <label htmlFor={id} className="label" style={{ fontSize: 14 }}>{label}</label>
        {description && <span className="caption" id={`${id}-d`}>{description}</span>}
      </div>
      <RSwitch.Root id={id} className="switch" checked={checked} onCheckedChange={onCheckedChange} disabled={disabled} aria-describedby={description ? `${id}-d` : undefined} />
    </div>
  );
}

/** Single-choice segmented control. Arrow keys move, Space/Enter selects. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: Array<{ value: T; label: string }>; label: string }) {
  return (
    <ToggleGroup.Root type="single" className="segmented" value={value} onValueChange={(v) => v && onChange(v as T)} aria-label={label}>
      {options.map((o) => <ToggleGroup.Item key={o.value} value={o.value}>{o.label}</ToggleGroup.Item>)}
    </ToggleGroup.Root>
  );
}

/** Tabs: arrow keys switch tabs, Tab moves into the panel. */
export function Tabs({ value, onChange, items, label, children }: { value: string; onChange: (v: string) => void; items: Array<{ value: string; label: string }>; label: string; children?: ReactNode }) {
  return (
    <RTabs.Root value={value} onValueChange={onChange}>
      <RTabs.List className="tabs" aria-label={label}>
        {items.map((i) => <RTabs.Trigger key={i.value} value={i.value}>{i.label}</RTabs.Trigger>)}
      </RTabs.List>
      {children}
    </RTabs.Root>
  );
}
export const TabPanel = ({ value, children }: { value: string; children: ReactNode }) => <RTabs.Content value={value} style={{ outline: 'none' }}>{children}</RTabs.Content>;
