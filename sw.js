// Service worker mínimo: permite instalar a Central da Taty como app. Não guarda nada em cache (tudo é ao vivo).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
