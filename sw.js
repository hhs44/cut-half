/**
 * Service Worker —— 「切得刚刚好」（构建产物 a11fa4219d3a）
 *
 * 本文件由 scripts/gen-pwa.mjs 生成，**不要手改**。
 *
 * 缓存策略：
 *   · 缓存名带版本号（cut-half-a11fa4219d3a）→ 每次发布都是新缓存；
 *   · activate 时删掉**所有**旧版本缓存 → 旧 chunk / 旧 html 一律不再被用上
 *     （这是「主人手机上卡在旧 bundle」那个坑的正面解法）；
 *   · html（导航请求）走 **network-first**：联网时永远拿新版入口，
 *     拿不到才回落缓存（离线可开）；
 *   · 带哈希名的 assets / audio 走 **cache-first**：命中即用（快 + 离线可用），
 *     未命中再走网络并写回当前版本缓存。
 *
 * 相对路径（./）：Pages 子路径与 itch 包根都能用同一份产物。
 */

const VERSION = 'a11fa4219d3a';
const CACHE = 'cut-half-' + VERSION;

const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
  "./icons/apple-touch-icon.png",
  "./assets/BitmapFont-BO-vDLlO.js",
  "./assets/index-DPvDhGhO.js",
  "./assets/ui/achievements.png",
  "./assets/ui/endless.png",
  "./assets/ui/game.png",
  "./assets/ui/levelselect.png",
  "./assets/ui/menu.png",
  "./assets/ui/panel.png",
  "./assets/webworkerAll-Ca3NNG4z.js",
  "./audio/bgm.wav",
  "./audio/fail.wav",
  "./audio/knife-t0.wav",
  "./audio/knife-t1.wav",
  "./audio/knife-t2.wav",
  "./audio/knife-t3.wav",
  "./audio/knife-t4.wav",
  "./audio/knife.wav",
  "./audio/perfect-t0.wav",
  "./audio/perfect-t1.wav",
  "./audio/perfect-t2.wav",
  "./audio/perfect.wav",
  "./audio/tick.wav",
  "./favicon.ico",
  "./favicon.svg"
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      // 单个资源失败不至于让整个 SW 装不上（逐个 add，失败就跳过）
      await Promise.all(
        PRECACHE.map(async (url) => {
          try {
            await cache.add(new Request(url, { cache: 'reload' }));
          } catch (err) {
            console.warn('[sw] 预缓存失败：', url, err);
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // **旧缓存全删**（含旧版本的 html / chunk）
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)));
      await self.clients.claim();
      // 通知客户端：有新版了（页面在 controllerchange 时自己刷新）
      const clients = await self.clients.matchAll({ type: 'window' });
      for (const client of clients) client.postMessage({ type: 'SW_UPDATED', version: VERSION });
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

const isHtml = (request) =>
  request.mode === 'navigate' ||
  (request.headers.get('accept') || '').includes('text/html');

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // html：network-first（拿不到再回落缓存）
  if (isHtml(request)) {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(request);
          const cache = await caches.open(CACHE);
          cache.put('./index.html', fresh.clone());
          return fresh;
        } catch (err) {
          const cache = await caches.open(CACHE);
          const cached = (await cache.match('./index.html')) || (await cache.match(request));
          if (cached) return cached;
          return new Response('离线且没有缓存', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        }
      })(),
    );
    return;
  }

  // 静态资源：cache-first（命中即用，未命中走网络并写回当前版本缓存）
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(request);
      if (hit) return hit;
      try {
        const res = await fetch(request);
        if (res && res.ok && res.type === 'basic') cache.put(request, res.clone());
        return res;
      } catch (err) {
        const fallback = await cache.match(request, { ignoreSearch: true });
        if (fallback) return fallback;
        return new Response('', { status: 504 });
      }
    })(),
  );
});
