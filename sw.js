'use strict';

// App shell and Quran data are cached separately: the shell updates with the app, the data keeps every
// surah and recitation a reader has already opened so the app works with no connection.

const VERSION = 'quran-v14';
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data`;
const SHELL_FILES = [
    './',
    './index.html',
    './manifest.webmanifest',
    './icon.svg',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL)
            .then((cache) => cache.addAll(SHELL_FILES))
            .then(() => self.skipWaiting()),
    );
});

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            // Old shell caches are purged, but downloaded surahs and recitations ('-data') survive
            // an app update: they are exactly what a reader expects to keep offline.
            .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION) && !key.endsWith('-data')).map((key) => caches.delete(key))))
            .then(() => self.clients.claim()),
    );
});

function cacheFirst(request, cacheName, onlyFullResponses) {
    return caches.match(request).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((response) => {
            const cacheable = onlyFullResponses ? response.status === 200 : response.ok;
            if (cacheable) {
                const copy = response.clone();
                caches.open(cacheName).then((cache) => cache.put(request, copy)).catch(() => {});
            }
            return response;
        });
    });
}

self.addEventListener('fetch', (event) => {
    const request = event.request;
    if (request.method !== 'GET') return;
    const url = new URL(request.url);

    if (url.origin === self.location.origin) {
        // The manifest and icon define the installed app, so they must never go stale: network first,
        // cached copy only when there is no connection.
        if (url.pathname.endsWith('manifest.webmanifest') || url.pathname.endsWith('icon.svg')) {
            event.respondWith(
                fetch(request)
                    .then((response) => {
                        const copy = response.clone();
                        caches.open(SHELL).then((cache) => cache.put(request, copy)).catch(() => {});
                        return response;
                    })
                    .catch(() => caches.match(request)),
            );
            return;
        }
        if (request.mode === 'navigate') {
            // Network first, so a new version of the app arrives on the next load; the cached shell is
            // only the fallback when there is no connection.
            event.respondWith(
                fetch(request)
                    .then((response) => {
                        const copy = response.clone();
                        caches.open(SHELL).then((cache) => cache.put('./index.html', copy)).catch(() => {});
                        return response;
                    })
                    .catch(() => caches.match('./index.html')),
            );
            return;
        }
        event.respondWith(cacheFirst(request, SHELL, false));
        return;
    }

    // Quran text and recitation audio: cache first, so an opened surah keeps working offline.
    if (url.hostname === 'api.quran.com' || url.hostname === 'verses.quran.com') {
        event.respondWith(cacheFirst(request, DATA, true));
    }
});
