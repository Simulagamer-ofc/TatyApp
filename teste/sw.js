// Service worker do Comando Live: deixa instalar como app, mostra as notificações da Taty
// e uma tela própria de "sem internet" (no lugar da página de erro do Chrome). O resto é sempre ao vivo, sem cache.
const OFF = 'comando-live-offline-v1', ARQS = ['offline.html', 'icon-192.png', 'badge.png'];
self.addEventListener('install', (e) => { e.waitUntil(caches.open(OFF).then((c) => c.addAll(ARQS)).catch(() => {})); self.skipWaiting(); });
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== OFF) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', (e) => {
  const r = e.request, u = new URL(r.url);
  if (r.mode === 'navigate') { e.respondWith(fetch(r).catch(() => caches.match('offline.html'))); return; }
  if (u.origin === location.origin && ARQS.some((a) => u.pathname.endsWith('/' + a)) && r.method === 'GET')
    e.respondWith(fetch(r).catch(() => caches.match(r)));
});
// tocou na notificação: abre (ou traz pra frente) o Comando Live
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const abas = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of abas) if (c.url.startsWith(self.registration.scope)) { await c.focus(); if (e.notification.data?.aba) c.postMessage({ abrir: e.notification.data.aba }); return; }
    await self.clients.openWindow(self.registration.scope + (e.notification.data?.aba ? '#' + e.notification.data.aba : ''));
  })());
});
