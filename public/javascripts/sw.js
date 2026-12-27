// Homepost's service worker, served at /sw.js (routes/shareTarget.js) and registered by
// composer.js. It does one thing: it catches the share target's POST /share
// (public/site.webmanifest), keeps the shared photos on the device and opens the composer, which
// picks them up. Every other request goes to the network as if there were no worker: no page or
// response is cached, so a deploy never serves a stale page.
//
// The photos sit in Cache Storage (SHARED_CACHE) until the composer takes them (composer.js reads
// the same cache) or, at most an hour later, the next time this worker runs.
const SHARED_CACHE = "homepost-shared-photos";
const SHARED_PATH = "/__shared-photo/";
const MAX_AGE_MS = 60 * 60 * 1000;
const TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const MAX_PHOTOS = 4;
const PARAMS = ["title", "text", "url"];

self.addEventListener("install", function () {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(Promise.all([self.clients.claim(), removeExpired()]));
});

// Removes the photos shared more than an hour ago
function removeExpired() {
  return caches.open(SHARED_CACHE).then(function (cache) {
    return cache.keys().then(function (keys) {
      return Promise.all(
        keys.map(function (key) {
          return cache.match(key).then(function (res) {
            const at = res ? Number(res.headers.get("X-Shared-At")) : 0;
            if (!(Date.now() - at < MAX_AGE_MS)) return cache.delete(key);
          });
        }),
      );
    });
  });
}

// Keeps the shared photos, then sends the browser to GET /share with the text, title and url as
// the GET share target sends them
function receiveShare(request) {
  return request
    .formData()
    .catch(function () {
      return new FormData();
    })
    .then(function (data) {
      const files = data
        .getAll("files")
        .filter(function (file) {
          return typeof file !== "string" && TYPES.indexOf(file.type) !== -1;
        })
        .slice(0, MAX_PHOTOS);
      const at = String(Date.now());
      return caches
        .open(SHARED_CACHE)
        .then(function (cache) {
          return Promise.all(
            files.map(function (file, i) {
              const headers = {
                "Content-Type": file.type,
                "X-Shared-At": at,
                "X-File-Name": encodeURIComponent(file.name || "photo"),
              };
              return cache.put(
                SHARED_PATH + at + "-" + i,
                new Response(file, { headers: headers }),
              );
            }),
          );
        })
        .then(function () {
          const query = new URLSearchParams();
          PARAMS.forEach(function (name) {
            const value = data.get(name);
            if (typeof value === "string" && value) query.set(name, value);
          });
          const search = query.toString();
          return Response.redirect(
            new URL("/share" + (search ? "?" + search : ""), self.location.origin).href,
            303,
          );
        });
    });
}

self.addEventListener("fetch", function (event) {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === "POST" && url.pathname === "/share") {
    event.respondWith(receiveShare(request));
    event.waitUntil(removeExpired());
  } else if (request.mode === "navigate") {
    event.waitUntil(removeExpired());
  }
});
