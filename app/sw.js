/* 뮤즈 이음 – 오프라인 캐시 */
const VERSION = 'muse-ieum-v5';
const SHELL = [
  './',
  'index.html',
  'css/app.css',
  'js/app.js',
  'js/engine.js',
  'js/layout.js',
  'js/kids.js',
  'js/ocr.js',
  'assets/muse_logo.png',
  'manifest.webmanifest',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/apple-touch-icon.png',
  'vendor/tesseract.min.js',
  'vendor/worker.min.js',
  'vendor/jspdf.umd.min.js',
  'vendor/lang/eng.traineddata.gz',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 같은 출처 요청: 캐시 우선, 없으면 받아서 캐시 (tesseract-core 는 기기에 맞는 파일만 처음 쓸 때 저장)
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
      return res;
    }))
  );
});
