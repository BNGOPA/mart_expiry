// 서비스 워커: 앱 파일을 폰에 저장해 두고 오프라인(매장 안 통신 약한 곳)에서도 열리게 한다.
//
// ★ 앱 파일을 수정해서 다시 배포할 때는 아래 CACHE_VERSION 숫자를 꼭 올릴 것.
//   (올리지 않으면 폰에는 예전 파일이 계속 보인다)
const CACHE_VERSION = 4;
const CACHE_NAME = `mart-expiry-v${CACHE_VERSION}`;

const APP_FILES = [
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/storage.js',
  './js/koreanSearch.js',
  './js/scanner.js',
  './js/dateUtil.js',
  './js/platform.js',
  './js/dateDial.js',
  './js/ui/dom.js',
  './js/ui/status.js',
  './js/ui/expiryPicker.js',
  './js/ui/backNav.js',
  './js/views/registerView.js',
  './js/views/inventoryView.js',
  './js/views/productsView.js',
  './vendor/html5-qrcode.min.js',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_FILES.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys.filter((k) => k.startsWith('mart-expiry-') && k !== CACHE_NAME).map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

// 캐시 우선: 저장된 파일을 바로 보여 주고, 없으면 네트워크에서 받는다.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(req, { ignoreSearch: true });
      if (cached) return cached;
      try {
        return await fetch(req);
      } catch (err) {
        // 오프라인에서 주소를 직접 연 경우 → 앱 첫 화면
        if (req.mode === 'navigate') {
          const shell = await cache.match('./index.html');
          if (shell) return shell;
        }
        throw err;
      }
    })(),
  );
});
