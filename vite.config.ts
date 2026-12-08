/// <reference types="vitest/config" />
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * PWA：ビルド成果物の一覧を埋め込んだ service worker（sw.js）を出力する。
 * 初回に全ファイル（五線表示のライブラリを含む）を保存し、以後はオフラインで起動できる。
 */
function serviceWorker(): Plugin {
  return {
    name: 'choral-sw',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const version = Date.now().toString(36);
      const list = JSON.stringify(['./', ...files.filter((f) => f !== 'index.html').map((f) => `./${f}`), './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png']);
      const source = `// 自動生成（vite.config.ts）
const CACHE = 'choral-${version}';
const FILES = ${list};
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    // 画面は最新を優先し、オフラインなら保存版
    e.respondWith(fetch(req).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return r; }).catch(() => caches.match('./')));
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), serviceWorker()],
  server: { host: true, port: 5173 },
  // 五線表示ライブラリ（遅延読み込み・約1.2MB）だけが大きい
  build: { chunkSizeWarningLimit: 1400 },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
});
