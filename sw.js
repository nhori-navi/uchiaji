/* うちあじ サービスワーカー 版 2
   オフラインでも開けるように、アプリのファイルを保存しておく仕組み。
   消すキャッシュは「uchiaji-」で始まるものだけ（ほかのアプリのものは触らない）。 */
const VERSION = '2';
const CACHE = 'uchiaji-v' + VERSION;
const ASSETS = [
  './',
  './index.html',
  './app.js?v=2',
  './style.css?v=2',
  './manifest.json?v=2',
  './icon-192.png?v=2',
  './icon-512.png?v=2',
  './icon-maskable-512.png?v=2'
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('uchiaji-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  if (!req.url.startsWith(self.registration.scope)) return;   // 自分のフォルダの外は触らない

  if (req.mode === 'navigate') {
    // 画面（index.html）は、まずネットから最新を取りにいき、だめなら保存分を出す
    e.respondWith(
      fetch(req).then(res => {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put('./index.html', copy));
        return res;
      }).catch(() => caches.open(CACHE).then(c => c.match('./index.html')))
    );
    return;
  }
  // そのほかのファイルは、保存分があればそれを使う
  e.respondWith(
    caches.open(CACHE).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.ok) c.put(req, res.clone());
      return res;
    })))
  );
});
