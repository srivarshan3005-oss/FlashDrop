/**
 * Bounded-memory check for the transfer engine over the MOCKED in-memory channel with a sink that discards data.
 * It shows the engine itself does not buffer the whole file (extra memory stays far below the file size) and that the
 * channel send buffer stays near the configured high-water mark. It does not measure browser, OPFS or WebRTC memory.
 */
import { describe, expect, it } from 'vitest';
import { HIGH_WATER, Receiver, Sender } from '../../src/core/transfer';
import type { FileWriter, Sink } from '../../src/core/sink';
import { makeFile, pair } from './helpers';

const MiB = 1024 * 1024;

function countingSink() {
  const c = { bytes: 0 };
  const sink: Sink = {
    kind: 'file',
    maxBytes: Infinity,
    async openFile(): Promise<FileWriter> {
      return { write: async (ch) => { c.bytes += ch.byteLength; }, close: async () => 'x', abort: async () => {} };
    },
  };
  return { sink, c };
}

describe('bounded memory (mocked channel)', () => {
  it('moves 96 MiB with memory growth far below the file size and a bounded send buffer', async () => {
    const size = 96 * MiB;
    const one = new Uint8Array(MiB);
    for (let i = 0; i < one.length; i += 65536) crypto.getRandomValues(one.subarray(i, Math.min(i + 65536, one.length)));
    const file = makeFile('big.bin', new Uint8Array(0));
    const parts = Array.from({ length: 96 }, () => one);
    const big = new File(parts as unknown as BlobPart[], 'big.bin', { type: 'application/octet-stream' });
    void file;
    expect(big.size).toBe(size);

    const [a, b] = pair();
    const { sink, c } = countingSink();
    const sender = new Sender(a, [{ file: big, path: ['big.bin'] }], 64 * 1024);
    const receiver = new Receiver(b);
    receiver.onOffer = () => receiver.accept(sink);

    const mem = () => { const m = process.memoryUsage(); return m.arrayBuffers + m.heapUsed; };
    (globalThis as { gc?: () => void }).gc?.();
    const base = mem();
    let peak = 0;
    const timer = setInterval(() => { peak = Math.max(peak, mem() - base); }, 10);
    const end = await sender.start();
    clearInterval(timer);
    expect(end).toBe('completed');
    expect(c.bytes).toBe(size);
    // The file is 96 MiB; the engine may hold a few MiB in flight, never anything close to the whole file.
    expect(peak).toBeLessThan(48 * MiB);
    expect(a.maxBuffered).toBeLessThanOrEqual(HIGH_WATER + 256 * 1024 + 64 * 1024);
  }, 120_000);
});
