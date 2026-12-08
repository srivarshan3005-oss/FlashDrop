// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { Receiver, Sender } from '../../src/core/transfer';
import { sparkline } from '../../src/ui/graph';
import { toHex } from '../../src/core/format';
import { sha256 } from '@noble/hashes/sha2.js';
import { blobBytes, makeFile, memSink, pair, randomBytes, until } from './helpers';

async function run(data: Uint8Array, opts: ConstructorParameters<typeof Sender>[2]) {
  const [a, b] = pair();
  const { sink, received } = memSink();
  const s = new Sender(a, [{ file: makeFile('f.bin', data), path: ['f.bin'] }], opts);
  const r = new Receiver(b);
  r.onOffer = () => r.accept(sink);
  const end = await s.start();
  await until(() => received.length === 1);
  return { s, r, end, got: await blobBytes(received[0].blob) };
}

describe('transfer engine extras', () => {
  const data = randomBytes(700_000);
  it('read-ahead on and off both deliver identical, verified bytes', async () => {
    for (const readAhead of [true, false]) {
      const x = await run(data, { chunk: 32 * 1024, readAhead });
      expect(x.end).toBe('completed');
      expect(x.got).toEqual(data);
    }
  });
  it('exposes the per-file SHA-256 on both sides and it equals an independent hash', async () => {
    const x = await run(data, { chunk: 64 * 1024 });
    const want = toHex(sha256(data));
    expect(x.s.snapshot().files[0].sha256).toBe(want);
    expect(x.r.snapshot().files[0].sha256).toBe(want);
  });
  it('records speed samples and a peak for the graph', async () => {
    const x = await run(randomBytes(3_000_000), { chunk: 16 * 1024 });
    const p = x.s.snapshot();
    expect(p.peak).toBeGreaterThan(0);
    expect(p.chunk).toBe(16 * 1024);
  });
  it('a bandwidth limit really paces the transfer', async () => {
    const t0 = performance.now();
    const x = await run(randomBytes(600_000), { chunk: 32 * 1024, rateLimit: 1_000_000 });
    const sec = (performance.now() - t0) / 1000;
    expect(x.end).toBe('completed');
    expect(sec).toBeGreaterThan(0.25); // 600 kB at 1 MB/s with a quarter-second burst allowance
  });
  it('measures round-trip time with ping and pong', async () => {
    const [a, b] = pair();
    const s = new Sender(a, [{ file: makeFile('f', new Uint8Array(1)), path: ['f'] }]);
    const r = new Receiver(b);
    expect(s.rtt).toBeNull();
    s.pingPeer();
    await until(() => s.rtt !== null);
    expect(s.rtt).toBeGreaterThanOrEqual(0);
    r.pingPeer();
    await until(() => r.rtt !== null);
  });
  it('delivers short text messages both ways, rejects empty or oversized, and announces the device name', async () => {
    const [a, b] = pair();
    const s = new Sender(a, [{ file: makeFile('f', new Uint8Array(1)), path: ['f'] }]);
    const r = new Receiver(b);
    const got: string[] = [];
    const back: string[] = [];
    let name = '';
    r.onText = (t) => got.push(t);
    s.onText = (t) => back.push(t);
    s.onHello = (n) => (name = n);
    expect(s.sendText('https://example.test/x\nline 2')).toBe(true);
    expect(r.sendText('thanks')).toBe(true);
    expect(s.sendText('')).toBe(false);
    expect(s.sendText('x'.repeat(20_001))).toBe(false);
    r.sendHello('Phone');
    await until(() => got.length === 1 && back.length === 1 && name === 'Phone');
    expect(got[0]).toBe('https://example.test/x\nline 2');
  });
  it('limits text floods to 50 messages per connection', async () => {
    const [a, b] = pair();
    const s = new Sender(a, [{ file: makeFile('f', new Uint8Array(1)), path: ['f'] }]);
    const r = new Receiver(b);
    let n = 0;
    r.onText = () => n++;
    for (let i = 0; i < 80; i++) s.sendText(`m${i}`);
    await until(() => n >= 50, 3000);
    await new Promise((res) => setTimeout(res, 150));
    expect(n).toBe(50);
  });
});

describe('sparkline', () => {
  it('draws a labelled SVG path and tolerates too little data', () => {
    const svg = sparkline([1, 5, 3, 8], 100, 20, 'Speed');
    expect(svg.getAttribute('aria-label')).toBe('Speed');
    expect(svg.querySelectorAll('path')).toHaveLength(2);
    expect(sparkline([]).querySelectorAll('path')).toHaveLength(0);
  });
});
