import { state } from './session';
import { formatBytes } from '../core/format';

/**
 * Side effects around transfers: keep the screen awake, show progress in the tab title and app badge, and tell the
 * user when a transfer finished. All optional, all local. Nothing here sends data anywhere.
 */
interface WakeLockLike { release(): Promise<void> }
let lock: WakeLockLike | null = null;
let lastKey = '';
const doneSeen = new Set<string>();

export function activeProgress(): { pct: number; active: boolean } {
  const h = state.hub;
  if (h) {
    const st = h.stats();
    return { pct: st.total ? (st.bytes / st.total) * 100 : 0, active: st.active > 0 };
  }
  const p = state.session?.progress;
  if (p && (p.state === 'transferring' || p.state === 'paused')) return { pct: p.total ? (p.bytes / p.total) * 100 : 0, active: true };
  return { pct: 0, active: false };
}

async function setWake(on: boolean) {
  const wl = (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<WakeLockLike & EventTarget> } }).wakeLock;
  if (on && !lock && wl) {
    try {
      lock = await wl.request('screen');
    } catch {
      lock = null;
    }
  } else if (!on && lock) {
    const l = lock;
    lock = null;
    await l.release().catch(() => {});
  }
}

function beep() {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.value = 0.04;
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.18);
    setTimeout(() => void ctx.close(), 400);
  } catch {
    /* audio not available */
  }
}

export async function requestNotifyPermission(): Promise<boolean> {
  if (typeof Notification === 'undefined') return false;
  if (Notification.permission === 'granted') return true;
  if (Notification.permission === 'denied') return false;
  return (await Notification.requestPermission()) === 'granted';
}

function announce(title: string, body: string) {
  if (state.prefs.sound) beep();
  if (state.prefs.notify && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
    try {
      new Notification(title, { body, silent: true });
    } catch {
      /* some mobile browsers only allow service-worker notifications */
    }
  }
}

/** Called after every state change. Cheap and idempotent. */
export function syncEffects() {
  const { pct, active } = activeProgress();
  const key = `${active}|${Math.round(pct)}`;
  if (key !== lastKey) {
    lastKey = key;
    document.title = active ? `${Math.round(pct)}% · FlashDrop` : document.title.replace(/^\d+% · /, '');
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (active) void nav.setAppBadge?.(Math.max(1, Math.round(pct))).catch(() => {});
    else void nav.clearAppBadge?.().catch(() => {});
  }
  void setWake(active && state.prefs.wakeLock);

  const s = state.session;
  const p = s?.progress;
  if (s && p && (p.state === 'completed' || p.state === 'failed') && !doneSeen.has(`${s.startedAt}|${p.state}|${s.items.length}`)) {
    doneSeen.add(`${s.startedAt}|${p.state}|${s.items.length}`);
    announce(p.state === 'completed' ? 'Transfer finished' : 'Transfer failed', p.state === 'completed' ? `${formatBytes(p.total)} verified.` : p.error ?? 'The transfer did not finish.');
  }
  const h = state.hub;
  if (h) for (const sl of h.slots) {
    const k = `hub|${sl.id}|${sl.status}`;
    if ((sl.status === 'completed' || sl.status === 'failed') && !doneSeen.has(k)) {
      doneSeen.add(k);
      announce(sl.status === 'completed' ? `Delivered to ${sl.name}` : `Failed for ${sl.name}`, sl.error || 'Verified.');
    }
  }
}
