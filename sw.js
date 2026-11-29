'use strict';

// App shell and Quran data are cached separately: the shell updates with the app, the data keeps every
// surah and recitation a reader has already opened so the app works with no connection.

const VERSION = 'quran-v1';
const SHELL = `${VERSION}-shell`;
const DATA = `${VERSION}-data`;
const SHELL_FILES = [
    './',
    './index.html',
    './manifest.webmanifest',
    './icon-192.png',
    './icon-512.png',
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
            .then((keys) => Promise.all(keys.filter((key) => !key.startsWith(VERSION)).map((key) => caches.delete(key))))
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
        if (request.mode === 'navigate') {
            event.respondWith(
                caches.match('./index.html').then((hit) => hit || fetch(request)),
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
