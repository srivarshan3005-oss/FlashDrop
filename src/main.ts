import './ui/styles.css';
import { h, icon, clear, toastAction } from './ui/dom';
import type { Screen } from './ui/components';
import { aboutScreen, helpScreen, historyDetailScreen, historyScreen, homeScreen, pairScreen, privacyScreen, receiveScreen, scanScreen, sendScreen, settingsScreen, transferScreen } from './ui/screens';
import { state, subscribe, updateSettings } from './app/session';
import { parseJoinHash } from './core/signal-link';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}
let installEvent: BeforeInstallPromptEvent | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installEvent = e as BeforeInstallPromptEvent;
  current?.update?.();
});
window.addEventListener('appinstalled', () => {
  installEvent = null;
  current?.update?.();
});
const installer = () => (installEvent ? async () => { await installEvent!.prompt(); installEvent = null; current?.update?.(); } : null);

/* theme */
function applyTheme() {
  const t = state.settings.theme;
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

const NAV: [string, string, string][] = [
  ['/', 'Home', 'home'],
  ['/send', 'Send', 'send'],
  ['/receive', 'Receive', 'receive'],
  ['/history', 'History', 'history'],
  ['/settings', 'Settings', 'settings'],
];
const MORE: [string, string, string][] = [
  ['/pair', 'Pair devices', 'link'],
  ['/privacy', 'Privacy', 'shield'],
  ['/help', 'Help', 'help'],
  ['/about', 'About', 'info'],
];

const main = h('main', { class: 'main', id: 'main' });
let current: Screen | null = null;
let currentPath = '';

/** A phone camera app (or a pasted link) opened a FlashDrop join link. Take the token out of the URL right away. */
function joinLinkScreen(): Screen {
  const info = parseJoinHash(location.hash);
  if (info) state.pendingJoin = info;
  history.replaceState(null, '', `${location.pathname}${location.search}#/receive`);
  return receiveScreen();
}

function route(): Screen {
  const hash = location.hash.replace(/^#/, '') || '/';
  const [, a, b] = hash.split('/');
  switch (a ?? '') {
    case '': return homeScreen(installer);
    case 'send': return sendScreen();
    case 'receive': return receiveScreen();
    case 'pair': return pairScreen();
    case 'scan': return scanScreen();
    case 'join': return joinLinkScreen();
    case 'transfer': return transferScreen();
    case 'history': return b ? historyDetailScreen(decodeURIComponent(b).slice(0, 64)) : historyScreen();
    case 'settings': return settingsScreen();
    case 'privacy': return privacyScreen();
    case 'help': return helpScreen();
    case 'about': return aboutScreen();
    default: return { el: h('div', null, h('h1', { id: 'page-title', tabindex: -1 }, 'Page not found'), h('p', { class: 'lede' }, 'That page does not exist.'), h('a', { class: 'btn primary', href: '#/' }, 'Go home')) };
  }
}

function render() {
  current?.destroy?.();
  const next = route();
  current = next;
  clear(main);
  main.append(next.el);
  next.update?.();
  const top = '/' + (location.hash.replace(/^#\/?/, '').split('/')[0] ?? '');
  currentPath = top;
  document.querySelectorAll<HTMLAnchorElement>('[data-nav]').forEach((a) => {
    if (a.dataset.nav === (top === '/' ? '/' : top)) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const title = (main.querySelector('h1')?.textContent ?? 'FlashDrop');
  document.title = title === 'FlashDrop' ? 'FlashDrop' : `${title} · FlashDrop`;
  window.scrollTo(0, 0);
  (document.getElementById('page-title') as HTMLElement | null)?.focus({ preventScroll: true });
}

function themeButton() {
  const b = h('button', { class: 'btn ghost icon-btn', 'aria-label': 'Toggle light and dark theme' });
  const sync = () => {
    clear(b);
    const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (state.settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    b.append(icon(dark ? 'sun' : 'moon'));
  };
  b.onclick = () => {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (state.settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    updateSettings({ theme: dark ? 'light' : 'dark' });
  };
  subscribe(sync);
  sync();
  return b;
}

function brand(): HTMLAnchorElement {
  const mk = h('span', { class: 'mark' });
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  const p = document.createElementNS(ns, 'path');
  p.setAttribute('d', 'M13.5 2L5 13.5h6L10 22l9-12h-6z');
  p.setAttribute('fill', 'currentColor');
  svg.append(p);
  mk.append(svg);
  return h('a', { class: 'brand', href: '#/', 'aria-label': 'FlashDrop home' }, mk, 'FlashDrop');
}

function boot() {
  applyTheme();
  const app = document.getElementById('app')!;
  const link = (n: [string, string, string]) => h('a', { href: `#${n[0]}`, 'data-nav': n[0] }, icon(n[2]), n[1]);
  const rail = h('nav', { class: 'rail', 'aria-label': 'Main' }, brand(), h('div', { class: 'nav' }, ...NAV.map(link)), h('div', { class: 'nav', 'aria-label': 'More' }, ...MORE.map(link)), h('div', { class: 'spacer' }), themeButton());
  const tabs = h('nav', { class: 'tabbar', 'aria-label': 'Main' }, ...NAV.map((n) => h('a', { href: `#${n[0]}`, 'data-nav': n[0] }, icon(n[2]), n[1])));
  const topbar = h('div', { class: 'topbar-mobile' }, brand(), h('div', { class: 'row' }, h('a', { class: 'btn ghost small', href: '#/help' }, 'Help'), h('a', { class: 'btn ghost small', href: '#/privacy' }, 'Privacy'), h('a', { class: 'btn ghost small', href: '#/about' }, 'About'), themeButton()));
  main.prepend(topbar);
  app.append(h('a', { class: 'skip', href: '#main', onclick: (e: Event) => { e.preventDefault(); (document.getElementById('page-title') as HTMLElement | null)?.focus(); } }, 'Skip to content'), h('div', { class: 'shell' }, rail, h('div', null, topbar, main)), tabs);
  subscribe(() => { applyTheme(); current?.update?.(); });
  window.addEventListener('hashchange', render);
  window.addEventListener('beforeunload', (e) => {
    const p = state.session?.progress;
    if (p && (p.state === 'transferring' || p.state === 'paused')) e.preventDefault();
  });
  render();
  void currentPath;
  registerServiceWorker();
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || import.meta.env.DEV) return;
  navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).then((reg) => {
    const announce = (w: ServiceWorker) => toastAction('A new version of FlashDrop is ready.', 'Update', () => w.postMessage('SKIP_WAITING'));
    if (reg.waiting && navigator.serviceWorker.controller) announce(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const w = reg.installing;
      w?.addEventListener('statechange', () => {
        if (w.state === 'installed' && navigator.serviceWorker.controller) announce(w);
      });
    });
  }).catch(() => { /* offline mode unavailable; app still works */ });
  // Only reload for updates. On the very first visit the worker claims the page, which must not reload it.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded || !hadController) return;
    reloaded = true;
    const p = state.session?.progress;
    if (!p || ['completed', 'failed', 'cancelled', 'rejected'].includes(p.state)) location.reload();
  });
}

boot();
