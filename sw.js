/* сначала сеть, чтобы обновления приходили сразу; без интернета — сохранённая копия страницы.
   Задачи и таблица сюда не попадают: кэшируются только файлы самого сайта. */
const CACHE = "taskmap-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    /* no-cache: иначе телефон до десяти минут показывает старую версию */
    fetch(e.request.url, { cache: "no-cache", credentials: "same-origin" }).then(res => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => caches.match(e.request))
  );
});
