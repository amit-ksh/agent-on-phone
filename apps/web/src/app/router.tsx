import { createContext, useCallback, useContext, useEffect, useState, type AnchorHTMLAttributes, type MouseEvent } from 'react';

/** A tiny history router: enough for a handful of dashboard routes, no dependency. */
const Ctx = createContext<{ path: string; search: URLSearchParams; go: (to: string, opts?: { replace?: boolean }) => void }>({ path: '/app', search: new URLSearchParams(), go: () => {} });

export function RouterProvider({ children }: { children: React.ReactNode }) {
  const read = () => ({ path: window.location.pathname.replace(/\/$/, '') || '/app', search: new URLSearchParams(window.location.search) });
  const [loc, setLoc] = useState(read);
  useEffect(() => { const f = () => setLoc(read()); window.addEventListener('popstate', f); return () => window.removeEventListener('popstate', f); }, []);
  const go = useCallback((to: string, opts?: { replace?: boolean }) => {
    window.history[opts?.replace ? 'replaceState' : 'pushState']({}, '', to);
    setLoc(read());
    if (!to.includes('?')) window.scrollTo({ top: 0 });
  }, []);
  return <Ctx.Provider value={{ ...loc, go }}>{children}</Ctx.Provider>;
}
export const useRouter = () => useContext(Ctx);

/** Anchor that navigates in-app; modifier clicks still open new tabs. */
export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const { go, path } = useRouter();
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault(); go(to);
  };
  const page = to.split('?')[0]!;
  const current = path === page || (page !== '/app' && path.startsWith(page));
  return <a href={to} onClick={handle} aria-current={current ? 'page' : undefined} {...rest} />;
}
