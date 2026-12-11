import type { Plugin } from 'vite';
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { createHash, randomBytes } from 'node:crypto';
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

/**
 * The page's Content-Security-Policy only allows connections to itself. Add exactly the configured signaling origin
 * (http(s) for session creation, ws(s) for the relay socket) so the app can reach it, and nothing else.
 */
function signalingCsp(raw: string | undefined): Plugin {
  let extra = '';
  try {
    const u = new URL((raw ?? '').trim());
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    if (u.protocol === 'https:' || (u.protocol === 'http:' && local)) extra = ` ${u.origin} ${u.origin.replace(/^http/, 'ws')}`;
  } catch {
    /* not configured: the app shows a clear message instead */
  }
  return {
    name: 'flashdrop-signaling-csp',
    transformIndexHtml: (html) => html.replace("connect-src 'self'", `connect-src 'self'${extra}`),
  };
}

/**
 * Development server only. In `vite dev` every stylesheet is delivered as an injected <style> element, which the strict
 * `style-src 'self'` policy blocks (the page then renders as unstyled HTML). Instead of adding 'unsafe-inline', the dev
 * server gets a random per-start nonce: Vite stamps it on the <style> elements it injects, and exactly that nonce is
 * allowed in the dev page's policy. Production builds extract CSS to a real .css file and contain neither this nonce nor
 * any 'unsafe-inline'; `vite build` and `vite preview` never run this plugin.
 */
function devStyleNonce(nonce: string): Plugin {
  return {
    name: 'flashdrop-dev-style-nonce',
    apply: 'serve',
    transformIndexHtml: (html) =>
      html
        .replace("style-src 'self'", `style-src 'self' 'nonce-${nonce}'`)
        .replace("connect-src 'self'", "connect-src 'self' ws://localhost:* ws://127.0.0.1:*"),
  };
}

export default defineConfig(({ mode, command }) => {
  const dev = command === 'serve';
  const nonce = randomBytes(16).toString('base64');
  return {
    base: '/FlashDrop/',
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    // noise-handshake imports sodium-universal (native addon in Node). The browser needs the pure-JS implementation.
    resolve: { alias: { 'sodium-universal': 'sodium-javascript' } },
    build: { target: 'es2022', assetsInlineLimit: 0, sourcemap: false },
    html: dev ? { cspNonce: nonce } : undefined,
    plugins: [
      serviceWorker(),
      signalingCsp(loadEnv(mode, process.cwd(), 'VITE_').VITE_SIGNALING_URL ?? process.env.VITE_SIGNALING_URL),
      ...(dev ? [devStyleNonce(nonce)] : []),
    ],
    test: { include: ['tests/unit/**/*.test.ts'], environment: 'node', server: { deps: { inline: ['noise-handshake'] } } },
  };
});
