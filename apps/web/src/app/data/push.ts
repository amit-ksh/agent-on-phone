import type { PushState } from './types.ts';

/** Turning notifications on and off in this browser. The server side is notify/push.ts. */
interface Server { key(): Promise<string | null>; add(device: PushSubscriptionJSON, again?: boolean): Promise<boolean>; remove(endpoint: string): Promise<void> }

const works = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
/** iPhones and iPads only allow notifications for sites added to the home screen. */
const needsInstall = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const existing = async () => (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription() ?? null;
const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function pushState(server: Server): Promise<PushState> {
  if (!works()) return needsInstall() ? 'install' : 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const sub = Notification.permission === 'granted' ? await existing() : null;
  // Told again each time, so it goes on after signing in again. The server says no if it's another person's device.
  if (sub && await server.add(sub.toJSON(), true)) return 'on';
  return (await server.key()) ? 'off' : 'unsupported';
}

export async function turnOn(server: Server): Promise<PushState> {
  if (!works()) return pushState(server);
  // First, while the click still counts: browsers only ask right after one.
  if (await Notification.requestPermission() !== 'granted') return Notification.permission === 'denied' ? 'blocked' : 'off';
  const key = await server.key();
  if (!key) return 'unsupported';
  await navigator.serviceWorker.register('/sw.js');
  const { pushManager } = await navigator.serviceWorker.ready;
  await (await pushManager.getSubscription())?.unsubscribe(); // one made for someone else, or with an older key
  const sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }).catch(() => { throw new Error("This browser couldn't turn notifications on. Try Chrome, Edge, Firefox or Safari."); });
  try { await server.add(sub.toJSON()); } catch (e) { await sub.unsubscribe(); throw e; }
  return 'on';
}

export async function turnOff(server: Server): Promise<PushState> {
  const sub = works() ? await existing() : null;
  if (sub) { await server.remove(sub.endpoint); await sub.unsubscribe(); }
  return pushState(server);
}
