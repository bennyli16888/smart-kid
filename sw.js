/* 萌学园 offline support (v1.0).
 *
 * Strategy, chosen for a kids' app that must work on patchy wifi:
 * - App shell (HTML/CSS/JS/icons/voice manifest): precached on install,
 *   served stale-while-revalidate so the UI opens instantly offline and
 *   still picks up new versions after a deploy.
 * - Narration MP3s: NOT precached (915 files, ~14 MB even after the
 *   64 kbps re-encode). They are cached on first play, cache-first
 *   afterwards, and trimmed to the 250 most recently cached so the cache
 *   cannot grow without bound on a shared family tablet.
 * - Navigations: network first, falling back to the cached home page.
 *
 * Bump SHELL_CACHE on every release that changes a precached file;
 * activate() deletes older app caches. Served from the site root, so its
 * scope is the whole /smart-kid/ app.
 */
const CACHE_PREFIX = "smartkid-v";
const SHELL_CACHE = `${CACHE_PREFIX}1.0.0-shell`;
// Keep existing offline audio when only the app shell changes.
const AUDIO_CACHE = `${CACHE_PREFIX}0.9.0-audio`;
const MAX_AUDIO_ENTRIES = 250;
const AUDIO_PATH = new URL("audio/voices/", self.location).pathname;

const APP_SHELL = [
  "./",
  "index.html",
  "manifest.webmanifest",
  "css/style.css?v=0.9.0",
  "css/favicon.png?v=0.9.0",
  "js/data.js?v=0.3",
  "js/pictures.js?v=0.3",
  "js/characters.js?v=0.2",
  "js/audio.js?v=0.9.0",
  "js/app.js?v=1.0.0",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "icons/apple-touch-icon.png",
  "audio/voices/manifest.json?v=0.9.0"
];

// Same files as plain paths, so the fetch handler can recognise them
// regardless of the ?v= query string the page uses.
const SHELL_PATHS = new Set(
  APP_SHELL.map(path => new URL(path, self.location).pathname)
);

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then(cache => cache.addAll(
      APP_SHELL.map(path => new Request(path, { cache: "reload" }))
    ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== SHELL_CACHE && key !== AUDIO_CACHE)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

async function trimAudioCache() {
  const cache = await caches.open(AUDIO_CACHE);
  const keys = await cache.keys();
  for (const key of keys.slice(0, Math.max(0, keys.length - MAX_AUDIO_ENTRIES))) {
    await cache.delete(key);
  }
}

async function cachedAudioRange(response, range) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
  if (!match || (!match[1] && !match[2])) return null;
  const audio = await response.arrayBuffer();
  const size = audio.byteLength;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  }
  return new Response(audio.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": response.headers.get("Content-Type") || "audio/mpeg",
      "Content-Range": `bytes ${start}-${end}/${size}`,
      "Content-Length": String(end - start + 1)
    }
  });
}

async function serveAudio(request) {
  const cache = await caches.open(AUDIO_CACHE).catch(() => null);
  const cached = await cache?.match(request).catch(() => null);
  const range = request.headers.get("Range");
  if (range) {
    const partial = cached && !request.headers.has("If-Range")
      ? await cachedAudioRange(cached, range).catch(() => null)
      : null;
    return partial || fetch(request);
  }
  if (cached) return cached;
  const response = await fetch(request);
  if (cache && response.status === 200) {
    try {
      await cache.put(request, response.clone());
      await trimAudioCache();
    } catch { /* A cache write failure must not stop playback. */ }
  }
  return response;
}

function serveShell(event) {
  const cache = caches.open(SHELL_CACHE);
  const network = fetch(event.request);
  const update = network.then(async response => {
    if (response.ok) {
      const copy = response.clone();
      await (await cache).put(event.request, copy);
    }
  }).catch(() => {});
  event.waitUntil(update);
  event.respondWith(cache.then(store => store.match(event.request)).catch(() => null)
    .then(cached => cached || network));
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(async () => (await caches.open(SHELL_CACHE)).match("index.html"))
    );
    return;
  }
  if (url.pathname.startsWith(AUDIO_PATH) && url.pathname.endsWith(".mp3")) {
    event.respondWith(serveAudio(request));
    return;
  }
  if (SHELL_PATHS.has(url.pathname)) serveShell(event);
});
