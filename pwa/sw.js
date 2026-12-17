/*
 * Razai's service worker: keeps the app itself on the phone, so it still opens under a flyover with no signal.
 *
 * It only stores the app's own files (HTML, scripts, styles, icons). It never stores answers from the server:
 * API calls, live updates, sign-in, map tiles and weather all go to the network untouched. What a screen last
 * showed is kept by the app itself (src/api/lastSeen.ts) and is always labelled with its time.
 *
 * The two placeholders below are filled in at build time by vite.config.ts with the exact list of built files.
 */
const BUILD = self.__RAZAI_BUILD__;
const FILES = self.__RAZAI_FILES__;
const CACHE = `razai-app-${BUILD}`;
/** On a weak signal, wait this long for a fresh page before opening the saved one. */
const PAGE_WAIT_MS = 3500;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(['/', ...FILES]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('razai-app-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(openPage(req));
    return;
  }
  if (FILES.includes(url.pathname)) {
    // Built files have the content hash in their name, so a saved copy is always the right one.
    event.respondWith(caches.match(url.pathname, { cacheName: CACHE }).then((hit) => hit || fetch(req)));
  }
  // Anything else (the local API, live updates) is left to the network.
});

/** A fresh page when the network answers in time, otherwise the one saved on the phone. */
async function openPage(req) {
  const cache = await caches.open(CACHE);
  try {
    const res = await Promise.race([
      fetch(req),
      new Promise((_, reject) => setTimeout(() => reject(new Error('slow')), PAGE_WAIT_MS)),
    ]);
    if (res.ok && res.type === 'basic') await cache.put('/', res.clone());
    return res;
  } catch {
    const saved = await cache.match('/');
    return saved || Response.error();
  }
}
