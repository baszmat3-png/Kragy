// Minimal service worker: required for PWA installability. Network only, no offline cache,
// so users never see stale data or a stale app shell.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', e => e.respondWith(fetch(e.request)));
