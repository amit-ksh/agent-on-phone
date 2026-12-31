import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Card, Field, Input, Logo } from '@pah/ui';
import { PhoneInput, formatPhone } from '@pah/ui/phone';
import { MessageCircle, Phone } from 'lucide-react';
import { data } from '../data/index.ts';

/** Signing in is the user's own phone number and a code sent to it. New people start on WhatsApp or with a call. */
export function SignIn({ onDone }: { onDone: () => void }) {
  const welcome = useQuery({ queryKey: ['welcome'], queryFn: () => data.welcome() });
  const [phone, setPhone] = useState<string | null>(null);
  const [step, setStep] = useState<'phone' | 'code'>('phone');
  const [via, setVia] = useState<'message' | 'call'>('message');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => { document.title = 'Sign in · Agent-O-Phone'; }, []);
  const back = useRef(false);
  useEffect(() => { if (step === 'phone' && back.current) title.current?.focus({ preventScroll: true }); }, [step]);

  const attempt = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try { await fn(); } catch (e) { setError((e as Error).message); } setBusy(false); };
  const send = (how: 'message' | 'call') => attempt(async () => { await data.startSignIn(phone!, how); setVia(how); setStep('code'); });
  const w = welcome.data;

  return (
    <main className="signin">
      <Logo />
      <Card as="section" className="stack signin-card" aria-labelledby="page-title">
        <h1 className="h3" id="page-title" tabIndex={-1} ref={title}>{step === 'phone' ? 'Sign in' : 'Enter your code'}</h1>
        {step === 'phone' ? (
          <form key="phone" className="stack" noValidate onSubmit={(e) => { e.preventDefault(); if (!phone) { setError("That number isn't complete for the country you chose."); return; } void send('message'); }}>
            <Field label="Phone number" hint="The number you use with Agent-O-Phone." error={error}><PhoneInput defaultValue={phone ?? ''} onChange={(v) => { setPhone(v); setError(''); }} /></Field>
            <Button variant="primary" block type="submit" loading={busy}>Send me a code</Button>
          </form>
        ) : (
          <form key="code" className="stack" noValidate onSubmit={(e) => {
            e.preventDefault();
            const code = String(new FormData(e.currentTarget).get('code')).replace(/\s/g, '');
            if (!/^\d{6}$/.test(code)) { setError('Enter all 6 digits.'); return; }
            void attempt(async () => { await data.confirmSignIn(phone!, code); onDone(); });
          }}>
            <p className="caption" role="status">If {formatPhone(phone!)} has an account, {via === 'call' ? "we're calling it with 6 digits." : 'we sent it 6 digits.'}</p>
            <Field label="6-digit code" error={error} hint="It works for 10 minutes."><Input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={7} autoFocus onChange={() => setError('')} /></Field>
            <Button variant="primary" block type="submit" loading={busy}>Sign in</Button>
            <div className="row-between">
              <Button variant="ghost" size="sm" type="button" onClick={() => { back.current = true; setStep('phone'); setError(''); }}>Change number</Button>
              <Button variant="ghost" size="sm" type="button" disabled={busy} onClick={() => void send('call')}>Call me with the code</Button>
            </div>
          </form>
        )}
      </Card>
      {w && (w.whatsapp || w.number) && (
        <section className="stack signin-new" aria-labelledby="new-h">
          <h2 className="h4" id="new-h">New here?</h2>
          {w.open ? <>
            <p className="caption">Message or call Agent-O-Phone. It sets up your account right there, with no form or password.</p>
            <div className="signin-ways">
              {w.whatsapp && <Button asChild block variant="secondary"><a href={`https://wa.me/${w.whatsapp.replace(/\D/g, '')}?text=Hi`} target="_blank" rel="noreferrer"><MessageCircle aria-hidden="true" /> Start on WhatsApp</a></Button>}
              {w.number && <Button asChild block variant="secondary"><a href={`tel:${w.number}`}><Phone aria-hidden="true" /> Call {formatPhone(w.number)}</a></Button>}
            </div>
            <p className="caption">By joining you agree to the <a className="link" href="/terms">terms</a>. Here is <a className="link" href="/privacy">what Agent-O-Phone keeps about you</a>.</p>
          </> : <p className="caption">Agent-O-Phone can't take new people right now. Please try again another day.</p>}
        </section>
      )}
    </main>
  );
}
