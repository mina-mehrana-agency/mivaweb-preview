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

/** A stalled connection is dropped and tried again instead of holding the page. */
async function pull(url, wait, tries, options) {
  for (let i = 1; ; i++) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), wait * i);
    try {
      const res = await fetch(url, { ...options, signal: stop.signal });
      return { ok: res.ok, data: await res.arrayBuffer() };
    } catch (e) {
      if (i >= tries) throw e;
    } finally {
      clearTimeout(timer);
    }
  }
}

const MAP = `${BASE}v/map`;
const openMap = async (key, data) => JSON.parse(new TextDecoder().decode(await plain(key, data, 'map')));

/** The list of files: the newest one, or within moments the last one seen when the network is slow. */
async function readMap(key) {
  const box = await caches.open(STORE);
  if (!map) {
    const last = await box.match(MAP);
    if (last) map = await openMap(key, await last.arrayBuffer()).catch(() => undefined);
  }
  let got;
  try {
    got = await (map ? pull(MAP, 2500, 1, { cache: 'no-cache' }) : pull(MAP, 8000, 3, { cache: 'no-cache' }));
    if (!got.ok) throw new Error('map');
  } catch (e) {
    if (map) return;
    throw e;
  }
  try {
    map = await openMap(key, got.data);
  } catch {
    // The password has been changed since: ask for it again.
    map = undefined;
    await caches.delete(STORE);
    await db('readwrite', (s) => s.delete('key'));
    return;
  }
  await box.put(MAP, new Response(got.data));
  const keep = new Set([MAP, ...Object.values(map).map(([name]) => `${BASE}v/${name}`)]);
  for (const r of await box.keys()) if (!keep.has(new URL(r.url).pathname)) await box.delete(r);
}

async function answer(request, path) {
  const key = await db('readonly', (s) => s.get('key'));
  if (!key) return fetch(request);
  if (!map || request.mode === 'navigate') await readMap(key);
  if (!map) return fetch(request);
  if (map[`${path}/index.html`]) return Response.redirect(`${BASE}${path}/`, 301);
  const name = path === '' || path.endsWith('/') ? `${path}index.html` : path;
  const entry = map[name];
  if (!entry) return request.mode === 'navigate' ? new Response('404', { status: 404 }) : fetch(request);
  const url = `${BASE}v/${entry[0]}`;
  const box = await caches.open(STORE);
  let data = await (await box.match(url))?.arrayBuffer();
  if (!data) {
    const got = await pull(url, 10000, 4);
    if (!got.ok) return new Response('404', { status: 404 });
    data = got.data;
    await box.put(url, new Response(data));
  }
  return new Response(await plain(key, data, name), { headers: { 'content-type': entry[1] } });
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
