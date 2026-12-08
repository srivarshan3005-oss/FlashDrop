/**
 * Pure performance helpers for the transfer engine: an adaptive chunk/buffer tuner, a token-bucket bandwidth limiter
 * and a bounded sample ring for speed graphs. No DOM or WebRTC here, so everything is unit-testable.
 */

export interface TuneConfig {
  /** bytes per DataChannel message */
  chunk: number;
  /** bytes the DataChannel may buffer before the sender waits */
  highWater: number;
}

/** Candidate configurations, smallest to largest. Chunks never exceed 256 KiB (the interoperable SCTP message size). */
export const TUNE_LADDER: readonly TuneConfig[] = [
  { chunk: 16 * 1024, highWater: 256 * 1024 },
  { chunk: 32 * 1024, highWater: 512 * 1024 },
  { chunk: 64 * 1024, highWater: 1024 * 1024 },
  { chunk: 128 * 1024, highWater: 2 * 1024 * 1024 },
  { chunk: 256 * 1024, highWater: 4 * 1024 * 1024 },
];

export function ladderIndexFor(chunk: number): number {
  let best = 0;
  TUNE_LADDER.forEach((c, i) => {
    if (Math.abs(c.chunk - chunk) < Math.abs(TUNE_LADDER[best].chunk - chunk)) best = i;
  });
  return best;
}

/**
 * Hill climber. Feed it measured (bytes, milliseconds) windows; it tries the next larger and next smaller rung once each,
 * settles on the fastest measured rung and re-explores when throughput falls well below the best it has seen.
 * It never changes anything until a window holds enough data to mean something.
 */
export class ChunkTuner {
  private idx: number;
  private rates = new Map<number, number>();
  private plan: number[] = [];
  private accBytes = 0;
  private accMs = 0;
  private settled = false;
  private ceilingIdx = TUNE_LADDER.length - 1;
  changes = 0;

  constructor(startChunk = 64 * 1024, private minBytes = 4 * 1024 * 1024, private minMs = 1000) {
    this.idx = ladderIndexFor(startChunk);
    this.plan = [this.idx + 1, this.idx - 1].filter((i) => i >= 0 && i < TUNE_LADDER.length);
  }

  /** Never use a chunk above this size (the data channel's negotiated maximum message size). */
  setCeiling(maxChunk: number): TuneConfig | null {
    let c = 0;
    TUNE_LADDER.forEach((r, i) => { if (r.chunk <= maxChunk) c = i; });
    this.ceilingIdx = c;
    this.plan = this.plan.filter((i) => i <= c);
    this.rates.forEach((_, i) => { if (i > c) this.rates.delete(i); });
    if (this.idx > c) {
      this.accBytes = this.accMs = 0;
      return this.move(c);
    }
    return null;
  }

  get config(): TuneConfig {
    return TUNE_LADDER[this.idx];
  }
  get isSettled(): boolean {
    return this.settled;
  }

  /** Returns the new config when it changed, otherwise null. */
  observe(bytes: number, ms: number): TuneConfig | null {
    this.accBytes += bytes;
    this.accMs += ms;
    if (this.accBytes < this.minBytes || this.accMs < this.minMs) return null;
    const rate = this.accBytes / (this.accMs / 1000);
    this.accBytes = this.accMs = 0;
    const prev = this.rates.get(this.idx);
    this.rates.set(this.idx, prev === undefined ? rate : prev * 0.5 + rate * 0.5);

    if (this.settled) {
      const best = Math.max(...this.rates.values());
      if (rate < best * 0.75) {
        // conditions changed: forget history and look around again
        this.rates.clear();
        this.rates.set(this.idx, rate);
        this.plan = [this.idx + 1, this.idx - 1].filter((i) => i >= 0 && i <= this.ceilingIdx);
        this.settled = false;
      } else return null;
    }
    let next = this.plan.shift();
    while (next !== undefined && this.rates.has(next)) next = this.plan.shift();
    if (next !== undefined) return this.move(next);
    // exploration finished: move to the best measured rung
    let bestIdx = this.idx;
    for (const [i, r] of this.rates) if (r > (this.rates.get(bestIdx) ?? 0) * 1.03) bestIdx = i;
    this.settled = true;
    return bestIdx === this.idx ? null : this.move(bestIdx);
  }
  private move(i: number): TuneConfig {
    this.idx = i;
    this.changes++;
    return TUNE_LADDER[i];
  }
}

/** Token bucket. `take(n)` resolves when n bytes may be sent. rate <= 0 means unlimited. */
export class RateLimiter {
  private tokens: number;
  private last: number;
  constructor(
    private bytesPerSec: number,
    private now: () => number = () => performance.now(),
    private sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {
    this.tokens = this.capacity();
    this.last = now();
  }
  private capacity() {
    return Math.max(64 * 1024, this.bytesPerSec * 0.25);
  }
  setRate(bytesPerSec: number) {
    this.bytesPerSec = bytesPerSec;
    this.tokens = Math.min(this.tokens, this.capacity());
  }
  get rate() {
    return this.bytesPerSec;
  }
  async take(n: number): Promise<void> {
    if (this.bytesPerSec <= 0) return;
    for (;;) {
      const t = this.now();
      this.tokens = Math.min(this.capacity(), this.tokens + ((t - this.last) / 1000) * this.bytesPerSec);
      this.last = t;
      if (this.tokens >= Math.min(n, this.capacity())) {
        this.tokens -= Math.min(n, this.capacity());
        return;
      }
      const need = Math.min(n, this.capacity()) - this.tokens;
      await this.sleep(Math.max(1, Math.ceil((need / this.bytesPerSec) * 1000)));
    }
  }
}

/** Fixed-size ring of numeric samples for sparklines. */
export class Samples {
  private v: number[] = [];
  constructor(private max = 120) {}
  push(x: number) {
    this.v.push(x);
    if (this.v.length > this.max) this.v.shift();
  }
  get values(): readonly number[] {
    return this.v;
  }
  get peak(): number {
    return this.v.reduce((a, b) => Math.max(a, b), 0);
  }
}

/**
 * Splits a global in-flight memory budget between active senders so slow receivers cannot exhaust it.
 * Each sender gets budget / active, clamped to [min, max].
 */
export function fairHighWater(budgetBytes: number, active: number, min = 256 * 1024, max = 4 * 1024 * 1024): number {
  if (active <= 0) return max;
  return Math.max(min, Math.min(max, Math.floor(budgetBytes / active)));
}

/** How many receivers may be fed at once, from what the device reports. Always at least 1, at most 8. */
export function maxConcurrentReceivers(hardwareConcurrency: number | undefined, deviceMemoryGB: number | undefined): number {
  const cpu = Math.max(1, Math.floor((hardwareConcurrency ?? 4) / 2));
  const mem = Math.max(1, Math.floor((deviceMemoryGB ?? 4) * 1.5));
  return Math.max(1, Math.min(8, cpu, mem));
}
