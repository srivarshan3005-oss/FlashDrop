import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };

/** Emits sw.js with the exact list of built files to precache, so the app shell works offline. */
function serviceWorker(): Plugin {
  let base = '/';
  return {
    name: 'flashdrop-sw',
    apply: 'build',
    configResolved(c) { base = c.base; },
    generateBundle(_o, bundle) {
      const files = Object.keys(bundle).filter((f) => !f.endsWith('.map'));
      const extra = ['manifest.webmanifest', 'favicon.svg', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
      const urls = ['', ...new Set([...files, ...extra])].map((f) => base + f);
      const version = createHash('sha256').update(files.map((f) => { const b = bundle[f]; return f + ('code' in b ? b.code : String((b as { source: string | Uint8Array }).source)); }).join('|')).digest('hex').slice(0, 12);
      const src = `const VERSION=${JSON.stringify(version)};
const CACHE='flashdrop-'+VERSION;
const ASSETS=${JSON.stringify(urls)};
self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(ASSETS.map(u=>new Request(u,{cache:'reload'})))));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('flashdrop-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});
self.addEventListener('message',e=>{if(e.data==='SKIP_WAITING')self.skipWaiting();});
self.addEventListener('fetch',e=>{
  const r=e.request;
  if(r.method!=='GET'||new URL(r.url).origin!==location.origin)return;
  e.respondWith(caches.match(r,{ignoreSearch:true,ignoreVary:true}).then(hit=>hit||(r.mode==='navigate'?caches.match(${JSON.stringify(base)}):null)||fetch(r)));
});
`;
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: src });
    },
  };
}

export default defineConfig({
  base: '/FlashDrop/',
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  build: { target: 'es2022', assetsInlineLimit: 0, sourcemap: false },
  plugins: [serviceWorker()],
  test: { include: ['tests/unit/**/*.test.ts'], environment: 'node' },
});
