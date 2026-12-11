/* Service Worker：让页面可离线运行、可作为 PWA 安装。
 * 策略：stale-while-revalidate —— 先用缓存秒开，同时后台更新。
 * 同时缓存 CDN 上的 three.js / MediaPipe / 字体（首次联网访问后即可离线使用）。
 * 改了 index.html 后，把 VERSION 加 1 以淘汰旧缓存。 */
const VERSION = 'v16';   // 自托管资源与梦幻圣诞一并更新，版本号高于两边（v3 / v5）以淘汰旧缓存
const CACHE = 'star-tree-' + VERSION;
const SHELL = ['./', './index.html', './dream.js', './manifest.webmanifest', './icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('star-tree-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || !req.url.startsWith('http')) return;
  // 页面本身：网络优先（保证改代码后刷新就是新版），断网时回退缓存
  if (req.mode === 'navigate'){
    e.respondWith(
      fetch(req).then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res; })
        .catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
    );
    return;
  }
  e.respondWith(
    caches.open(CACHE).then(async cache => {
      const cached = await cache.match(req, { ignoreSearch: true });   // ?n=… 之类参数不影响命中
      const net = fetch(req).then(res => {
        if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});
