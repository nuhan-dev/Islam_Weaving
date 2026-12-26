// Islam Weaving — service worker: instant app shell + offline fallback.
// Google Apps Script (sheet sync) requests are never cached or touched.
const VERSION = 'iwf-v53';
const SHELL = ['./', 'index.html', 'logo-v5.png', 'icon-v5-512.png', 'manifest.json'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      // cache: 'reload' = always take a fresh copy from the server, never from the browser's own HTTP cache
      .then(cache => Promise.all(SHELL.map(u => fetch(new Request(u, { cache: 'reload' })).then(r => { if (r && r.ok) return cache.put(u, r); }).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Download the latest index.html. If it differs from the saved one, drop every old cached file.
async function refresh() {
  const cache = await caches.open(VERSION);
  const res = await fetch('index.html', { cache: 'no-store' });
  if (!res.ok) throw new Error('http ' + res.status);
  const old = await cache.match('index.html');
  const changed = !!old && (await old.text()) !== (await res.clone().text());
  if (changed) {
    await Promise.all((await cache.keys()).map(k => cache.delete(k)));
    await Promise.all(SHELL.filter(u => u !== 'index.html' && u !== './').map(u =>
      fetch(u, { cache: 'reload' }).then(r => r.ok && cache.put(u, r)).catch(() => {})));
  }
  await cache.put('index.html', res.clone());
  return { res, changed };
}

async function tell() {
  (await self.clients.matchAll({ type: 'window' })).forEach(c => c.postMessage('updated'));
}

self.addEventListener('message', event => {
  if (event.data === 'check') event.waitUntil(refresh().then(r => r.changed && tell()).catch(() => {}));
});

function timeout(ms) { return new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms)); }

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.pathname.endsWith('news.json')) return;

  if (url.hostname.endsWith('script.google.com') || url.hostname.endsWith('googleusercontent.com')) return;

  // Page itself: newest copy from the server; the saved copy only if the network is slow or offline.
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const net = refresh();
      event.waitUntil(net.catch(() => {}));
      try {
        return (await Promise.race([net, timeout(5000)])).res;
      } catch (e) {
        const saved = (await cache.match('index.html')) || (await cache.match('./'));
        // the old copy was shown: tell the page to reload when a newer one arrives
        if (saved) event.waitUntil(net.then(r => r.changed && tell()).catch(() => {}));
        return saved || Response.error();
      }
    })());
    return;
  }

  // Icons, manifest, fonts: stale-while-revalidate
  const isFont = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  if (url.origin === self.location.origin || isFont) {
    event.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const cached = await cache.match(req);
      const network = fetch(req).then(res => { if (res && res.ok) cache.put(req, res.clone()); return res; }).catch(() => null);
      return cached || (await network) || Response.error();
    })());
  }
});
