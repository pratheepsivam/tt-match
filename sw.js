/* TT Match - offline support: keeps the app's own files on the phone so it opens without internet.
 * Bump VERSION when any file changes, so phones fetch the new files. */
const VERSION = "tt-match-2";
const FILES = [
  "./", "index.html", "css/app.css", "manifest.webmanifest",
  "js/app.js", "js/vision.js", "js/frames.js", "js/table.js", "js/scoring.js", "js/scoreboard.js", "js/store.js", "js/worker.js",
  "js/serves.js", "lib/opencv.js", "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];
self.addEventListener("install", (e) => {
  // "reload": straight from the website, not an older copy the browser kept
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== "GET" || u.origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then((hit) => hit || fetch(e.request)));
});
