import { describe, expect, it } from 'vitest';
import { ChunkTuner, fairHighWater, ladderIndexFor, maxConcurrentReceivers, RateLimiter, Samples, TUNE_LADDER } from '../../src/core/tuner';

describe('ChunkTuner', () => {
  it('starts at the rung nearest the requested chunk size and never exceeds 256 KiB', () => {
    expect(new ChunkTuner(64 * 1024).config.chunk).toBe(64 * 1024);
    expect(ladderIndexFor(1_000_000)).toBe(TUNE_LADDER.length - 1);
    expect(Math.max(...TUNE_LADDER.map((c) => c.chunk))).toBeLessThanOrEqual(256 * 1024);
  });
  it('makes no change until a window holds enough data', () => {
    const t = new ChunkTuner(64 * 1024);
    expect(t.observe(1000, 10)).toBeNull();
    expect(t.config.chunk).toBe(64 * 1024);
  });
  it('explores a larger rung, then a smaller one, then settles on the fastest measured rung', () => {
    const t = new ChunkTuner(64 * 1024, 1000, 1);
    const speed: Record<number, number> = { [32 * 1024]: 50, [64 * 1024]: 100, [128 * 1024]: 200, [256 * 1024]: 90 }; // MB/s
    const run = () => { const mb = speed[t.config.chunk] ?? 1; return t.observe(mb * 1e6, 1000); };
    const seen: number[] = [t.config.chunk];
    for (let i = 0; i < 8; i++) { const c = run(); if (c) seen.push(c.chunk); }
    expect(seen[1]).toBe(128 * 1024); // tried larger first
    expect(t.config.chunk).toBe(128 * 1024); // 200 MB/s is the best it measured
    expect(t.isSettled).toBe(true);
  });
  it('re-explores when throughput collapses', () => {
    const t = new ChunkTuner(64 * 1024, 1000, 1);
    for (let i = 0; i < 8; i++) t.observe(100e6, 1000);
    expect(t.isSettled).toBe(true);
    const before = t.changes;
    t.observe(10e6, 1000); // 10x slower than anything seen
    t.observe(10e6, 1000);
    expect(t.changes).toBeGreaterThan(before);
  });
});

describe('RateLimiter', () => {
  it('paces to the configured rate using the injected clock', async () => {
    let now = 0;
    let slept = 0;
    const rl = new RateLimiter(1_000_000, () => now, async (ms) => { slept += ms; now += ms; });
    let sent = 0;
    while (sent < 5_000_000) { await rl.take(65536); sent += 65536; }
    const seconds = now / 1000;
    expect(sent / seconds).toBeLessThan(1_000_000 * 1.35); // burst allowance only
    expect(sent / seconds).toBeGreaterThan(1_000_000 * 0.9);
    expect(slept).toBeGreaterThan(0);
  });
  it('is a no-op when unlimited', async () => {
    const rl = new RateLimiter(0, () => 0, async () => { throw new Error('should not sleep'); });
    await rl.take(1e9);
  });
});

describe('Samples, fair share and concurrency', () => {
  it('keeps a bounded ring and tracks the peak', () => {
    const s = new Samples(3);
    [5, 9, 1, 2].forEach((x) => s.push(x));
    expect(s.values).toEqual([9, 1, 2]);
    expect(s.peak).toBe(9);
  });
  it('divides the memory budget between active receivers within safe bounds', () => {
    expect(fairHighWater(32 * 1024 * 1024, 1)).toBe(4 * 1024 * 1024);
    expect(fairHighWater(32 * 1024 * 1024, 8)).toBe(4 * 1024 * 1024);
    expect(fairHighWater(32 * 1024 * 1024, 64)).toBe(512 * 1024);
    expect(fairHighWater(1024, 100)).toBe(256 * 1024);
    expect(fairHighWater(1024, 0)).toBe(4 * 1024 * 1024);
  });
  it('derives a sane concurrency limit from the device', () => {
    expect(maxConcurrentReceivers(2, 1)).toBe(1);
    expect(maxConcurrentReceivers(16, 8)).toBe(8);
    expect(maxConcurrentReceivers(undefined, undefined)).toBeGreaterThanOrEqual(1);
    expect(maxConcurrentReceivers(1, 0.25)).toBe(1);
  });
});

describe('chunk ceiling and oversize messages', () => {
  it('the tuner never grows past a ceiling and steps down when the ceiling drops', () => {
    const t = new ChunkTuner(64 * 1024, 1000, 1);
    expect(t.setCeiling(64 * 1024)).toBeNull();
    for (let i = 0; i < 12; i++) t.observe(100e6, 1000);
    expect(t.config.chunk).toBeLessThanOrEqual(64 * 1024);
    const t2 = new ChunkTuner(256 * 1024);
    expect(t2.setCeiling(32 * 1024)?.chunk).toBe(32 * 1024);
  });
});
