// Tev service worker: makes the app installable and opens it instantly from the home screen.
//
// vite.config.js stamps the build's version in here, so every deploy is a new service worker with
// its own cache. It installs only after downloading the complete version (page, script, styles),
// then takes over and has open copies of older versions reload. Supabase requests aren't cached.
const VERSION = '2026.12.01-cea5f9a';
const CACHE = `tev-${VERSION}`;
const PAGE = () => new Request(self.registration.scope);

const assetsIn = html => [...html.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)]
  .map(m => new URL(m[1], self.registration.scope).href);

async function download() {
  const res = await fetch(PAGE(), { cache: 'no-cache' });
  const html = res.ok ? await res.clone().text() : '';
  // A deploy reaches GitHub's servers gradually. If the page isn't this version yet, give up;
  // the browser tries again at the next check.
  if (!html.includes(`content="${VERSION}"`)) throw new Error('This version is not fully published yet');
  const cache = await caches.open(CACHE);
  await cache.addAll(assetsIn(html));
  await cache.put(PAGE(), res);
}

self.addEventListener('install', event => {
  event.waitUntil(download().then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const older = (await caches.keys()).filter(k => k.startsWith('tev-') && k !== CACHE);
    for (const k of older) await caches.delete(k);
    await self.clients.claim();
    if (!older.length) return; // first install: the open page is already this version
    const pages = await self.clients.matchAll({ type: 'window' });
    await Promise.all(pages.map(updateOpenPage));
  })());
});

// Newer pages reply and reload when it suits them. Versions from before this existed can't, so
// they're reloaded here.
async function updateOpenPage(page) {
  const replied = await new Promise(done => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => done(true);
    setTimeout(() => done(false), 1500);
    page.postMessage({ type: 'tev-new-version', version: VERSION }, [port2]);
  });
  // Not awaited: a page can't load while the service worker is still activating.
  if (!replied && !new URL(page.url).searchParams.has('code')) page.navigate(page.url).catch(() => {});
}

const save = (req, res) => { if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); } return res; };

self.addEventListener('fetch', event => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.endsWith('/version.json')) return; // always ask the network which version is live

  if (req.mode === 'navigate') {
    event.respondWith(caches.match(PAGE()).then(hit => hit || fetch(req)));
    return;
  }
  // Built assets have content hashes in their names, so cache-first is safe.
  event.respondWith(caches.match(req).then(hit => hit || fetch(req).then(res => save(req, res))));
});

// ---------- daily reminders ----------
// Sent by supabase/functions/send-reminders. Payload: { title, body, url }.
self.addEventListener('push', event => {
  let msg = {};
  try { msg = event.data ? event.data.json() : {}; } catch { msg = { body: event.data?.text() }; }
  event.waitUntil(self.registration.showNotification(msg.title || 'Tev', {
    body: msg.body || "Don't forget today's habits.",
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    tag: 'tev-reminder', // a newer reminder replaces an older one
    data: { url: msg.url || self.registration.scope },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url || self.registration.scope;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tev = open.find(c => c.url.startsWith(self.registration.scope));
    if (tev) return tev.focus();
    return self.clients.openWindow(url);
  })());
});

// The Reload button in versions up to e236b6f waits for this reply before reloading.
self.addEventListener('message', event => {
  if (event.data === 'tev-refresh') event.source?.postMessage('tev-refreshed');
});
