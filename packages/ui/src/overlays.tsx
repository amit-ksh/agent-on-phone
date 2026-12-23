import { useEffect, type ReactNode } from 'react';
import { Dialog as RDialog, DropdownMenu, Tooltip as RTooltip, Accordion as RAccordion, Popover as RPopover } from 'radix-ui';
import { Command } from 'cmdk';
import { Toaster as Sonner, toast } from 'sonner';
import { Plus, X } from 'lucide-react';
import { Button, cx } from './primitives.tsx';

/* ── Dialog & sheet ─────────────────────────────────
 * Radix traps focus, restores it on close, closes on Esc, and labels the dialog with its title. */
export function Dialog({ open, onOpenChange, trigger, title, description, children, actions, wide }: {
  open?: boolean; onOpenChange?: (o: boolean) => void; trigger?: ReactNode; title: string; description?: ReactNode; children?: ReactNode; actions?: ReactNode; wide?: boolean;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <RDialog.Trigger asChild>{trigger}</RDialog.Trigger>}
      <RDialog.Portal>
        <RDialog.Overlay className="overlay" />
        <RDialog.Content className={cx('dialog', wide && 'wide')}>
          <RDialog.Title className="h3">{title}</RDialog.Title>
          {description ? <RDialog.Description className="caption" style={{ fontSize: 14 }}>{description}</RDialog.Description> : <RDialog.Description className="sr-only">{title}</RDialog.Description>}
          {children}
          {actions && <div className="actions">{actions}</div>}
          <RDialog.Close asChild><Button variant="ghost" icon size="sm" className="close" aria-label="Close"><X /></Button></RDialog.Close>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}
export const DialogClose = RDialog.Close;

export function Sheet({ open, onOpenChange, side = 'right', title, children, trigger }: {
  open?: boolean; onOpenChange?: (o: boolean) => void; side?: 'right' | 'bottom'; title: string; children: ReactNode; trigger?: ReactNode;
}) {
  return (
    <RDialog.Root open={open} onOpenChange={onOpenChange}>
      {trigger && <RDialog.Trigger asChild>{trigger}</RDialog.Trigger>}
      <RDialog.Portal>
        <RDialog.Overlay className="overlay" />
        <RDialog.Content className={cx('sheet', side)}>
          <div className="row-between" style={{ padding: 'var(--s-4) var(--s-5)', borderBottom: '1px solid var(--line)' }}>
            <RDialog.Title className="h4">{title}</RDialog.Title>
            <RDialog.Close asChild><Button variant="ghost" icon size="sm" aria-label="Close"><X /></Button></RDialog.Close>
          </div>
          <RDialog.Description className="sr-only">{title}</RDialog.Description>
          <div style={{ padding: 'var(--s-5)', display: 'grid', gap: 'var(--s-4)' }}>{children}</div>
        </RDialog.Content>
      </RDialog.Portal>
    </RDialog.Root>
  );
}

/* ── Menu ───────────────────────────────────────────
 * Arrow keys move, typeahead jumps, Enter selects, Esc closes and returns focus. */
export interface MenuEntry { label: string; icon?: ReactNode; onSelect?: () => void; danger?: boolean; disabled?: boolean; shortcut?: string; separator?: boolean }
export function Menu({ trigger, items, label, align = 'end' }: { trigger: ReactNode; items: MenuEntry[]; label?: string; align?: 'start' | 'end' }) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>{trigger}</DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="menu" align={align} sideOffset={6} aria-label={label}>
          {items.map((it, i) => it.separator
            ? <DropdownMenu.Separator key={i} className="menu-sep" />
            : <DropdownMenu.Item key={i} className={cx('menu-item', it.danger && 'danger')} disabled={it.disabled} onSelect={it.onSelect}>
                {it.icon}{it.label}{it.shortcut && <span className="kbd">{it.shortcut}</span>}
              </DropdownMenu.Item>)}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/* ── Tooltip & popover ─────────────────────────────── */
export const TooltipProvider = ({ children }: { children: ReactNode }) => <RTooltip.Provider delayDuration={300}>{children}</RTooltip.Provider>;
export function Tooltip({ content, children, side = 'top' }: { content: ReactNode; children: ReactNode; side?: 'top' | 'bottom' | 'left' | 'right' }) {
  return (
    <RTooltip.Root>
      <RTooltip.Trigger asChild>{children}</RTooltip.Trigger>
      <RTooltip.Portal><RTooltip.Content className="tooltip" side={side} sideOffset={6}>{content}</RTooltip.Content></RTooltip.Portal>
    </RTooltip.Root>
  );
}
export function Popover({ trigger, children, label }: { trigger: ReactNode; children: ReactNode; label: string }) {
  return (
    <RPopover.Root>
      <RPopover.Trigger asChild>{trigger}</RPopover.Trigger>
      <RPopover.Portal><RPopover.Content className="popover" sideOffset={8} aria-label={label}>{children}</RPopover.Content></RPopover.Portal>
    </RPopover.Root>
  );
}

/* ── Accordion (FAQ) ───────────────────────────────── */
export function Accordion({ items }: { items: Array<{ q: string; a: ReactNode }> }) {
  return (
    <RAccordion.Root type="single" collapsible className="accordion">
      {items.map((it, i) => (
        <RAccordion.Item key={i} value={`i${i}`} className="accordion-item">
          <RAccordion.Header asChild><h3 style={{ margin: 0 }}>
            <RAccordion.Trigger className="accordion-trigger">{it.q}<Plus aria-hidden="true" /></RAccordion.Trigger>
          </h3></RAccordion.Header>
          <RAccordion.Content className="accordion-content"><div>{it.a}</div></RAccordion.Content>
        </RAccordion.Item>
      ))}
    </RAccordion.Root>
  );
}

/* ── Command palette (⌘K / Ctrl+K) ─────────────────── */
export interface CommandEntry { id: string; label: string; group: string; icon?: ReactNode; keywords?: string[]; shortcut?: string; run: () => void }
export function CommandPalette({ open, onOpenChange, commands, placeholder = 'Type a command or search…' }: { open: boolean; onOpenChange: (o: boolean) => void; commands: CommandEntry[]; placeholder?: string }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); onOpenChange(!open); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);
  const groups = [...new Set(commands.map((c) => c.group))];
  return (
    <Command.Dialog open={open} onOpenChange={onOpenChange} label="Command menu" overlayClassName="overlay" contentClassName="cmdk">
      <Command.Input placeholder={placeholder} />
      <Command.List>
        <Command.Empty>No results.</Command.Empty>
        {groups.map((g) => (
          <Command.Group key={g} heading={g}>
            {commands.filter((c) => c.group === g).map((c) => (
              <Command.Item key={c.id} value={`${c.label} ${c.keywords?.join(' ') ?? ''}`} onSelect={() => { onOpenChange(false); c.run(); }}>
                {c.icon}{c.label}{c.shortcut && <span className="kbd" style={{ marginLeft: 'auto' }}>{c.shortcut}</span>}
              </Command.Item>
            ))}
          </Command.Group>
        ))}
      </Command.List>
      <div className="foot" aria-hidden="true"><span><span className="kbd">↑</span> <span className="kbd">↓</span> move</span><span><span className="kbd">↵</span> open</span><span><span className="kbd">esc</span> close</span></div>
    </Command.Dialog>
  );
}

/* ── Toasts ─────────────────────────────────────────── */
export const Toaster = () => <Sonner position="bottom-center" closeButton toastOptions={{ duration: 3200 }} />;
export { toast };
