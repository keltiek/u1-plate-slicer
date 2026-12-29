// SPDX-License-Identifier: AGPL-3.0-only
// Static application cache only. Files submitted to the slicer never reach
// this service worker. Source downloads stay separate and on demand.
const prefix = 'u1-plate-v1-';
const cacheName = prefix + revision;
const binary = path => path === 'slic3r.wasm' || path === 'slic3r-u1.wasm';
const binaryCache = 'u1-wasm-v1';
async function resource(path) {
  const res = await fetch(path, {
    credentials: 'omit', mode: 'same-origin', redirect: 'error', integrity: resources[path],
    cache: 'no-cache'
  });
  if (!res.ok) throw Error('Incomplete offline bundle.');
  return res;
}

// Chromium may give a third-party frame only a few MB of persistent
// storage. Compress the verified engine once and share it across UI updates.
// The page's SRI check always applies to the *uncompressed* module.
async function ensureBinary(binary) {
  const cache = await caches.open(binaryCache);
  const old = await cache.match(binary);
  if (old?.headers.get('X-Integrity') === resources[binary]) return old;
  const response = await resource(binary);
  const payload = await new Response(response.body.pipeThrough(new CompressionStream('gzip'))).blob();
  if (old) await cache.delete(binary);
  const fresh = new Response(payload, { headers: { 'X-Integrity': resources[binary] } });
  await cache.put(binary, fresh.clone());
  return fresh;
}

self.addEventListener('install', event => event.waitUntil((async () => {
  const cache = await caches.open(cacheName);
  try {
    await Promise.all(Object.keys(resources).map(async path => {
      if (binary(path)) return ensureBinary(path);
      await cache.put(path, await resource(path));
    }));
    await self.skipWaiting();
  } catch (error) {
    await caches.delete(cacheName);
    throw error;
  }
})()));

self.addEventListener('activate', event => event.waitUntil((async () => {
  for (const key of await caches.keys()) {
    if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
  }
  await self.clients.claim();
})()));

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET' || !request.url.startsWith(self.registration.scope)) return;
  const path = request.url.slice(self.registration.scope.length);
  if (!Object.hasOwn(resources, path)) return;
  event.respondWith((async () => {
    if (binary(path)) {
      const packed = await ensureBinary(path);
      return new Response(packed.body.pipeThrough(new DecompressionStream('gzip')), {
        headers: { 'Content-Type': 'application/wasm' }
      });
    }
    const cache = await caches.open(cacheName);
    const saved = await cache.match(path);
    if (saved) return saved;
    const fresh = await resource(path);
    await cache.put(path, fresh.clone()).catch(() => {});
    return fresh;
  })().catch(() => resource(path)));
});
