import './ui/styles.css';
import { h, icon, clear, toastAction } from './ui/dom';
import type { Screen } from './ui/components';
import { aboutScreen, diagnosticsScreen, helpScreen, historyDetailScreen, historyScreen, homeScreen, pairScreen, privacyScreen, receiveScreen, scanScreen, sendScreen, settingsScreen, themeScreen, toolsScreen, transferScreen } from './ui/screens';
import { diagnosticsBody, liveBody } from './ui/screens2';
import { state, subscribe, suspendReceiving, updateSettings } from './app/session';
import { syncEffects } from './app/effects';
import { parseJoinHash, parseLobbyHash } from './core/signal-link';
import { applyAppearance, current as appearance, LAYOUTS, updateAppearance } from './ui/appearance';
import { createWindow } from './ui/windows';
import { createInstallController } from './app/install';
import { startupCleanup } from './app/recovery';
import { startNativeBridge } from './app/native';
import { installNativePickers } from './core/native-fs';
import { recoverScreen } from './ui/recover';
import { shareScreen } from './ui/share';
import { openPalette, openShortcuts, type Command } from './ui/palette';

const installer = createInstallController();
installer.subscribe(() => current?.update?.());

const NAV: [string, string, string][] = [
  ['/', 'Home', 'home'],
  ['/send', 'Send', 'send'],
  ['/receive', 'Receive', 'receive'],
  ['/history', 'History', 'history'],
  ['/settings', 'Settings', 'settings'],
];
const MORE: [string, string, string][] = [
  ['/share', 'Share screen', 'link'],
  ['/recover', 'Recovery', 'history'],
  ['/pair', 'Pair devices', 'link'],
  ['/tools', 'Tools', 'gauge'],
  ['/diagnostics', 'Diagnostics', 'activity'],
  ['/theme', 'Themes and layouts', 'palette'],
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
  const lobby = parseLobbyHash(location.hash);
  if (lobby) state.pendingLobby = lobby;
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
    case 'join':
    case 'lobby': return joinLinkScreen();
    case 'tools': return toolsScreen();
    case 'diagnostics': return diagnosticsScreen();
    case 'theme': return themeScreen();
    case 'transfer': return transferScreen();
    case 'history': return b ? historyDetailScreen(decodeURIComponent(b).slice(0, 64)) : historyScreen();
    case 'settings': return settingsScreen();
    case 'recover': return recoverScreen();
    case 'share': return shareScreen();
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

const live = liveBody();
const diag = diagnosticsBody();
const liveWin = createWindow('win-live', 'Live transfers', live.el, { right: 24, bottom: 24, w: 340, h: 320 });
const diagWin = createWindow('win-diag', 'Connection diagnostics', diag.el, { right: 380, bottom: 24, w: 380, h: 380 });

function cycleLayout() {
  const i = LAYOUTS.findIndex((l) => l.id === appearance.a.layout);
  const next = LAYOUTS[(i + 1) % LAYOUTS.length];
  updateAppearance({ layout: next.id });
  if (next.scheme) updateSettings({ theme: next.scheme });
}
function toggleTheme() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (state.settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  updateSettings({ theme: dark ? 'light' : 'dark' });
}
const go = (p: string) => { location.hash = `#${p}`; };

function commands(): Command[] {
  return [
    ...NAV.concat(MORE).map(([p, n]) => ({ id: `go-${p}`, label: `Go to ${n}`, run: () => go(p) })),
    ...LAYOUTS.map((l) => ({ id: `layout-${l.id}`, label: `Layout: ${l.name}`, hint: l.blurb, run: () => { updateAppearance({ layout: l.id }); if (l.scheme) updateSettings({ theme: l.scheme }); } })),
    { id: 'theme', label: 'Switch light/dark', run: toggleTheme },
    { id: 'live', label: 'Show or hide live transfers window', run: () => liveWin.toggle() },
    { id: 'diag', label: 'Show or hide connection diagnostics window', run: () => diagWin.toggle() },
    { id: 'help-keys', label: 'Keyboard shortcuts', run: openShortcuts },
  ];
}

function toolbar(): HTMLElement {
  const b = (label: string, ic: string, fn: () => void) => h('button', { class: 'btn ghost icon-btn', 'aria-label': label, title: label, onclick: fn }, icon(ic));
  const theme = h('button', { class: 'btn ghost icon-btn', 'aria-label': 'Toggle light and dark theme', title: 'Light or dark', onclick: toggleTheme });
  const sync = () => {
    clear(theme);
    const dark = document.documentElement.getAttribute('data-theme') === 'dark' || (state.settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    theme.append(icon(dark ? 'sun' : 'moon'));
  };
  subscribe(sync);
  sync();
  return h('div', { class: 'tools' }, b('Command palette (Ctrl+K)', 'command', () => openPalette(commands())), b('Live transfers window', 'activity', () => liveWin.toggle()), b('Connection diagnostics window', 'wifi', () => diagWin.toggle()), b('Next layout', 'palette', cycleLayout), theme);
}

function applyTheme() {
  const t = state.settings.theme;
  if (t === 'system') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', t);
}

function boot() {
  void startupCleanup(state.settings).then((partial) => {
    if (partial.length) toastAction(`${partial.length} unfinished transfer${partial.length === 1 ? '' : 's'} can be resumed.`, 'Review', () => { location.hash = '#/recover'; });
  });
  addEventListener('pagehide', () => suspendReceiving());
  applyTheme();
  applyAppearance(appearance.a);
  const app = document.getElementById('app')!;
  const link = (n: [string, string, string]) => h('a', { href: `#${n[0]}`, 'data-nav': n[0] }, icon(n[2]), n[1]);
  const rail = h('nav', { class: 'rail', 'aria-label': 'Main' }, brand(), h('div', { class: 'nav' }, ...NAV.map(link)), h('div', { class: 'nav-label' }, 'More'), h('div', { class: 'nav', 'aria-label': 'More' }, ...MORE.map(link)), h('div', { class: 'spacer' }), toolbar());
  const tabs = h('nav', { class: 'tabbar', 'aria-label': 'Main' }, ...NAV.map((n) => h('a', { href: `#${n[0]}`, 'data-nav': n[0] }, icon(n[2]), n[1])));
  const topnav = h('header', { class: 'topnav' }, brand(), h('nav', { class: 'nav-inline', 'aria-label': 'Main' }, ...NAV.map((n) => h('a', { class: 'tl', href: `#${n[0]}`, 'data-nav': n[0] }, n[1]))), toolbar());
  const inspLive = liveBody();
  const inspDiag = diagnosticsBody();
  const inspector = h('aside', { class: 'inspector', 'aria-label': 'Live inspector' }, h('div', { class: 'panel stack' }, h('h2', null, 'Live'), inspLive.el), h('div', { class: 'panel stack' }, h('h2', null, 'Connection'), inspDiag.el));
  app.append(h('a', { class: 'skip', href: '#main', onclick: (e: Event) => { e.preventDefault(); (document.getElementById('page-title') as HTMLElement | null)?.focus(); } }, 'Skip to content'), h('div', { class: 'shell' }, rail, h('div', { class: 'content' }, topnav, main), inspector), tabs);
  const refresh = () => {
    applyTheme();
    current?.update?.();
    live.update();
    inspLive.update();
    if (liveWin.isOpen) live.update();
    syncEffects();
  };
  subscribe(refresh);
  installNativePickers();
  startNativeBridge();
  setInterval(() => {
    if (diagWin.isOpen) diag.update();
    if (getComputedStyle(inspector).display !== 'none') inspDiag.update();
    if (state.session?.progress || state.hub) { live.update(); inspLive.update(); }
  }, 2000);
  window.addEventListener('hashchange', render);
  window.addEventListener('beforeunload', (e) => {
    const p = state.session?.progress;
    if ((p && (p.state === 'transferring' || p.state === 'paused')) || (state.hub && state.hub.stats().active > 0)) e.preventDefault();
  });
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement | null;
    const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(commands()); return; }
    if (e.altKey && !e.ctrlKey && !e.metaKey) {
      const k = e.key.toLowerCase();
      const n = Number(e.code.replace('Digit', ''));
      if (n >= 1 && n <= NAV.length) { e.preventDefault(); go(NAV[n - 1][0]); }
      else if (k === 'l') { e.preventDefault(); cycleLayout(); }
      else if (k === 't') { e.preventDefault(); toggleTheme(); }
      else if (k === 'w') { e.preventDefault(); liveWin.toggle(); }
      else if (k === 'd') { e.preventDefault(); diagWin.toggle(); }
      return;
    }
    if (e.key === '?' && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); openShortcuts(); }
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
