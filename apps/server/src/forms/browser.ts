import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import { config } from '../config.ts';

/**
 * A real browser for public web forms. Each visit is a fresh, empty profile: no cookies, no sign-ins, nothing of the user's.
 * One visit at a time keeps memory low; the browser closes when it has been idle for a minute.
 */
const NAV_MS = 30_000;
const IDLE_MS = 60_000;

const blocked = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) blocked.addSubnet(net, bits, 'ipv4');
for (const [net, bits] of [['::', 128], ['::1', 128], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) blocked.addSubnet(net, bits, 'ipv6');
const isPrivate = (ip: string) => { const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)?.[1] ?? ip; return blocked.check(v4, isIP(v4) === 6 ? 'ipv6' : 'ipv4'); };

/** Only public web addresses: a page or an agent must not be able to point Agent-O-Phone at this computer or its network. */
export async function isPublicUrl(raw: string): Promise<boolean> {
  let url: URL;
  try { url = new URL(raw); } catch { return false; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (config.NODE_ENV === 'test' && host === '127.0.0.1') return true;
  if (isIP(host)) return !isPrivate(host);
  const found = await lookup(host, { all: true }).catch(() => []);
  return found.length > 0 && found.every((a) => !isPrivate(a.address));
}

let browser: Promise<Browser> | undefined;
let idle: NodeJS.Timeout | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function launch(): Promise<Browser> {
  const options = { headless: true };
  if (config.BROWSER_PATH) return chromium.launch({ ...options, executablePath: config.BROWSER_PATH });
  // Chrome or Edge if installed, otherwise Playwright's own Chromium (used on servers).
  for (const channel of ['chrome', 'msedge']) {
    const b = await chromium.launch({ ...options, channel }).catch(() => null);
    if (b) return b;
  }
  return chromium.launch(options);
}

export async function closeBrowser() {
  clearTimeout(idle);
  const b = browser;
  browser = undefined;
  await b?.then((x) => x.close(), () => {});
}

/** Opens a page and runs `use` on it. Visits wait their turn. */
export function visit<T>(url: string, use: (page: Page, context: BrowserContext) => Promise<T>): Promise<T> {
  const turn = queue.then(async () => {
    if (!(await isPublicUrl(url))) throw new Error("That isn't a public web address.");
    clearTimeout(idle);
    browser ??= launch();
    const b = await browser.catch(() => { browser = undefined; throw new Error('The browser for forms could not start on this server.'); });
    if (!b.isConnected()) { browser = undefined; throw new Error('The browser for forms closed. Try again.'); }
    const context = await b.newContext({ acceptDownloads: false, viewport: { width: 1280, height: 1000 }, locale: 'en-US' });
    try {
      const seen = new Map<string, Promise<boolean>>();
      await context.route('**/*', async (route) => {
        const u = route.request().url();
        if (/^(data|blob|about):/.test(u)) return route.continue();
        let host = '';
        try { host = new URL(u).host; } catch { return route.abort(); }
        if (!seen.has(host)) seen.set(host, isPublicUrl(u));
        return (await seen.get(host)) ? route.continue() : route.abort('blockedbyclient');
      });
      // tsx wraps named functions in a helper that doesn't exist inside the page.
      await context.addInitScript({ content: 'globalThis.__name ??= (f) => f;' });
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_MS }).catch(() => null);
      if (!res) throw new Error("That page didn't open.");
      if (res.status() >= 400) throw new Error(`That page isn't available (${res.status()}).`);
      await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
      return await use(page, context);
    } finally {
      await context.close().catch(() => {});
      idle = setTimeout(() => void closeBrowser(), IDLE_MS);
      idle.unref();
    }
  });
  queue = turn.catch(() => {});
  return turn;
}
