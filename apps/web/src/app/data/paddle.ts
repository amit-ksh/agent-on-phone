import type { Checkout } from './types.ts';

/** Paddle's own payment window. It is loaded from Paddle only when someone wants to pay; Agent-O-Phone never sees the card. */
interface PaddleJs {
  Environment: { set(e: 'sandbox'): void };
  Initialize(o: { token: string; eventCallback(e: { name?: string }): void }): void;
  Checkout: { open(o: { transactionId: string; settings?: { displayMode: 'overlay'; theme: 'light' | 'dark' } }): void; close(): void };
}
declare global { interface Window { Paddle?: PaddleJs } }

let loading: Promise<PaddleJs> | undefined;
const load = () => (loading ??= new Promise<PaddleJs>((resolve, reject) => {
  const s = document.createElement('script');
  s.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
  s.onload = () => (window.Paddle ? resolve(window.Paddle) : reject(new Error('missing')));
  s.onerror = () => { s.remove(); reject(new Error('blocked')); };
  document.head.append(s);
}).catch(() => { loading = undefined; throw new Error("The payment window couldn't load. Check your connection or ad blocker, then try again."); }));

let ready = false;
let onEvent: (name: string) => void = () => {};

/** Opens the payment window. Resolves true when the payment was made and false when it was closed without one. */
export async function pay(c: Checkout): Promise<boolean> {
  const paddle = await load();
  if (!ready) {
    if (c.environment !== 'production') paddle.Environment.set('sandbox');
    paddle.Initialize({ token: c.clientToken, eventCallback: (e) => onEvent(e.name ?? '') });
    ready = true;
  }
  return new Promise((resolve, reject) => {
    let paid = false;
    onEvent = (name) => {
      if (name === 'checkout.completed') { paid = true; resolve(true); }
      if (name === 'checkout.closed') resolve(paid);
      if (name === 'checkout.error') reject(new Error("The payment window couldn't open. Please try again in a minute."));
    };
    paddle.Checkout.open({ transactionId: c.transactionId, settings: { displayMode: 'overlay', theme: 'light' } });
  });
}
