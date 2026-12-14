// Service worker mínimo: permite instalar o Comando Live como app. Não guarda nada em cache (tudo é ao vivo).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
