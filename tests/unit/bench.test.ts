import { describe, expect, it } from 'vitest';
import { summarizeTrials } from '../../src/core/bench';

describe('summarizeTrials', () => {
  it('reports the median, not the best run', () => {
    const s = summarizeTrials([10, 2, 3]);
    expect(s.medianBytesPerSec).toBe(3);
    expect(s.maxBytesPerSec).toBe(10);
    expect(s.minBytesPerSec).toBe(2);
    expect(s.spread).toBeCloseTo(8 / 3);
  });
  it('handles even counts and empty input', () => {
    expect(summarizeTrials([1, 3]).medianBytesPerSec).toBe(2);
    expect(summarizeTrials([]).trials).toBe(0);
  });
});
