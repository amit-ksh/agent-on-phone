import { useEffect, useState } from 'react';
import { httpSource } from '../app/data/http.ts';

/** Where "Start" leads: WhatsApp or a call when new people can join, else the dashboard. */
export interface Start { href: string; label: string; outside: boolean; call?: { href: string; number: string } }
const DASHBOARD: Start = { href: '/app', label: 'Get started', outside: false };

export function useStart(): Start {
  const [start, setStart] = useState(DASHBOARD);
  useEffect(() => {
    let on = true;
    httpSource.welcome().then((w) => {
      if (!on || !w.open) return;
      const call = w.number ? { href: `tel:${w.number}`, number: w.number.replace(/^(\+1)(\d{3})(\d{3})(\d{4})$/, '$1 $2 $3 $4') } : undefined;
      if (w.whatsapp) setStart({ href: `https://wa.me/${w.whatsapp.replace(/\D/g, '')}?text=Hi`, label: 'Start on WhatsApp', outside: true, call });
      else if (call) setStart({ href: call.href, label: 'Call Agent-O-Phone', outside: false, call });
    }, () => { /* the dashboard's sign-in page explains what is wrong */ });
    return () => { on = false; };
  }, []);
  return start;
}
