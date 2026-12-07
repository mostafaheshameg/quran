'use strict';

// App shell and Quran data are cached separately: the shell updates with the app, the data keeps every
// surah and recitation a reader has already opened so the app works with no connection.

const VERSION = 'quran-v183';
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
    './uthmanic-hafs.woff2',
];

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches.open(SHELL)
            // Each shell file is cached on its own: cache.addAll is atomic, so one 404 or network
            // blip would leave the whole shell cache empty and the app dead offline. allSettled
            // keeps the files that did arrive; the next update retries the rest.
            .then((cache) => Promise.allSettled(SHELL_FILES.map((file) => cache.add(file))))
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
                // This origin is shared with other apps on the same domain, so every cleanup below
                // touches only this app's own 'quran-' caches; anything else belongs to someone else.
                const own = keys.filter((key) => key.startsWith('quran-'));
                await migrateDataCaches(own);
                // Old shell caches are purged; the fixed '-data' cache survives every update:
                // it is exactly what a reader expects to keep offline.
                await Promise.all(own.filter((key) => key !== SHELL && key !== DATA && !key.endsWith('-data')).map((key) => caches.delete(key)));
                await trimAudio(await caches.open(DATA));
            })
            .then(() => self.clients.claim()),
    );
});

// Recitation audio is the only cache content that can grow without bound (a full mushaf is over
// a gigabyte), so passive listening is kept to a FIFO cap. Ayahs the reader explicitly saved for
// offline use are pinned by surah prefix and never evicted; the pins arrive from the app over
// postMessage and are persisted in the data cache itself so a worker restart keeps them.
const AUDIO_CAP = 900;
const PINS_REQUEST = new Request('https://quran.app/audio-pins');
let audioPins = null;
let audioPuts = 0;
let trimRunning = false;

function isAudioUrl(url) {
    return /\d{6}\.mp3($|\?)/.test(url.pathname);
}

async function readAudioPins(cache) {
    if (audioPins) return audioPins;
    audioPins = new Set();
    try {
        const response = await cache.match(PINS_REQUEST);
        const list = response ? await response.json() : [];
        if (Array.isArray(list)) for (const pin of list) audioPins.add(String(pin));
    } catch (error) { /* missing or unreadable pins mean nothing is protected yet */ }
    return audioPins;
}

async function writeAudioPins(cache) {
    try { await cache.put(PINS_REQUEST, new Response(JSON.stringify([...audioPins]))); } catch (error) { /* pins are a courtesy, never a failure */ }
}

async function trimAudio(cache) {
    if (trimRunning) return;
    trimRunning = true;
    try {
        const pins = await readAudioPins(cache);
        const keys = await cache.keys();
        const audioKeys = keys.filter((request) => isAudioUrl(new URL(request.url)) && !pins.has(new URL(request.url).pathname.split('/').pop().slice(0, 3)));
        let excess = audioKeys.length - AUDIO_CAP;
        for (let i = 0; i < audioKeys.length && excess > 0; i += 1, excess -= 1) {
            await cache.delete(audioKeys[i]);
        }
    } catch (error) { /* a failed trim retries on a later put */ }
    trimRunning = false;
}

function cacheFirst(request, cacheName, onlyFullResponses) {
    return caches.match(request).then((hit) => {
        if (hit) return hit;
        return fetch(request).then((response) => {
            const cacheable = onlyFullResponses ? response.status === 200 : response.ok;
            if (cacheable) {
                const copy = response.clone();
                const audio = isAudioUrl(new URL(request.url));
                caches.open(cacheName).then((cache) => cache.put(request, copy)).then(() => {
                    // The trim runs every 25 audio stores rather than on each one: counting cache
                    // keys is not free, and a small overshoot between trims is harmless.
                    if (audio && ++audioPuts % 25 === 0) trimAudio(cache);
                }).catch(() => {});
            }
            return response;
        });
    });
}

self.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.type !== 'quran-audio-pins' || !Array.isArray(data.surahs)) return;
    event.waitUntil((async () => {
        const cache = await caches.open(DATA);
        await readAudioPins(cache);
        for (const surah of data.surahs) audioPins.add(String(surah).padStart(3, '0'));
        await writeAudioPins(cache);
    })());
});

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
