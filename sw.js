'use strict';

// App shell and Quran data are cached separately: the shell updates with the app, the data keeps every
// surah and recitation a reader has already opened so the app works with no connection.

const VERSION = 'quran-v107';
const SHELL = `${VERSION}-shell`;
// The data cache has a fixed name so downloaded surahs and recitations survive every
// app update; older per-version data caches are migrated below, then purged.
const DATA = 'quran-data';
const SHELL_FILES = [
    './',
    './index.html',
    './manifest.webmanifest',
    './icon.svg',
    './icon-192.png',
    './icon-512.png',
    './icon-maskable-512.png',
    './badge-96.png',
    './amiri-quran.woff2',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL)
            .then((cache) => cache.addAll(SHELL_FILES))
            .then(() => self.skipWaiting()),
    );
});

async function migrateDataCaches(keys) {
    // One-time move: surahs and recitations saved by older versions (quran-vN-data)
    // are copied into the fixed data cache, then the old cache is deleted.
    const target = await caches.open(DATA);
    for (const key of keys) {
        if (!key.endsWith('-data') || key === DATA) continue;
        try {
            const oldCache = await caches.open(key);
            const requests = await oldCache.keys();
            for (const request of requests) {
                if (await target.match(request)) continue;
                const response = await oldCache.match(request);
                if (response) await target.put(request, response);
            }
        } catch (error) { /* a failed copy must not block activation */ }
        await caches.delete(key);
    }
}

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches.keys()
            .then(async (keys) => {
                await migrateDataCaches(keys);
                // Old shell caches are purged; the fixed '-data' cache survives every update:
                // it is exactly what a reader expects to keep offline.
                await Promise.all(keys.filter((key) => key !== SHELL && key !== DATA && !key.endsWith('-data')).map((key) => caches.delete(key)));
            })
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
    if (url.hostname === 'api.quran.com' || url.hostname === 'verses.quran.com' || url.hostname === 'everyayah.com') {
        event.respondWith(cacheFirst(request, DATA, true));
    }
});

/* Push notifications: payload comes from the shared push Worker; tap opens the app. */
self.addEventListener('push', (event) => {
    let data = {};
    try { data = event.data ? event.data.json() : {}; } catch (error) {
        try { data = { body: event.data ? event.data.text() : '' }; } catch (error2) { data = {}; }
    }
    const title = typeof data.title === 'string' && data.title ? data.title : 'القرآن الكريم';
    event.waitUntil(self.registration.showNotification(title, {
        body: typeof data.body === 'string' ? data.body : '',
        tag: typeof data.tag === 'string' ? data.tag : 'quran',
        icon: './icon-192.png',
        badge: './badge-96.png',
        dir: 'rtl',
        lang: 'ar',
        data: { url: typeof data.url === 'string' ? data.url : './' },
    }).then(() => self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        .then((list) => { for (const client of list) client.postMessage({ type: 'quran-push-shown', title }); })));
});

self.addEventListener('notificationclick', (event) => {
    event.notification.close();
    const target = (event.notification.data && event.notification.data.url) || './';
    event.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
            for (const client of list) {
                if (client.url.includes(self.location.origin)) {
                    client.focus();
                    if (client.navigate) client.navigate(target);
                    return undefined;
                }
            }
            return self.clients.openWindow(target);
        }),
    );
});
