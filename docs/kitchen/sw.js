// Hari Om Niwas Kitchen — service worker: shows order alerts. It caches nothing,
// so the app is always the latest version on the website.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (x) { m = { title: 'Hari Om Niwas', body: e.data ? e.data.text() : '' }; }
  e.waitUntil((async () => {
    await self.registration.showNotification(m.title || 'नया ऑर्डर', {
      body: m.body || '',
      tag: m.tag || 'hon',
      renotify: true,
      requireInteraction: !!m.loud,
      silent: false,
      vibrate: m.loud ? [500, 200, 500, 200, 500, 200, 500] : [200],
      icon: '/kitchen/icon-192.png',
      badge: '/kitchen/badge-96.png',
      data: { url: m.url || '/kitchen/' },
    });
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach((c) => c.postMessage({ type: 'refresh' }));
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || '/kitchen/';
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if (new URL(c.url).pathname.startsWith('/kitchen')) { c.postMessage({ type: 'open', url }); return c.focus(); }
    }
    return self.clients.openWindow(url);
  })());
});
