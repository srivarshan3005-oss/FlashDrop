import { beforeEach, describe, expect, it } from 'vitest';
import { addHistory, clearHistory, deleteHistoryEntry, loadHistory, loadSettings, type HistoryEntry } from '../../src/core/store';
import { formatBytes, formatDuration, SpeedMeter } from '../../src/core/format';

const mem = new Map<string, string>();
beforeEach(() => {
  mem.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  } as unknown as Storage;
});

const entry = (id: string, at: number): HistoryEntry => ({ id, at, direction: 'sent', status: 'completed', peer: 'p', files: [{ name: 'a', size: 1 }], total: 1 });

describe('history', () => {
  it('stores metadata only and honours retention', () => {
    const now = Date.now();
    addHistory(entry('new', now), 7);
    addHistory(entry('old', now - 10 * 86_400_000), 365);
    expect(loadHistory(7, now).map((e) => e.id)).toEqual(['new']);
    expect(loadHistory(365, now).map((e) => e.id).sort()).toEqual(['new', 'old']);
    expect(JSON.stringify([...mem.values()])).not.toMatch(/blob|content|data:/);
  });
  it('keeps nothing when retention is 0', () => {
    addHistory(entry('x', Date.now()), 0);
    expect(mem.size).toBe(0);
    expect(loadHistory(0)).toEqual([]);
  });
  it('deletes one entry or everything', () => {
    addHistory(entry('a', Date.now()), 30);
    addHistory(entry('b', Date.now()), 30);
    deleteHistoryEntry('a', 30);
    expect(loadHistory(30).map((e) => e.id)).toEqual(['b']);
    clearHistory();
    expect(loadHistory(30)).toEqual([]);
  });
  it('survives corrupted storage', () => {
    mem.set('flashdrop.history.v1', '{not json');
    expect(loadHistory(30)).toEqual([]);
  });
});

describe('settings', () => {
  it('enables public STUN by default for cross-network connectivity', () => expect(loadSettings().useStun).toBe(true));
  it('migrates existing v1 and v2 preferences and enables STUN on upgrade', () => {
    mem.set('flashdrop.settings.v2', JSON.stringify({ deviceName: 'Old phone', theme: 'dark', useStun: false, chunkKiB: 128, historyDays: 7 }));
    const s = loadSettings();
    expect(s.deviceName).toBe('Old phone');
    expect(s.theme).toBe('dark');
    expect(s.useStun).toBe(true);
    expect(s.chunkKiB).toBe(128);
    expect(s.historyDays).toBe(7);
    expect(mem.has('flashdrop.settings.v3')).toBe(true);
  });
  it('rejects tampered values', () => {
    mem.set('flashdrop.settings.v3', JSON.stringify({ deviceName: 5, theme: 'neon', useStun: 'yes', chunkKiB: 999999, historyDays: -5 }));
    const s = loadSettings();
    expect(s.theme).toBe('system');
    expect(s.useStun).toBe(false);
    expect(s.chunkKiB).toBe(64);
    expect(s.historyDays).toBe(30);
  });
});

describe('format', () => {
  it('formats sizes and durations', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1536)).toBe('1.50 KB');
    expect(formatBytes(5 * 1024 ** 3)).toBe('5.00 GB');
    expect(formatDuration(75)).toBe('1m 15s');
  });
  it('SpeedMeter reports measured rate from real samples only', () => {
    let t = 0;
    const m = new SpeedMeter(3000, () => t);
    expect(m.rate()).toBe(0);
    m.add(0);
    t = 1000;
    m.add(2_000_000);
    expect(m.rate()).toBe(2_000_000);
  });
});

describe('recovery setting', () => {
  it('defaults to auto, including for settings saved before it existed', () => {
    expect(loadSettings().recovery).toBe('auto');
    mem.set('flashdrop.settings.v3', JSON.stringify({ deviceName: 'Old', theme: 'dark', useStun: true, chunkKiB: 64, historyDays: 7 }));
    expect(loadSettings().recovery).toBe('auto');
  });
  it('keeps off and always, and ignores anything else', () => {
    for (const v of ['off', 'always'] as const) {
      mem.set('flashdrop.settings.v3', JSON.stringify({ deviceName: 'x', recovery: v }));
      expect(loadSettings().recovery).toBe(v);
    }
    mem.set('flashdrop.settings.v3', JSON.stringify({ deviceName: 'x', recovery: 'yes please' }));
    expect(loadSettings().recovery).toBe('auto');
  });
});
