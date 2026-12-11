import { beforeEach, describe, expect, it, vi } from 'vitest';
import { loadJournal, mismatches, saveJournal } from '../../src/core/send-journal';

const file = (size: number, lastModified = 1) => ({ file: { name: 'a.bin', size, lastModified } });
describe('send journal', () => {
  beforeEach(() => {
    const m = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => m.set(k, v), removeItem: (k: string) => m.delete(k) });
  });
  it('persists, detects changes and expires', () => {
    saveJournal([file(5)], 1000);
    const j = loadJournal(2000);
    expect(mismatches(j, [file(5)])).toEqual([]);
    expect(mismatches(j, [file(5, 2)])).toEqual(['a.bin']);
    expect(mismatches(j, [])).toEqual(['a.bin']);
    expect(loadJournal(1000 + 25 * 3600_000)).toEqual([]);
  });
});
