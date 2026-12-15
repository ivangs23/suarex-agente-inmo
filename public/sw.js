// Service worker del panel: lo hace instalable en el móvil y muestra las notificaciones.
// No guarda nada en caché: el panel siempre trabaja con datos frescos del servidor.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

// Necesario para que el navegador ofrezca instalarlo; deja pasar todo a la red.
self.addEventListener("fetch", () => {});

// Al pulsar una notificación: si el panel está abierto, se enfoca y abre el contacto; si no, se abre.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = e.notification.data?.url ?? "/app";
  e.waitUntil(
    (async () => {
      const ventanas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const panel = ventanas.find((v) => new URL(v.url).pathname === "/app");
      if (panel) {
        await panel.focus();
        panel.postMessage({ tipo: "abrir", url });
      } else await self.clients.openWindow(url);
    })(),
  );
});
