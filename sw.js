/* Opens the locked preview: every file of the site is stored encrypted under v/ and is decrypted here, in the browser. */
const BASE = '/mivaweb-preview/';
const STORE = 'mivaweb-preview';
let map;

const db = (mode, act) =>
  new Promise((done, fail) => {
    const open = indexedDB.open(STORE, 1);
    open.onupgradeneeded = () => open.result.createObjectStore('keys');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const ask = act(open.result.transaction('keys', mode).objectStore('keys'));
      ask.onsuccess = () => (open.result.close(), done(ask.result));
      ask.onerror = () => (open.result.close(), fail(ask.error));
    };
  });

/** The first 12 bytes are the nonce. The path is authenticated too, so files cannot be swapped. */
const plain = (key, data, path) =>
  crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.slice(0, 12), additionalData: new TextEncoder().encode(path) }, key, data.slice(12));

async function readMap(key) {
  const res = await fetch(`${BASE}v/map`, { cache: 'no-cache' });
  if (!res.ok) throw new Error('map');
  const data = await res.arrayBuffer();
  try {
    map = JSON.parse(new TextDecoder().decode(await plain(key, data, 'map')));
  } catch {
    // The password has been changed since: ask for it again.
    map = undefined;
    await db('readwrite', (s) => s.delete('key'));
    return;
  }
  const keep = new Set(Object.values(map).map(([name]) => `${BASE}v/${name}`));
  const box = await caches.open(STORE);
  for (const r of await box.keys()) if (!keep.has(new URL(r.url).pathname)) await box.delete(r);
}

async function answer(request, path) {
  const key = await db('readonly', (s) => s.get('key'));
  if (!key) return fetch(request);
  if (!map || request.mode === 'navigate') {
    try {
      await readMap(key);
    } catch (e) {
      if (!map) throw e;
    }
  }
  if (!map) return fetch(request);
  if (map[`${path}/index.html`]) return Response.redirect(`${BASE}${path}/`, 301);
  const name = path === '' || path.endsWith('/') ? `${path}index.html` : path;
  const entry = map[name];
  if (!entry) return request.mode === 'navigate' ? new Response('404', { status: 404 }) : fetch(request);
  const url = `${BASE}v/${entry[0]}`;
  const box = await caches.open(STORE);
  let res = await box.match(url);
  if (!res) {
    res = await fetch(url);
    if (!res.ok) return res;
    await box.put(url, res.clone());
  }
  return new Response(await plain(key, await res.arrayBuffer(), name), { headers: { 'content-type': entry[1] } });
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.pathname.startsWith(BASE)) return;
  const path = decodeURIComponent(url.pathname.slice(BASE.length));
  if (path === 'sw.js' || path.startsWith('v/')) return;
  e.respondWith(answer(e.request, path));
});
