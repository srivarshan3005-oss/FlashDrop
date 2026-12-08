/** Transfer preferences (separate from Settings so existing settings migrate untouched). Local only. */
export type TransferMode = 'online' | 'global' | 'local';

export interface Prefs {
  mode: TransferMode;
  /** one QR for several receivers (online and global modes) */
  multi: boolean;
  adaptive: boolean;
  readAhead: boolean;
  /** MB/s, 0 = unlimited */
  rateLimitMBps: number;
  notify: boolean;
  sound: boolean;
  wakeLock: boolean;
}

export const DEFAULT_PREFS: Prefs = { mode: 'online', multi: false, adaptive: true, readAhead: true, rateLimitMBps: 0, notify: false, sound: false, wakeLock: true };
const KEY = 'flashdrop.prefs.v1';

const store = (): Storage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function normalizePrefs(o: Partial<Prefs> | null | undefined): Prefs {
  const d = DEFAULT_PREFS;
  const x = o ?? {};
  const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
  const rate = typeof x.rateLimitMBps === 'number' && Number.isFinite(x.rateLimitMBps) ? Math.max(0, Math.min(100_000, x.rateLimitMBps)) : 0;
  return {
    mode: x.mode === 'global' || x.mode === 'local' ? x.mode : 'online',
    multi: bool(x.multi, d.multi), adaptive: bool(x.adaptive, d.adaptive), readAhead: bool(x.readAhead, d.readAhead),
    rateLimitMBps: rate, notify: bool(x.notify, d.notify), sound: bool(x.sound, d.sound), wakeLock: bool(x.wakeLock, d.wakeLock),
  };
}

export function loadPrefs(): Prefs {
  try {
    return normalizePrefs(JSON.parse(store()?.getItem(KEY) ?? 'null') as Partial<Prefs> | null);
  } catch {
    return { ...DEFAULT_PREFS };
  }
}
export function savePrefs(p: Prefs): void {
  try {
    store()?.setItem(KEY, JSON.stringify(p));
  } catch {
    /* storage full or blocked */
  }
}
