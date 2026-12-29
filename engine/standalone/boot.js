// SPDX-License-Identifier: AGPL-3.0-only
// package.mjs prefixes the entry modules with this loader and constants.
// Fetch executable files only within the independently hosted web app.
// A project never affects the URL, raw bytes or privileges of a worker.
async function sha256(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

async function verified(file) {
  if (!Object.hasOwn(pins, file)) throw Error('Unknown asset.');
  const result = await fetch(file, {
    integrity: pins[file], credentials: 'omit', redirect: 'error', mode: 'same-origin'
  });
  if (!result.ok) throw Error('The slicer could not fetch its files.');
  return result.arrayBuffer();
}

// Offline support is best effort. Some browsers deny third-party storage.
// Every worker and model is integrity checked even without a service worker.
async function cacheReady() {
  try {
    const sw = navigator.serviceWorker;
    if (!sw) return false;
    const reg = await sw.register('./sw.js', { scope: './', updateViaCache: 'none' });
    if (reg.active) return true;
    const installing = reg.installing || reg.waiting;
    if (!installing) return false;
    return await new Promise(resolve => {
      const timer = setTimeout(() => resolve(false), 20000);
      function check() {
        if (installing.state === 'activated' || installing.state === 'redundant') {
          clearTimeout(timer);
          installing.removeEventListener('statechange', check);
          resolve(installing.state === 'activated');
        }
      }
      installing.addEventListener('statechange', check);
      check();
    });
  } catch {
    return false;
  }
}
const cached = cacheReady();

let assets;
function loadEngine(legacy = false, standard = false) {
  if (!self.crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')
    throw Error('The slicer needs an isolated browser page. Check browser settings or open U1 Plate Slicer directly.');
  // The worker and all native threads run the same verified static module.
  // Never create worker code from project content or a message.
  return assets ||= cached.then(async () => {
    const binary = legacy || standard || !pins['slic3r-u1.wasm'] ? 'slic3r.wasm' : 'slic3r-u1.wasm';
    const [js, wasm] = await Promise.all([verified(legacy ? 'worker-214.js' : standard ? 'worker-217.js' : 'worker.js'), verified(binary)]);
    return {
      module: URL.createObjectURL(new Blob([js], { type: 'text/javascript' })),
      binary: URL.createObjectURL(new Blob([wasm], { type: 'application/wasm' }))
    };
  }).catch(() => {
    assets = undefined;
    throw Error('Could not verify the local slicer. Reconnect and reload the page.');
  });
}
