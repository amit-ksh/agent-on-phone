import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  AnimatePresence, Avatar, Button, CommandPalette, Composer, Dialog, Kbd, Logo, Menu, Meter, Sheet, Skeleton, Status, motion, toast, type CommandEntry,
} from '@pah/ui';
import {
  Bot, Brain, CreditCard, ListChecks, Home as HomeIcon, Inbox, LayoutGrid, LogOut, Pause, Phone, Plus, Search, Settings as SettingsIcon, User,
} from 'lucide-react';
import { PageBoundary } from './components.tsx';
import { Link, useRouter } from './router.tsx';
import { firstName } from './util.ts';
import { data, useAction, useApprovals, useBilling, useLive, useMe, usePush, keys } from './data/index.ts';

const Home = lazy(() => import('./pages/Home.tsx'));
const Approvals = lazy(() => import('./pages/Approvals.tsx'));
const Jobs = lazy(() => import('./pages/Jobs.tsx'));
const Knows = lazy(() => import('./pages/Knows.tsx'));
const Apps = lazy(() => import('./pages/Apps.tsx'));
const Agents = lazy(() => import('./pages/Agents.tsx'));
const Account = lazy(() => import('./pages/Account.tsx'));
const Settings = lazy(() => import('./pages/Settings.tsx'));

const ROUTES: Array<{ path: string; label: string; icon: ReactNode; el: ReactNode; key: string; group: 'main' | 'you' | 'dev' }> = [
  { path: '/app', label: 'Home', icon: <HomeIcon />, el: <Home />, key: 'h', group: 'main' },
  { path: '/app/approvals', label: 'Approvals', icon: <Inbox />, el: <Approvals />, key: 'a', group: 'main' },
  { path: '/app/jobs', label: 'Jobs', icon: <ListChecks />, el: <Jobs />, key: 'j', group: 'main' },
  { path: '/app/knows', label: 'What it knows', icon: <Brain />, el: <Knows />, key: 'w', group: 'main' },
  { path: '/app/apps', label: 'Apps', icon: <LayoutGrid />, el: <Apps />, key: 'p', group: 'main' },
    { path: '/app/account', label: 'Account & billing', icon: <User />, el: <Account />, key: 'u', group: 'you' },
  { path: '/app/settings', label: 'Safety & settings', icon: <SettingsIcon />, el: <Settings />, key: 's', group: 'you' },
  { path: '/app/agents', label: 'Agents & keys', icon: <Bot />, el: <Agents />, key: 'k', group: 'dev' },
];

/** Pages that moved: old links and bookmarks still work. */
const MOVED: Record<string, (s: URLSearchParams) => string> = {
  '/app/goals': (s) => `/app/jobs${s.get('goal') ? `?job=${encodeURIComponent(s.get('goal')!)}` : ''}`,
  '/app/activity': () => '/app/jobs?view=history',
};

function useMedia(q: string) {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => { const mq = window.matchMedia(q); const f = () => setM(mq.matches); mq.addEventListener('change', f); return () => mq.removeEventListener('change', f); }, [q]);
  return m;
}

const MOBILE_TABS = ['/app', '/app/approvals', '/app/jobs', '/app/account'];

/** Fallback while a page's code loads. */
const PageSkeleton = () => (
  <div className="page" aria-busy="true" aria-label="Loading">
    <Skeleton w="30%" h={32} /><Skeleton w="50%" h={14} />
    <div className="grid" style={{ ['--min' as string]: '220px', marginTop: 24 }}>{[0, 1, 2].map((i) => <Skeleton key={i} h={120} />)}</div>
  </div>
);

