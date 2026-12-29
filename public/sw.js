// The app's files are kept on the device and served from there, so it opens at once even on slow market wifi.
// V and HASH are filled in by scripts/stamp.mjs on every build: any change in the files gives a new V, the browser then installs
// the new version in the background and the page reloads itself when no bill is open (see the end of src/main.js).
const V = 'shop-v99-aa282054';
const HASH = {"./":"9982c39268a92038a09260b3c4627b4eabe9716c82c1d3392c8d2c4b2e0f6fa3","app.js":"2be5e0f658531414b091a1b3e0e0cf9bb65b864eb1578781e0c0bf17bfa37950"};
const FONTS = 'fonts-1';
const SHELL = ['./', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
async function install() {
  const c = await caches.open(V);
  await Promise.all(SHELL.map(async u => {
    const r = await fetch(new Request(u, { cache: 'reload' }));
    if (!r.ok) throw new Error(u + ' ' + r.status);
    // right after a release the host can still hand out the old file for a moment: don't keep it under the new name, try again later
    if (HASH[u] && hex(await crypto.subtle.digest('SHA-256', await r.clone().arrayBuffer())) !== HASH[u]) throw new Error(u + ' is not the released file yet');
    await c.put(u, r);
  }));
  await self.skipWaiting();
}
self.addEventListener('install', e => e.waitUntil(install()));
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== V && k !== FONTS).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
const keepFont = async req => {
  const hit = await caches.match(req); if (hit) return hit;
  const r = await fetch(req); if (r.ok || r.type === 'opaque') { const c = await caches.open(FONTS); c.put(req, r.clone()); } return r;
};
const fromShell = async req => {
  const c = await caches.open(V);
  return (await c.match(req.mode === 'navigate' ? './' : req, { ignoreSearch: true })) || fetch(req);
};
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const u = new URL(e.request.url);
  if (/fonts\.(googleapis|gstatic)\.com$/.test(u.hostname)) e.respondWith(keepFont(e.request));
  else if (u.origin === location.origin && u.href.startsWith(self.registration.scope)) e.respondWith(fromShell(e.request)); // Firebase and the LINE bot go straight to the network
});
