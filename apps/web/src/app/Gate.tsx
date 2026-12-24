import { useCallback, useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { SIGNED_OUT, useMe } from './data/index.ts';
import { SignIn } from './pages/SignIn.tsx';
import { Shell } from './Shell.tsx';

/** Shows the dashboard to someone signed in, and the sign-in page to everyone else. */
export function Gate() {
  const qc = useQueryClient();
  const [out, setOut] = useState(false);
  const me = useMe();
  useEffect(() => {
    const f = () => setOut(true);
    window.addEventListener(SIGNED_OUT, f);
    return () => window.removeEventListener(SIGNED_OUT, f);
  }, []);
  // Whatever the last person saw is dropped before the next one gets in.
  const enter = useCallback(() => { qc.clear(); setOut(false); }, [qc]);
  if (out || (me.error as { code?: string } | null)?.code === 'signed_out') return <SignIn onDone={enter} />;
  if (me.isPending) return <div className="signin" role="status" aria-label="Loading" />;
  return <Shell />;
}
