import { useEffect, useState, type ReactNode } from 'react';
import {
  Accordion, ApprovalCard, AppTile, Avatar, Badge, BarsChart, Button, CallScene, Card, Checkbox, CommandPalette, Composer, CountUp, Dialog, DialogClose,
  BootLoader, Empty, Field, Hatch, IconDot, Input, Kbd, Loader, Logo, LogoMark, Menu, Meter, Orb, Popover, ProgressDots, Reveal, Segmented, Select, Sheet, Skeleton, SplitWords,
  Stagger, StaggerItem, Status, StepNum, Switch, Tabs, TabPanel, Tag, Textarea, TierBadge, Timeline, Tooltip, Typing, Waveform, toast,
} from '@pah/ui';
import { PhoneInput } from '@pah/ui/phone';
import {
  Activity, Bell, Calendar, Check, CheckCircle2, Copy, Home, Inbox, KeyRound, LayoutGrid, Mail, MoreHorizontal, Pause, Phone, PhoneCall,
  Plug, Plus, Settings, ShieldCheck, Sparkles, Trash2, User, XCircle, Zap,
} from 'lucide-react';

const SECTIONS = [
  ['principles', 'Principles'], ['brand', 'Logo & loader'], ['colour', 'Colour'], ['gradients', 'Gradients'], ['type', 'Typography'], ['shape', 'Space, radius, depth'],
  ['motion', 'Motion'], ['buttons', 'Buttons'], ['badges', 'Badges & status'], ['forms', 'Forms'], ['surfaces', 'Cards & surfaces'],
  ['overlays', 'Overlays'], ['product', 'Product patterns'], ['nav', 'Navigation'], ['a11y', 'Keyboard & access'],
] as const;

const COLOURS: Array<[string, string[]]> = [
  ['Neutrals', ['paper', 'paper-2', 'surface', 'line', 'line-strong', 'ink', 'ink-2', 'ink-3', 'ink-4']],
  ['Night', ['night', 'night-2', 'night-line', 'on-night', 'on-night-2']],
  ['Brand', ['violet', 'violet-soft', 'magenta', 'pink', 'coral', 'orange', 'ember', 'rose', 'peach', 'blush', 'lilac']],
  ['Status', ['ok', 'ok-bg', 'warn', 'warn-bg', 'danger', 'danger-bg', 'info', 'info-bg']],
];
const GRADIENTS = ['grad-hero', 'grad-brand', 'grad-cta', 'grad-number', 'grad-band', 'grad-warm', 'grad-blush', 'grad-lilac'];

function Swatch({ name }: { name: string }) {
  const [hex, setHex] = useState('');
  useEffect(() => { setHex(getComputedStyle(document.documentElement).getPropertyValue(`--${name}`).trim()); }, [name]);
  const copy = () => { void navigator.clipboard?.writeText(`var(--${name})`); toast(`Copied var(--${name})`); };
  return (
    <button className="swatch" onClick={copy} aria-label={`Copy token ${name}, ${hex}`}>
      <span className="chip" style={{ background: `var(--${name})` }} />
      <span className="name">--{name}</span>
      <span className="hex mono">{hex}</span>
    </button>
  );
}

function Section({ id, title, lead, children }: { id: string; title: string; lead?: string; children: ReactNode }) {
  return (
    <section id={id} className="ds-section" aria-labelledby={`${id}-h`}>
      <Reveal>
        <h2 className="h2" id={`${id}-h`}>{title}</h2>
        {lead && <p className="lede" style={{ marginTop: 10 }}>{lead}</p>}
      </Reveal>
      <div className="ds-body">{children}</div>
    </section>
  );
}
const Spec = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="spec"><div className="spec-label">{label}</div><div className="spec-demo">{children}</div></div>
);

