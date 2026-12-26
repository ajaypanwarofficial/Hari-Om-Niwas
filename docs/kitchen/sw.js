// Hari Om Niwas app — service worker: shows order alerts, and keeps the app's screens on the phone so it opens at once.
// Every open shows the saved copy, then checks the website; a newer version is saved whole and the page is told.
// Only the app's own files are kept. Orders, bills and calendars always come from the network.
const API = /^(localhost|127\.0\.0\.1)$/.test(self.location.hostname) ? 'http://localhost:8787' : 'https://hon-kitchen.panwarajay149.workers.dev';

const SHELL = 'hon-shell', HOME = '/kitchen/';

// Fetch the page and every file it loads. Save them only if all arrived, the page last, so a half version is never kept.
async function update() {
  const cache = await caches.open(SHELL);
  const page = await fetch(HOME, { cache: 'no-cache' });
  if (!page.ok || page.redirected) return false;
  const html = await page.text();
  if (!html.includes('id="app"') || !html.includes('</html>')) return false;   // a Wi-Fi sign-in page, or cut short
  const urls = [...new Set([...html.matchAll(/src="(\/kitchen\/[^"]+)"/g)].map((m) => m[1]))];
  const files = await Promise.all(urls.map(async (u) => {
    const r = await fetch(u, { cache: 'no-cache' });
    if (!r.ok || r.redirected || /text\/html/.test(r.headers.get('Content-Type') || '')) throw new Error(u);
    return { u, type: r.headers.get('Content-Type') || '', body: await r.arrayBuffer() };
  }));
  const had = await cache.match(HOME), old = had ? await had.text() : null;
  let changed = old !== html;
  for (const f of files) {
    const c = await cache.match(f.u);
    if (c) { const a = new Uint8Array(await c.arrayBuffer()), b = new Uint8Array(f.body); if (a.length === b.length && a.every((x, i) => x === b[i])) continue; }
    changed = true;
    await cache.put(f.u, new Response(f.body, { headers: { 'Content-Type': f.type } }));
  }
  if (!changed) return false;
  await cache.put(HOME, new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }));
  // Drop files neither this version nor the one now on the screen uses
  for (const k of await cache.keys()) { const u = new URL(k.url), p = u.pathname + u.search; if (p !== HOME && !urls.includes(p) && !(old || '').includes('"' + p + '"')) await cache.delete(k); }
  return old !== null;
}

// Update, and tell any open page if there is something newer
async function refresh() {
  try {
    if (!(await update())) return;
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    list.forEach((c) => { if (new URL(c.url).pathname.startsWith(HOME)) c.postMessage({ type: 'new-version' }); });
  } catch (x) { /* no network: the saved copy stays */ }
}

self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin || !u.pathname.startsWith(HOME)) return;
  if (e.request.mode === 'navigate') {
    if (u.pathname !== HOME && u.pathname !== HOME + 'index.html') return;
    e.respondWith(caches.open(SHELL).then((c) => c.match(HOME)).catch(() => null).then((r) => r || fetch(e.request)));
    e.waitUntil(refresh());
    return;
  }
  e.respondWith(caches.open(SHELL).then((c) => c.match(u.pathname + u.search)).catch(() => null).then((r) => r || fetch(e.request)));
});

self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(Promise.race([refresh(), new Promise((r) => setTimeout(r, 8000))])); });   // alerts must work even if saving fails or hangs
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
    // Last, once it is on the screen: tell the server when it arrived, so a slow phone can be seen in Settings.
    if (m.r) await fetch(API + '/api/got', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ r: m.r }) }).catch(() => {});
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