export function Shell() {
  const { path, search, go } = useRouter();
  useEffect(() => { const to = MOVED[path]?.(search); if (to) go(to, { replace: true }); }, [path, search, go]);
  const mobile = useMedia('(max-width: 860px)');
  const [cmd, setCmd] = useState(false);
  const [newTask, setNewTask] = useState(false);
  const [help, setHelp] = useState(false);
  const { data: me } = useMe();
  const { data: waiting } = useApprovals({ status: 'waiting' });
  const { data: billing } = useBilling();
  const showBilling = !!billing?.available;
  useLive();
  usePush(); // on every visit, so a device with notifications on keeps them after signing in again
  // A tapped notification opens its page here instead of in a new window.
  useEffect(() => {
    const f = (e: MessageEvent) => { const to = (e.data as { open?: unknown } | null)?.open; if (typeof to === 'string' && to.startsWith('/app')) go(to); };
    navigator.serviceWorker?.addEventListener('message', f);
    return () => navigator.serviceWorker?.removeEventListener('message', f);
  }, [go]);
  const create = useAction((p: string) => data.createTask(p), [keys.tasks, keys.jobs], () => "Got it. I'll message you if it needs your yes.");
  const ring = useAction(() => data.ringMe('intake'), [], () => 'Calling you now. Pick up to give your task.');
  const callMe = () => ring.mutate([]);
  const pause = useAction(() => data.updateMe({ pausedUntil: new Date(Date.now() + 3600_000).toISOString() }), [keys.me], () => 'Calls paused for 1 hour');

  const route = ROUTES.find((r) => r.path === path) ?? ROUTES.find((r) => r.path !== '/app' && path.startsWith(r.path)) ?? ROUTES[0]!;
  const count = waiting?.length ?? 0;

  // Page title; after an in-app navigation the new page's heading takes focus (see PageHeader).
  const prev = useRef(route.path);
  useEffect(() => {
    document.title = `${route.label} · Agent-O-Phone`;
    if (prev.current !== route.path) { prev.current = route.path; focusOnMount.next = true; }
  }, [route.path, route.label]);

  // Keyboard: N new task, ? help, G then a letter to jump.
  useEffect(() => {
    let g = 0;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.metaKey || e.ctrlKey || e.altKey || el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || document.querySelector('[role="dialog"]')) return;
      const k = e.key.toLowerCase();
      if (Date.now() - g < 900) { const r = ROUTES.find((x) => x.key === k); g = 0; if (r) { e.preventDefault(); go(r.path); } return; }
      if (k === 'g') { g = Date.now(); return; }
      if (k === 'n') { e.preventDefault(); setNewTask(true); }
      if (e.key === '?') { e.preventDefault(); setHelp(true); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [go]);

  const commands: CommandEntry[] = [
    { id: 'new', label: 'New job', group: 'Actions', icon: <Plus />, shortcut: 'N', run: () => setNewTask(true) },
    { id: 'call', label: 'Call me now', group: 'Actions', icon: <Phone />, run: callMe },
    { id: 'pause', label: 'Pause calls for 1 hour', group: 'Actions', icon: <Pause />, run: () => pause.mutate([]) },
    ...ROUTES.map((r) => ({ id: r.path, label: `Go to ${r.label}`, group: 'Navigate', icon: r.icon, shortcut: `G ${r.key.toUpperCase()}`, run: () => go(r.path) })),
    { id: 'connect', label: 'Connect an app', group: 'Apps', icon: <LayoutGrid />, keywords: ['gmail', 'slack', 'github', 'calendar'], run: () => go('/app/apps') },
    { id: 'billing', label: 'Plan & billing', group: 'Account', icon: <CreditCard />, run: () => go('/app/account?tab=billing') },
  ];

  const onSubmitTask = useCallback(async (t: string) => { await create.mutateAsync([t]); setNewTask(false); }, [create]);

  const userMenu = (
    <Menu label="Account" trigger={<button className="user-btn" aria-label={`Account menu for ${me?.name ?? 'you'}`}><Avatar name={me?.name ?? '…'} />{!mobile && <span className="user-name">{firstName(me?.name) || 'You'}{showBilling && <span className="caption">{billing?.plan.name ?? ''} plan</span>}</span>}</button>}
      items={[
        ...(mobile ? ROUTES.filter((r) => !MOBILE_TABS.includes(r.path)).map((r) => ({ label: r.label, icon: r.icon, onSelect: () => go(r.path) })) : [{ label: 'Account', icon: <User />, onSelect: () => go('/app/account') }]),
        { label: 'Plan & billing', icon: <CreditCard />, onSelect: () => go('/app/account?tab=billing') },
        { label: 'Keyboard shortcuts', icon: <Kbd>?</Kbd>, onSelect: () => setHelp(true) },
        { separator: true, label: '' },
        { label: 'Sign out', icon: <LogOut />, onSelect: () => { void data.signOut().then(() => { window.location.href = '/'; }, (e) => toast.error((e as Error).message)); } },
      ]} />
  );

  return (
    <div className="shell">
      <a href="#page-title" className="skip-link">Skip to content</a>
      {!mobile && (
        <aside className="side" aria-label="Sidebar">
          <div className="side-top"><Link to="/app" aria-label="Agent-O-Phone home" className="side-logo"><Logo size={21} /></Link></div>
          <Button variant="primary" block onClick={() => setNewTask(true)}><Plus /> New job <Kbd>N</Kbd></Button>
          <nav className="sidebar" aria-label="Main">
            {ROUTES.filter((r) => r.group === 'main').map((r) => <Link key={r.path} to={r.path} className="nav-item">{r.icon}{r.label}{r.path === '/app/approvals' && count > 0 && <span className="count pop" key={count} aria-label={`${count} waiting`}>{count}</span>}</Link>)}
            <span className="nav-label">You</span>
            {ROUTES.filter((r) => r.group === 'you').map((r) => <Link key={r.path} to={r.path} className="nav-item">{r.icon}{r.label}</Link>)}
            <span className="nav-label">For developers</span>
            {ROUTES.filter((r) => r.group === 'dev').map((r) => <Link key={r.path} to={r.path} className="nav-item">{r.icon}{r.label}</Link>)}
          </nav>
          <div className="side-bottom">
            {showBilling && billing && (
              <Link to="/app/account?tab=billing" className="usage-mini" aria-label={`${billing.usage.calls} of ${billing.plan.calls} calls used in the last 30 days`}>
                <span className="row-between small"><span style={{ color: 'var(--ink)' }}>Calls to you</span><span className="num muted">{billing.usage.calls}/{billing.plan.calls}</span></span>
                <Meter value={Math.min(100, (billing.usage.calls / billing.plan.calls) * 100)} label="Calls used" />
              </Link>
            )}
            {userMenu}
          </div>
        </aside>
      )}

      <div className="main">
        <header className="top">
          {mobile ? <Link to="/app" aria-label="Agent-O-Phone home"><Logo size={21} /></Link> : (
            <button className="search" onClick={() => setCmd(true)} aria-label="Search and commands">
              <Search aria-hidden="true" /> <span>Search or jump to…</span> <span className="row" style={{ ['--gap' as string]: '4px', marginLeft: 'auto' }}><Kbd>Ctrl</Kbd><Kbd>K</Kbd></span>
            </button>
          )}
          <div className="row top-right">
            {me?.pausedUntil && new Date(me.pausedUntil) > new Date() && <Status value="pending" label="Calls paused" />}
            {mobile ? <Button icon size="sm" variant="ghost" aria-label="Search and commands" onClick={() => setCmd(true)}><Search /></Button> : <Button size="sm" variant="secondary" onClick={callMe}><Phone /> Call me</Button>}
            {mobile && userMenu}
          </div>
        </header>

        <AnimatePresence mode="wait">
          <motion.main key={route.path} className="content" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}>
            <PageBoundary><Suspense fallback={<PageSkeleton />}>{route.el}</Suspense></PageBoundary>
          </motion.main>
        </AnimatePresence>
      </div>

      {mobile && (
        <nav className="tabbar mobile-tabs" aria-label="Main">
          <Link to="/app"><HomeIcon aria-hidden="true" />Home</Link>
          <Link to="/app/approvals"><Inbox aria-hidden="true" />Approvals{count > 0 && <span className="count pop" key={count} aria-label={`${count} waiting`}>{count}</span>}</Link>
          <button className="tab-fab" onClick={() => setNewTask(true)} aria-label="New job"><span className="fab"><Plus /></span></button>
          <Link to="/app/jobs"><ListChecks aria-hidden="true" />Jobs</Link>
          <Link to="/app/account"><User aria-hidden="true" />You</Link>
        </nav>
      )}

      {mobile
        ? <Sheet side="bottom" title="New job" open={newTask} onOpenChange={setNewTask}><Composer autoFocus busy={create.isPending} onSubmit={onSubmitTask} onCallMe={() => { setNewTask(false); callMe(); }} suggestions={["We're out of milk", 'Remind me to pay rent on the 1st']} /></Sheet>
        : <Dialog title="New job" description="Something for now, for later, or to keep doing. I'll message you if anything needs your yes." open={newTask} onOpenChange={setNewTask}>
            <Composer autoFocus busy={create.isPending} onSubmit={onSubmitTask} onCallMe={() => { setNewTask(false); callMe(); }} suggestions={["We're out of milk", 'Remind me to pay rent on the 1st', 'What is on my calendar tomorrow?']} />
          </Dialog>}

      <Dialog title="Keyboard shortcuts" open={help} onOpenChange={setHelp}>
        <table className="table">
          <tbody>
            <tr><td><Kbd>Ctrl</Kbd> <Kbd>K</Kbd></td><td>Search, jump anywhere, run actions</td></tr>
            <tr><td><Kbd>N</Kbd></td><td>New job</td></tr>
            {ROUTES.map((r) => <tr key={r.key}><td><Kbd>G</Kbd> then <Kbd>{r.key.toUpperCase()}</Kbd></td><td>Go to {r.label}</td></tr>)}
            <tr><td><Kbd>Esc</Kbd></td><td>Close dialogs and menus</td></tr>
            <tr><td><Kbd>?</Kbd></td><td>Show this list</td></tr>
          </tbody>
        </table>
      </Dialog>
      <CommandPalette open={cmd} onOpenChange={setCmd} commands={commands} placeholder="Search pages and actions…" />
    </div>
  );
}

/** Set by the shell on navigation; the next page heading to mount takes focus (screen readers announce the new page). */
const focusOnMount = { next: false };

/** Page heading that receives focus after navigation. */
export function PageHeader({ title, lead, actions, eyebrow }: { title: ReactNode; lead?: ReactNode; actions?: ReactNode; eyebrow?: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!focusOnMount.next) return;
    const t = setTimeout(() => { if (!document.querySelector('[role="dialog"]')) { focusOnMount.next = false; ref.current?.focus({ preventScroll: true }); } }, 60);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="page-head">
      <div className="stack" style={{ ['--gap' as string]: '6px' }}>
        {eyebrow && <span className="overline muted">{eyebrow}</span>}
        <h1 ref={ref} className="h2" id="page-title" tabIndex={-1}>{title}</h1>
        {lead && <p className="caption" style={{ fontSize: 14, maxWidth: '64ch' }}>{lead}</p>}
      </div>
      {actions && <div className="row">{actions}</div>}
    </div>
  );
}
