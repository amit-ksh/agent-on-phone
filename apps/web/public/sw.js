// Shows a notification when something needs a yes. It can't answer anything: tapping it only opens the page.
// It keeps no pages or files, so nobody is ever left with an old version of the dashboard.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let n = {};
  try { n = e.data.json(); } catch { /* shown without details */ }
  e.waitUntil(self.registration.showNotification(n.title || 'Agent-O-Phone', {
    body: n.body || 'Something is waiting for you.', tag: n.tag, renotify: !!n.tag, icon: '/icon-192.png', data: { url: n.url },
  }));
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const to = new URL(e.notification.data?.url || '/app', self.location.origin);
  if (to.origin !== self.location.origin) return;
  e.waitUntil((async () => {
    const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const page = pages.find((p) => new URL(p.url).pathname.startsWith('/app'));
    if (!page) return self.clients.openWindow(to.href);
    await page.focus().catch(() => {});
    page.postMessage({ open: to.pathname + to.search });
  })());
});
