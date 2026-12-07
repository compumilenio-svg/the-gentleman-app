// Service worker mínimo: permite instalar la app. Siempre va a la red (los datos viven en el servidor).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', () => {});
