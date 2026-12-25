// Offline support. Models and libraries are large and change only with a new CACHE version, so they
// are served cache-first. Everything else is network-first with a short timeout, falling back to the
// cache on a slow or missing connection. Live data (/data/) is never cached.

const CACHE = 'learning-buddy-v2';
const NETWORK_TIMEOUT_MS = 3000;
const LARGE = /\/(models|lib)\//;
// Keep in sync with src/ (tests/sw.test.js checks this).
const SHELL = [
  './', 'index.html', 'intents.json', 'voices.json',
  'src/main.js', 'src/engine.js', 'src/live-data.js', 'src/speaker.js', 'src/microphone.js',
  'src/recorder-worklet.js', 'src/speech-engine.js', 'src/speech-worker.js', 'src/parental-gate.js',
  'src/app-actions.js', 'src/conversation.js', 'src/recording-tests.js', 'src/view.js',
  'src/sounds.js', 'src/preferences.js', 'src/audio-output.js',
];

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(CACHE);
  await cache.addAll(SHELL);
  // Each voice's manifest (written by tools/generate_voices.py) lists its clips. Clips are optional (the
  // device voice covers missing ones), so a voice that is not generated yet must not fail the install.
  const { options } = await (await cache.match('voices.json')).json();
  await Promise.allSettled(options.filter(voice => voice.engine !== 'device').map(async voice => {
    const response = await fetch(`audio/${voice.id}/manifest.json`);
    if (!response.ok) return;
    const clips = Object.keys(await response.json()).map(id => `audio/${voice.id}/${id}.mp3`);
    await Promise.allSettled(clips.map(url => cache.add(url)));
  }));
  await self.skipWaiting();
})()));

self.addEventListener('activate', event => event.waitUntil((async () => {
  const names = await caches.keys();
  await Promise.all(names.filter(name => name !== CACHE).map(name => caches.delete(name)));
  await self.clients.claim();
})()));

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/data/')) return;
  event.respondWith(LARGE.test(url.pathname) ? cacheFirst(event) : networkFirst(event));
});

async function cacheFirst(event) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(event.request, { ignoreSearch: true });
  if (hit) return hit;
  const response = await fetch(event.request);
  if (response.status === 200) event.waitUntil(cache.put(event.request, response.clone()));
  return response;
}

async function networkFirst(event) {
  const cache = await caches.open(CACHE);
  const controller = new AbortController();
  // The timeout covers only the wait for headers; a slow body is fine once the server has answered.
  const timer = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
  try {
    const response = await fetch(event.request, { signal: controller.signal });
    if (response.status === 200) event.waitUntil(cache.put(event.request, response.clone()));
    return response;
  } catch (error) {
    const hit = await cache.match(event.request, { ignoreSearch: true });
    if (hit) return hit;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
