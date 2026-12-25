// Arkestra's push service worker (scope /_arkestra/login/). A push carries its notice, sealed for this device. An empty
// one (the device gave its keys before that) asks the gate, with the login cookie, for the notices not shown yet.
const SEEN = "arkestra-push-seen";
const ICON = "/_arkestra/login/apple-touch-icon.png";

async function lastSeen() {
  try {
    const res = await (await caches.open(SEEN)).match("/seen");
    return res ? Number(await res.text()) || 0 : 0;
  } catch {
    return 0;
  }
}

async function remember(at) {
  try { await (await caches.open(SEEN)).put("/seen", new Response(String(at))); } catch {}
}

async function show(data) {
  let notices = [];
  try { if (data) notices = [data.json()]; } catch {}
  if (!notices.length) try {
    const res = await fetch(`/_arkestra/push/latest?since=${await lastSeen()}`, { credentials: "same-origin", cache: "no-store" });
    if (res.ok) notices = (await res.json()).notices ?? [];
  } catch {}
  // Every push must show something (browsers drop a site that stays silent); without a login there is no detail.
  if (!notices.length) {
    return self.registration.showNotification("Arkestra", { body: /^hu/.test(self.navigator.language) ? "Történt valami az egyik szobában." : "Something changed in a room.", tag: "arkestra", icon: ICON });
  }
  for (const n of notices) {
    await self.registration.showNotification(n.title, { body: n.body, tag: n.room ?? n.id, data: { room: n.room }, icon: ICON, renotify: true });
  }
  await remember(Math.max(...notices.map((n) => n.at)));
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
self.addEventListener("push", (event) => event.waitUntil(show(event.data)));
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const room = event.notification.data?.room;
  event.waitUntil((async () => {
    const open = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const phone = open.find((c) => new URL(c.url).pathname.startsWith("/_arkestra/m/"));
    if (phone) {
      if (room) phone.postMessage({ type: "open-room", room });
      return phone.focus();
    }
    const page = open.find((c) => new URL(c.url).origin === self.location.origin);
    if (page && !/iPhone|iPod|Android.+Mobile/.test(self.navigator.userAgent)) return page.focus();
    return self.clients.openWindow(room ? `/_arkestra/m/#t=${encodeURIComponent(room)}` : "/");
  })());
});