export function DesignSystem() {
  const [cmd, setCmd] = useState(false);
  const [sw, setSw] = useState(true);
  const [sw2, setSw2] = useState(false);
  const [seg, setSeg] = useState<'cautious' | 'balanced' | 'custom'>('balanced');
  const [tab, setTab] = useState('waiting');
  const [loading, setLoading] = useState(false);
  const [step, setStep] = useState(1);
  const [done, setDone] = useState(false);
  const [boot, setBoot] = useState(false);
  const [items, setItems] = useState([
    { id: '3', icon: <CheckCircle2 />, tone: 'ok' as const, what: 'Email to Priya sent', detail: 'Approved by voice · edited 1 field', when: '2m' },
    { id: '2', icon: <PhoneCall />, tone: 'live' as const, what: 'Called you about Q3 report email', when: '4m' },
    { id: '1', icon: <Sparkles />, what: 'Research agent drafted an email', when: '5m' },
  ]);
  const addEvent = () => setItems((p) => [{ id: String(Date.now()), icon: <Zap />, tone: 'ok' as const, what: 'New: GitHub issue #482 opened', detail: 'Medium risk · approved', when: 'now' }, ...p].slice(0, 5));

  return (
    <div className="ds">
      <a href="#main" className="skip-link">Skip to content</a>
      <aside className="ds-nav" aria-label="Sections">
        <Logo />
        <p className="caption" style={{ margin: '6px 0 18px' }}>Design system · v0.1</p>
        <nav><ul>{SECTIONS.map(([id, t]) => <li key={id}><a href={`#${id}`}>{t}</a></li>)}</ul></nav>
        <Button size="sm" variant="secondary" onClick={() => setCmd(true)} style={{ marginTop: 18 }}>Search <Kbd>Ctrl K</Kbd></Button>
      </aside>

      <main id="main" className="ds-main">
        {/* Cover */}
        <header className="card brand ds-cover">
          <div className="ds-cover-orb anim-float"><Orb size="xl" spin /></div>
          <Tag glass>Design system</Tag>
          <h1 className="display" style={{ color: 'var(--on-brand)', maxWidth: '11ch' }}><SplitWords text="Calm until it matters." /></h1>
          <p style={{ maxWidth: '48ch', fontSize: 17, opacity: 0.92 }}>Tokens, components and patterns for kerr: the landing page, the web dashboard and the mobile app all draw from this one package, <code className="mono">@pah/ui</code>.</p>
          <div className="row">
            <Button variant="glass" pill arrow asChild><a href="/">See the landing page</a></Button>
            <Button variant="glass" pill asChild><a href="/app">Open the dashboard</a></Button>
          </div>
        </header>

        <Section id="principles" title="Principles">
          <Stagger className="grid" >
            {[
              ['01', 'Calm by default', 'White space, hairlines and light type. Most screens are quiet so the important moment stands out.'],
              ['02', 'Gradient means a moment', 'The violet → orange gradient marks calls, approvals and primary actions. Never decoration on routine content.'],
              ['03', 'Words before colour', 'Risk and status always carry text and an icon. Colour only reinforces.'],
              ['04', 'Every action by keyboard', 'Built on Radix primitives: focus is trapped and restored, arrow keys move, Esc closes, ⌘K finds anything.'],
            ].map(([n, t, d]) => (
              <StaggerItem key={n}><Card className="step" hover><span className="step-num">{n}</span><h3 className="h3">{t}</h3><p className="caption">{d}</p></Card></StaggerItem>
            ))}
          </Stagger>
        </Section>

        <Section id="brand" title="Logo & loader" lead="kerr is named after the Kerr black hole: a spinning black hole where space and time twist into one point. The mark draws it the way bent light shows one: a small dark horizon with a thin bright ring, a wide disk of light crossing in front, and the far side of the disk bent up over the top. Every agent, app and action spirals into one point: your yes. While loading, streaks of light orbit the hole; when done, a check forms in the core.">
          <div className="brand-grid">
            <Card className="brand-hero"><Logo size={48} /></Card>
            <div className="card brand brand-hero"><Logo size={48} onBrand /></div>
            <Card tone="night" className="brand-hero"><Logo size={48} onBrand /></Card>
          </div>
          <div className="grid" style={{ ['--min' as string]: '220px' }}>
            <Card className="stack" style={{ justifyItems: 'center' }}><Spec label="Stacked (splash, app store)"><Logo size={56} layout="stacked" /></Spec></Card>
            <Card className="stack"><Spec label="Mark: brand, mono, on colour"><div className="row" style={{ ['--gap' as string]: '16px' }}><LogoMark size={56} /><LogoMark size={56} tone="mono" /><span className="card brand" style={{ padding: 8, borderRadius: 16 }}><LogoMark size={40} tone="white" /></span></div></Spec></Card>
            <Card className="stack"><Spec label="Sizes 16 · 20 · 24 · 32 · 48 · 64"><div className="row" style={{ alignItems: 'flex-end', ['--gap' as string]: '14px' }}>{[16, 20, 24, 32, 48, 64].map((n) => <LogoMark key={n} size={n} />)}</div></Spec></Card>
            <Card className="stack"><Spec label="App icon (maskable)"><div className="row" style={{ ['--gap' as string]: '14px' }}><img src="/icon-192.png" width={64} height={64} alt="App icon" style={{ borderRadius: 16, boxShadow: 'var(--shadow-2)' }} /><img src="/orb.svg" width={32} height={32} alt="Favicon" /></div></Spec></Card>
          </div>
          <div className="grid" style={{ ['--min' as string]: '260px' }}>
            <Card className="stack loader-demo">
              <Spec label={done ? 'Loader · done' : 'Loader · loading'}><Loader size={72} done={done} label={done ? 'Done' : 'Loading your approvals'} showLabel /></Spec>
              <div className="row"><Button size="sm" onClick={() => setDone((d) => !d)}>{done ? 'Load again' : 'Finish loading'}</Button><Button size="sm" variant="ghost" onClick={() => { setBoot(true); setTimeout(() => setBoot(false), 2600); }}>Show splash</Button></div>
            </Card>
            <Card className="stack"><Spec label="Inline sizes"><div className="row" style={{ ['--gap' as string]: '20px' }}><Loader size={20} /><Loader size={32} /><Loader size={48} /></div></Spec>
              <Spec label="In context"><span className="row small" style={{ color: 'var(--ink)' }}><Loader size={20} label="Connecting Slack" /> Connecting Slack…</span></Spec></Card>
            <Card className="stack"><Spec label="Rules"><ul className="square-list">
              <li>Keep clear space of half the mark around it</li><li>Use the white mark on gradients and night cards</li><li>Keep the disk's tilt and the warm side on the right</li><li>The loader announces its label to screen readers; reduced motion shows it still</li>
            </ul></Spec></Card>
          </div>
          {boot && <BootLoader />}
        </Section>

        <Section id="colour" title="Colour" lead="Warm white paper, near-black ink with a violet tint, and a single brand gradient. Click a swatch to copy its token.">
          {COLOURS.map(([group, names]) => (
            <div key={group} className="stack" style={{ ['--gap' as string]: '10px' }}>
              <h3 className="h4">{group}</h3>
              <div className="swatches">{names.map((n) => <Swatch key={n} name={n} />)}</div>
            </div>
          ))}
          <Card tone="warm" tight><p className="small" style={{ color: 'var(--ink)' }}>Contrast (WCAG AA): body text <b>ink-2</b> is 8.3:1 on paper, captions <b>ink-3</b> 5.2:1, status colours 5.3:1+ on their tints, white on the CTA gradient 4.5:1+. White text on hero gradients is large display type only.</p></Card>
        </Section>

        <Section id="gradients" title="Gradients">
          <div className="grid" style={{ ['--min' as string]: '200px' }}>
            {GRADIENTS.map((g) => (
              <div key={g} className="grad-tile"><span style={{ background: `var(--${g})` }} /><span className="mono small">--{g}</span></div>
            ))}
          </div>
          <div className="card night" style={{ display: 'grid', gap: 8 }}>
            <span className="caption" style={{ color: 'var(--on-night-2)' }}>Gradient numbers</span>
            <span className="mega grad-text num">+17%</span>
          </div>
        </Section>

        <Section id="type" title="Typography" lead="Archivo, a variable font with a width axis. Headings run wide (125%) and light; body text stays at normal width for reading.">
          <div className="type-scale">
            <Spec label="Display · 104/1.02 · wide 330"><p className="display">Your agents call you.</p></Spec>
            <Spec label="H1 · 60 · wide 350"><p className="h1">Approve it by voice</p></Spec>
            <Spec label="H2 · 40 · wide 350"><p className="h2">How it works</p></Spec>
            <Spec label="H3 · 22 · semi 420"><p className="h3">Understands context, instantly</p></Spec>
            <Spec label="H4 · 17 · semi 500"><p className="h4">Connected apps</p></Spec>
            <Spec label="Lede · 18/1.55"><p className="lede">Give a task, hang up, and get a call when it needs your yes.</p></Spec>
            <Spec label="Body · 15/1.55"><p>Nothing is sent, paid or deleted without your approval.</p></Spec>
            <Spec label="Caption · 13"><p className="caption">Expires in 10 minutes · receipt by SMS</p></Spec>
            <Spec label="Stat · wide 330 · slashed zero"><div className="stat left"><span className="value">0.6<sup>s</sup></span><span className="label">to place the call</span></div></Spec>
            <Spec label="Mono · hashes, codes"><p className="mono">sha256:9f2c…a41e</p></Spec>
            <Spec label="Fading tail (hero only)"><p className="h1">Phone <span className="fade-tail">a Human</span></p></Spec>
          </div>
        </Section>

        <Section id="shape" title="Space, radius, depth" lead="4px grid. Cards use 14px radius and hairlines; shadows appear on lift and overlays.">
          <div className="row" style={{ alignItems: 'flex-end', ['--gap' as string]: '14px' }}>
            {[1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24].map((n) => (
              <div key={n} style={{ display: 'grid', gap: 6, justifyItems: 'center' }}>
                <span style={{ width: `var(--s-${n})`, height: `var(--s-${n})`, background: 'var(--grad-lilac)', borderRadius: 3, boxShadow: 'inset 0 0 0 1px var(--violet-soft)' }} />
                <span className="caption mono">{n * 4}</span>
              </div>
            ))}
          </div>
          <div className="row" style={{ ['--gap' as string]: '14px' }}>
            {['xs', 'sm', 'md', 'lg', 'xl', 'pill'].map((r) => <div key={r} className="radius-demo" style={{ borderRadius: `var(--r-${r})` }}><span className="caption mono">r-{r}</span></div>)}
          </div>
          <div className="row" style={{ ['--gap' as string]: '18px' }}>
            {['shadow-1', 'shadow-2', 'shadow-3', 'shadow-glow'].map((s) => <div key={s} className="radius-demo" style={{ boxShadow: `var(--${s})`, border: 0 }}><span className="caption mono">{s}</span></div>)}
          </div>
        </Section>

        <Section id="motion" title="Motion" lead="Motion (Framer Motion) for everything. Things arrive with an out-curve, settle with a light spring, and loop only where something is live. Reduced-motion turns all of it off.">
          <div className="grid" style={{ ['--min' as string]: '260px' }}>
            <Card><Spec label="Count up on view"><div className="stat left"><span className="value num"><CountUp to={1284} /></span><span className="label">approvals this week</span></div></Spec></Card>
            <Card><Spec label="Live voice"><Waveform /></Spec><Spec label="Typing"><Typing /></Spec></Card>
            <Card><Spec label="Live status pulse"><div className="stack" style={{ ['--gap' as string]: '8px' }}><Status value="calling" /><Status value="running" /><Status value="approved" /></div></Spec></Card>
            <Card><Spec label="Hover: lift + arrow turn"><Button variant="primary" arrow>Get started</Button></Spec><Spec label="Press: scale 0.97"><Button>Press me</Button></Spec></Card>
            <Card><Spec label="New event slides in"><Button size="sm" onClick={addEvent}><Plus /> Add event</Button></Spec></Card>
            <Card><Spec label="Mark: idle and in progress"><div className="row" style={{ ['--gap' as string]: '24px' }}><Orb size="lg" spin /><span className="ring-pulse" style={{ borderRadius: '50%' }}><Orb size="lg" live /></span></div></Spec></Card>
          </div>
          <Card tight><Timeline label="Example activity" items={items} /></Card>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Token</th><th>Value</th><th>Use</th></tr></thead>
              <tbody>
                <tr><td className="mono">--t-fast</td><td>140ms</td><td>Press, hover colour</td></tr>
                <tr><td className="mono">--t-base</td><td>240ms</td><td>Switches, tabs, menus</td></tr>
                <tr><td className="mono">--t-slow</td><td>520ms</td><td>Dialogs, sheets, toasts</td></tr>
                <tr><td className="mono">--t-reveal</td><td>800ms</td><td>Scroll reveals, headlines</td></tr>
                <tr><td className="mono">--ease-out</td><td className="mono">0.2, 0.8, 0.2, 1</td><td>Default arrival</td></tr>
                <tr><td className="mono">--ease-spring</td><td className="mono">0.34, 1.56, 0.64, 1</td><td>Toggles, chips, counts</td></tr>
              </tbody>
            </table>
          </div>
        </Section>

        <Section id="buttons" title="Buttons" lead="One primary action per view. The arrow chip marks actions that take you somewhere.">
          <Spec label="Variants">
            <div className="row">
              <Button variant="primary" arrow>Try it free</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="dark">Dark</Button>
              <Button variant="danger"><Trash2 /> Disconnect</Button>
            </div>
          </Spec>
          <Spec label="On gradient">
            <div className="card brand row" style={{ padding: 20 }}>
              <Button variant="glass" pill arrow>Watch the demo</Button>
              <Button variant="secondary" pill>Get started</Button>
            </div>
          </Spec>
          <Spec label="Sizes, icon, loading, disabled">
            <div className="row">
              <Button size="sm" variant="primary">Small</Button>
              <Button variant="primary">Medium</Button>
              <Button size="lg" variant="primary" arrow>Large</Button>
              <Tooltip content="Call me now"><Button icon aria-label="Call me now"><Phone /></Button></Tooltip>
              <Button variant="primary" loading={loading} onClick={() => { setLoading(true); setTimeout(() => setLoading(false), 1500); }}>Save</Button>
              <Button disabled>Disabled</Button>
            </div>
          </Spec>
        </Section>

        <Section id="badges" title="Badges & status" lead="Risk tier is set by the server and always shows words plus a 1-3 bar icon.">
          <Spec label="Risk tier"><div className="row"><TierBadge tier="low" /><TierBadge tier="medium" /><TierBadge tier="high" /></div></Spec>
          <Spec label="Status"><div className="row" style={{ ['--gap' as string]: '18px' }}>{['pending', 'calling', 'approved', 'edited', 'cancelled', 'expired', 'failed', 'running'].map((s) => <Status key={s} value={s} />)}</div></Spec>
          <Spec label="Badges"><div className="row"><Badge>Default</Badge><Badge tone="ok"><Check /> Connected</Badge><Badge tone="warn">Trial</Badge><Badge tone="danger">Past due</Badge><Badge tone="info">Pro</Badge><Badge outline>Outline</Badge></div></Spec>
          <Spec label="Tags, keys, step numbers, counts"><div className="row"><Tag><ShieldCheck /> Approved by voice</Tag><Kbd>⌘</Kbd><Kbd>K</Kbd><StepNum n={1} /><StepNum n={2} /><span className="count">3</span><Avatar name="Sam Rivera" /></div></Spec>
        </Section>

        <Section id="forms" title="Forms" lead="Labels are always visible. Hints and errors are tied to the field, so screen readers read them.">
          <div className="grid" style={{ ['--min' as string]: '300px' }}>
            <Card className="stack">
              <Field label="Your name"><Input placeholder="Sam Rivera" /></Field>
              <Field label="Verified phone" hint="We only ever call this number for approvals."><PhoneInput defaultValue="+14155550134" onChange={() => {}} /></Field>
              <Field label="Work email" error="That doesn't look like an email address."><Input defaultValue="sam@" /></Field>
              <Field label="Reach me by"><Select defaultValue="sms"><option value="sms">SMS</option><option value="whatsapp">WhatsApp</option><option value="call">Call only</option></Select></Field>
              <Field label="Notes for the assistant"><Textarea placeholder="Never book flights before 9am." /></Field>
            </Card>
            <Card className="stack">
              <Switch label="Pause calls for 1 hour" description="Agents keep working; approvals wait." checked={sw} onCheckedChange={setSw} />
              <hr className="divider" />
              <Switch label="SMS only" description="Get approvals as texts instead of calls." checked={sw2} onCheckedChange={setSw2} />
              <hr className="divider" />
              <div className="stack" style={{ ['--gap' as string]: '8px' }}>
                <span className="label">Safety preset</span>
                <Segmented label="Safety preset" value={seg} onChange={setSeg} options={[{ value: 'cautious', label: 'Cautious' }, { value: 'balanced', label: 'Balanced' }, { value: 'custom', label: 'Custom' }]} />
              </div>
              <hr className="divider" />
              <Checkbox label="Text me a receipt after each action" defaultChecked />
              <Checkbox label="Weekly summary email" />
              <hr className="divider" />
              <div><span className="label">Connect to</span><ul className="square-list"><li>Gmail</li><li>Google Calendar</li><li>GitHub</li><li>Slack</li></ul></div>
            </Card>
          </div>
          <Composer suggestions={['Reply to Priya', 'Move my 3pm to Friday', 'Open a GitHub issue']} onSubmit={(t) => { toast('Task created', { description: t }); }} onCallMe={() => toast('Calling you now…')} />
        </Section>

        <Section id="surfaces" title="Cards & surfaces">
          <div className="bento">
            <Card className="step" hover><StepNum n={1} /><h3 className="h3">Your agent asks</h3><p className="caption">An agent proposes an action through MCP or the API.</p></Card>
            <Card tone="warm" className="stack"><IconDot><Bell /></IconDot><h3 className="h3">We call you</h3><p className="caption">A real phone call to your verified number, in plain words.</p></Card>
            <Card tone="blush" className="stack"><IconDot><ShieldCheck /></IconDot><h3 className="h3">You decide</h3><p className="caption">Yes, no, or change it. High risk also needs an SMS code.</p></Card>
            <Hatch style={{ minHeight: 160 }} />
            <Card tone="night" className="stack" style={{ gridColumn: 'span 2' }}>
              <div className="row-between"><div className="stack" style={{ ['--gap' as string]: '10px' }}><span className="row small" style={{ color: 'var(--on-night)' }}><IconDot night><Zap /></IconDot> Runs exactly once</span><span className="row small" style={{ color: 'var(--on-night)' }}><IconDot night><KeyRound /></IconDot> Signed receipts</span></div>
                <div style={{ textAlign: 'right' }}><span className="mega grad-text num">0</span><p className="caption" style={{ color: 'var(--on-night-2)' }}>duplicate actions in load tests</p></div></div>
              <div className="band">Every approval bound to the exact action</div>
            </Card>
            <Card tone="lilac" className="stack"><p className="caption">Usage this month</p><div className="stat left"><span className="value num">38<sup>/100</sup></span><span className="label">approval calls</span></div><Meter value={38} label="Approval calls used" /></Card>
          </div>
          <div className="stat-row card"><div className="stat"><span className="value num"><CountUp to={250} />+</span><span className="label">apps agents can use</span></div><div className="stat"><span className="value num"><CountUp to={12} />s</span><span className="label">average approval call</span></div><div className="stat"><span className="value num"><CountUp to={100} />%</span><span className="label">actions with a receipt</span></div><div className="stat"><span className="value num">3</span><span className="label">risk levels</span></div></div>
        </Section>

        <Section id="overlays" title="Overlays" lead="All overlays trap focus, close on Esc and return focus to what opened them.">
          <div className="row">
            <Dialog title="Disconnect Gmail?" description="Agents will no longer read or send email for you. Waiting tasks that need Gmail will pause." trigger={<Button>Open dialog</Button>}
              actions={<><DialogClose asChild><Button variant="secondary">Keep connected</Button></DialogClose><DialogClose asChild><Button variant="danger" onClick={() => toast('Gmail disconnected')}>Disconnect</Button></DialogClose></>} />
            <Sheet title="Approval details" trigger={<Button>Open side sheet</Button>}><p>Side sheets hold details without leaving the list.</p><Skeleton h={14} /><Skeleton w="70%" h={14} /></Sheet>
            <Sheet side="bottom" title="New task" trigger={<Button>Open bottom sheet (mobile)</Button>}><Composer onSubmit={() => { toast('Task created'); }} /></Sheet>
            <Menu label="Approval actions" trigger={<Button icon aria-label="More actions"><MoreHorizontal /></Button>} items={[
              { label: 'Copy action hash', icon: <Copy />, onSelect: () => toast('Hash copied'), shortcut: 'C' },
              { label: 'Call me again', icon: <Phone /> },
              { label: 'Pause this agent', icon: <Pause /> },
              { separator: true, label: '' },
              { label: 'Cancel approval', icon: <XCircle />, danger: true },
            ]} />
            <Popover label="Why medium risk" trigger={<Button variant="ghost">Why medium?</Button>}><p className="small">Sending email writes to the outside world, so it needs a call. It isn't high because nothing is deleted or paid.</p></Popover>
            <Button onClick={() => toast.success('Approved', { description: 'Email to Priya sent · receipt by SMS', action: { label: 'View', onClick: () => {} } })}>Show toast</Button>
            <Button onClick={() => setCmd(true)}>Command palette <Kbd>Ctrl K</Kbd></Button>
          </div>
          <Accordion items={[
            { q: 'Can an agent approve its own action?', a: 'No. Only you can approve: on a call to your verified number, by answering on WhatsApp from it, or in the dashboard with a code sent to that phone. The language model never decides consent.' },
            { q: 'What if I miss the call?', a: 'The approval waits until it expires, then it is never run. You can call back or approve from a new call.' },
          ]} />
        </Section>

        <Section id="product" title="Product patterns">
          <div className="grid" style={{ ['--min' as string]: '340px', alignItems: 'start' }}>
            <ApprovalCard a={{ id: 'a1', summary: 'Email Priya the Q3 report', tier: 'medium', status: 'calling', agent: 'Research agent', app: 'Gmail',
              fields: [['To', 'priya@northwind.co'], ['Subject', 'Q3 report']], body: 'Hi Priya, attached is the Q3 report. Revenue is up 17%.', hash: 'sha256:9f2ca41e7b0c33de', reasons: ['sends email outside your account'], when: 'just now' }}
              actions={<><Button size="sm" variant="secondary"><Phone /> Call me now</Button><Button size="sm" variant="ghost">Details</Button></>} />
            <CallScene />
            <ApprovalCard a={{ id: 'a2', summary: 'Merge pull request #212 into main', tier: 'high', status: 'approved', agent: 'Coding agent', hash: 'sha256:1b7e09ff2a11c4d0', via: ['voice', 'SMS code'], when: '1h', result: { ok: true, text: 'Merged · run once · 14:02' } }} compact />
            <ApprovalCard a={{ id: 'a3', summary: 'Refund $49 to order #1042', tier: 'high', status: 'failed', agent: 'Support agent', hash: 'sha256:77aa0c9e1d2b3f40', when: '3h', result: { ok: false, text: 'Stripe said: charge already refunded (not retried)' } }} compact />
          </div>
          <div className="grid" style={{ ['--min' as string]: '260px' }}>
            <AppTile slug="gmail" name="Gmail" connected sub="sam@… · 4 tools used today" onManage={() => {}} />
            <AppTile slug="github" name="GitHub" connected onManage={() => {}} />
            <AppTile slug="slack" name="Slack" connected={false} onConnect={() => toast('Link sent to your phone', { description: 'Tap it to sign in to Slack. Expires in 15 min.' })} />
            <AppTile slug="notion" name="Notion" connected={false} busy />
          </div>
          <div className="grid" style={{ ['--min' as string]: '300px' }}>
            <Card><p className="caption">Approvals by week</p><BarsChart label="Approvals by week" data={[{ label: 'W1', value: 12 }, { label: 'W2', value: 19 }, { label: 'W3', value: 31 }, { label: 'W4', value: 48, hot: true }]} /></Card>
            <Empty icon={<Inbox size={28} aria-hidden="true" />} title="Nothing waiting" action={<Button size="sm" variant="primary" arrow>Give a task</Button>}>When something needs your yes, it shows up here and on your WhatsApp.</Empty>
            <Card className="stack"><Skeleton w="40%" h={14} /><Skeleton h={12} /><Skeleton w="85%" h={12} /><Skeleton w="60%" h={12} /></Card>
          </div>
          <div className="row"><ProgressDots count={4} active={step} /><Button size="sm" variant="ghost" onClick={() => setStep((s) => (s + 1) % 4)}>Next step</Button></div>
        </Section>

        <Section id="nav" title="Navigation" lead="Desktop: sidebar + content + live panel. Mobile: bottom tab bar with a centre button for a new task.">
          <div className="card brand" style={{ padding: '0 20px' }}>
            <nav className="topnav on-brand" aria-label="Example top navigation"><Logo onBrand /><div className="links"><a href="#nav">How it works</a><a href="#nav">Apps</a><a href="#nav">Pricing</a></div><Button size="sm" variant="glass" arrow>Get started</Button></nav>
          </div>
          <div className="grid" style={{ ['--min' as string]: '280px', alignItems: 'start' }}>
            <Card flush><div className="sidebar" role="navigation" aria-label="Example sidebar">
              <a className="nav-item" aria-current="page" href="#nav"><Home /> Home</a>
              <a className="nav-item" href="#nav"><Inbox /> Approvals <span className="count">2</span></a>
              <a className="nav-item" href="#nav"><Activity /> Activity</a>
              <span className="nav-label">Setup</span>
              <a className="nav-item" href="#nav"><LayoutGrid /> Apps</a>
              <a className="nav-item" href="#nav"><Plug /> Agents</a>
              <a className="nav-item" href="#nav"><Settings /> Settings</a>
            </div></Card>
            <div className="phone-preview">
              <div style={{ flex: 1 }} />
              <nav className="tabbar" aria-label="Example tab bar">
                <a href="#nav" aria-current="page"><Home /> Home</a>
                <a href="#nav"><Inbox /> Approvals<span className="count">2</span></a>
                <a href="#nav" aria-label="New task" style={{ display: 'grid' }}><span className="fab"><Plus /></span></a>
                <a href="#nav"><LayoutGrid /> Apps</a>
                <a href="#nav"><User /> You</a>
              </nav>
            </div>
            <Card>
              <Tabs label="Approvals" value={tab} onChange={setTab} items={[{ value: 'waiting', label: 'Waiting (2)' }, { value: 'done', label: 'Decided' }, { value: 'all', label: 'All' }]}>
                <TabPanel value="waiting"><p className="caption" style={{ paddingTop: 12 }}>Two approvals are waiting for a call.</p></TabPanel>
                <TabPanel value="done"><p className="caption" style={{ paddingTop: 12 }}>14 decided this week.</p></TabPanel>
                <TabPanel value="all"><p className="caption" style={{ paddingTop: 12 }}>Everything, newest first.</p></TabPanel>
              </Tabs>
            </Card>
          </div>
        </Section>

        <Section id="a11y" title="Keyboard & access" lead="Target: WCAG 2.2 AA. Every component is usable with a keyboard alone and announced properly by screen readers.">
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Keys</th><th>Where</th><th>Does</th></tr></thead>
              <tbody>
                <tr><td><Kbd>Ctrl</Kbd> <Kbd>K</Kbd></td><td>Everywhere</td><td>Command palette: go to any page, start a task, call me</td></tr>
                <tr><td><Kbd>N</Kbd></td><td>Dashboard</td><td>New task</td></tr>
                <tr><td><Kbd>G</Kbd> then <Kbd>A</Kbd></td><td>Dashboard</td><td>Go to approvals (G then H home, P apps, S settings)</td></tr>
                <tr><td><Kbd>Tab</Kbd> / <Kbd>Shift Tab</Kbd></td><td>Everywhere</td><td>Move between controls; visible focus ring</td></tr>
                <tr><td><Kbd>←</Kbd> <Kbd>→</Kbd></td><td>Tabs, segmented</td><td>Switch option</td></tr>
                <tr><td><Kbd>↑</Kbd> <Kbd>↓</Kbd></td><td>Menus, palette</td><td>Move; type to jump</td></tr>
                <tr><td><Kbd>Esc</Kbd></td><td>Dialogs, sheets, menus</td><td>Close and return focus</td></tr>
                <tr><td><Kbd>Enter</Kbd> / <Kbd>Shift Enter</Kbd></td><td>Composer</td><td>Send / new line</td></tr>
              </tbody>
            </table>
          </div>
          <ul className="check-grid">
            {['Skip link on every page', 'Status never by colour alone', 'Live regions announce calls and results', 'Reduced motion respected everywhere', 'Touch targets at least 44px on mobile', 'Labels on every field and icon button', 'Text resizes to 200% without loss', 'Focus returns after dialogs close'].map((t) => <li key={t}><Check size={15} aria-hidden="true" />{t}</li>)}
          </ul>
        </Section>
        <footer className="caption" style={{ padding: '40px 0 80px' }}>@pah/ui · tokens in <span className="mono">packages/ui/src/tokens.css</span></footer>
      </main>

      <CommandPalette open={cmd} onOpenChange={setCmd} commands={[
        ...SECTIONS.map(([id, t]) => ({ id, label: t, group: 'Sections', icon: <LayoutGrid />, run: () => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth' }) })),
        { id: 'land', label: 'Open landing page', group: 'Go to', icon: <Home />, run: () => { location.href = '/'; } },
        { id: 'app', label: 'Open dashboard', group: 'Go to', icon: <Calendar />, run: () => { location.href = '/app'; } },
        { id: 'mail', label: 'Show a toast', group: 'Try', icon: <Mail />, run: () => toast('Hello from the palette') },
      ]} />
    </div>
  );
}
