/*
 * Classora service worker: makes the site installable and opens it when offline.
 *  - Pages: network first; offline → the last good app shell (or a short offline page).
 *  - /assets/* (file names change with every build): cache first.
 *  - /images/*, /icons/*: cached, refreshed in the background.
 *  - The API (/api/…) is NEVER cached: answers, fees and marks always come from the server.
 */
const VERSION = "classora-v1"
const SHELL = `${VERSION}-shell`
const STATIC = `${VERSION}-static`
const OFFLINE_HTML =
  '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title>' +
  '<body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;background:#f6f8fb;color:#12223f">' +
  '<div style="max-width:420px;padding:24px;text-align:center"><h1 style="font-size:22px">You are offline</h1>' +
  "<p>Check your internet connection. This page opens again as soon as you are back online.</p>" +
  '<button onclick="location.reload()" style="padding:10px 18px;border:0;border-radius:8px;background:#533afd;color:#fff;font-weight:600">Try again</button></div>'

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.put("/__offline", new Response(OFFLINE_HTML, { headers: { "content-type": "text/html; charset=utf-8" } }))))
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", (event) => {
  const req = event.request
  if (req.method !== "GET") return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/internal/") || url.pathname.startsWith("/.well-known/") || url.pathname === "/healthz") return

  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone()
            caches.open(SHELL).then((c) => c.put("/__shell", copy))
          }
          return res
        })
        .catch(async () => (await caches.match("/__shell")) || (await caches.match("/__offline"))),
    )
    return
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone()
              caches.open(STATIC).then((c) => c.put(req, copy))
            }
            return res
          }),
      ),
    )
    return
  }

  if (url.pathname.startsWith("/images/") || url.pathname.startsWith("/icons/")) {
    event.respondWith(
      caches.open(STATIC).then(async (c) => {
        const hit = await c.match(req)
        const fresh = fetch(req)
          .then((res) => {
            if (res.ok) c.put(req, res.clone())
            return res
          })
          .catch(() => hit)
        return hit || fresh
      }),
    )
  }
})
