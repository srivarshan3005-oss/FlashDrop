/** Local-only settings and transfer history. Stores metadata only, never file contents. */

export interface Settings {
  deviceName: string;
  theme: 'system' | 'light' | 'dark';
  useStun: boolean;
  chunkKiB: number;
  /** Days to keep history entries; 0 = do not keep history. */
  historyDays: number;
  /** off: never keep partial files; auto: keep them where the browser has no save dialog; always: keep them everywhere. */
  recovery: 'off' | 'auto' | 'always';
}

export interface HistoryEntry {
  id: string;
  at: number;
  direction: 'sent' | 'received';
  status: 'completed' | 'failed' | 'cancelled' | 'rejected';
  peer: string;
  files: { name: string; size: number }[];
  total: number;
  error?: string;
  /** measured average over the whole transfer, bytes per second */
  avgRate?: number;
  durationMs?: number;
}

const SETTINGS_KEY = 'flashdrop.settings.v3';
const LEGACY_SETTINGS_KEYS = ['flashdrop.settings.v2', 'flashdrop.settings.v1'] as const;
const HISTORY_KEY = 'flashdrop.history.v1';
const MAX_ENTRIES = 200;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function defaultDeviceName(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Device';
  return `${os} ${Math.floor(1000 + Math.random() * 9000)}`;
}

export function loadSettings(): Settings {
  const def: Settings = { deviceName: defaultDeviceName(), theme: 'system', useStun: true, chunkKiB: 64, historyDays: 30, recovery: 'auto' };
  const s = storage();
  if (!s) return def;
  try {
    const current = s.getItem(SETTINGS_KEY);
    const legacy = current === null ? LEGACY_SETTINGS_KEYS.map((key) => s.getItem(key)).find((value) => value !== null) ?? null : null;
    const o = JSON.parse(current ?? legacy ?? 'null') as Partial<Settings> | null;
    if (!o) {
      saveSettings(def);
      return def;
    }
    const settings: Settings = {
      deviceName: typeof o.deviceName === 'string' && o.deviceName.trim() ? o.deviceName.slice(0, 40) : def.deviceName,
      theme: o.theme === 'light' || o.theme === 'dark' ? o.theme : 'system',
      // Migration to v3 enables public STUN by default for existing installs as well as new ones.
      // Users can turn it off again; their choice is saved in the v3 key.
      useStun: current === null ? true : o.useStun === true,
      chunkKiB: [16, 32, 64, 128, 256].includes(o.chunkKiB as number) ? (o.chunkKiB as number) : 64,
      historyDays: [0, 1, 7, 30, 365].includes(o.historyDays as number) ? (o.historyDays as number) : 30,
      recovery: o.recovery === 'off' || o.recovery === 'always' ? o.recovery : 'auto',
    };
    if (current === null) saveSettings(settings);
    return settings;
  } catch {
    return def;
  }
}

export function saveSettings(v: Settings): void {
  try {
    storage()?.setItem(SETTINGS_KEY, JSON.stringify(v));
  } catch {
    /* storage full or blocked */
  }
}

export function loadHistory(retentionDays: number, now = Date.now()): HistoryEntry[] {
  const s = storage();
  if (!s || retentionDays === 0) return [];
  try {
    const arr = JSON.parse(s.getItem(HISTORY_KEY) ?? '[]') as HistoryEntry[];
    if (!Array.isArray(arr)) return [];
    const cutoff = now - retentionDays * 86_400_000;
    return arr.filter((e) => e && typeof e.at === 'number' && e.at >= cutoff && Array.isArray(e.files)).slice(0, MAX_ENTRIES);
  } catch {
    return [];
  }
}

export function addHistory(entry: HistoryEntry, retentionDays: number): void {
  if (retentionDays === 0) return;
  const list = [entry, ...loadHistory(retentionDays)].slice(0, MAX_ENTRIES);
  try {
    storage()?.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function clearHistory(): void {
  try {
    storage()?.removeItem(HISTORY_KEY);
  } catch {
    /* ignore */
  }
}

export function deleteHistoryEntry(id: string, retentionDays: number): void {
  const list = loadHistory(retentionDays).filter((e) => e.id !== id);
  try {
    storage()?.setItem(HISTORY_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}
