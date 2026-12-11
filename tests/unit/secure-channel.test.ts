import { describe, expect, it } from 'vitest';
import { Receiver, Sender } from '../../src/core/transfer';
import { SECURE_OVERHEAD, pskFromBase64Url, pskToBase64Url, randomPsk, secureChannel, type SecureChannel } from '../../src/core/secure-channel';
import type { Channel } from '../../src/core/protocol';
import { blobBytes, makeFile, memSink, pair, randomBytes, until } from './helpers';

const CTX = 'session-id|sender-fp';

async function securePair(opts: { pskB?: Uint8Array; ctxB?: string } = {}) {
  const [a, b] = pair();
  const psk = randomPsk();
  const wire: ArrayBuffer[] = [];
  const spy = (c: Channel): Channel => {
    const orig = c.send.bind(c);
    c.send = (d) => { if (d instanceof ArrayBuffer) wire.push(d.slice(0)); orig(d); };
    return c;
  };
  const p = [
    secureChannel(spy(a), { psk, initiator: true, context: CTX, timeoutMs: 2000 }),
    secureChannel(spy(b), { psk: opts.pskB ?? psk, initiator: false, context: opts.ctxB ?? CTX, timeoutMs: 2000 }),
  ] as const;
  return { a, b, p, wire };
}

describe('secure channel (Noise NNpsk0 + ChaCha20-Poly1305)', () => {
  it('round-trips text, binary and a multi-record message', async () => {
    const { p } = await securePair();
    const [x, y] = (await Promise.all(p)) as [SecureChannel, SecureChannel];
    const got: unknown[] = [];
    y.onmessage = (e) => got.push(e.data);
    const big = randomBytes(300_000);
    x.send('hello é');
    x.send(new Uint8Array([1, 2, 3]).buffer);
    x.send(big.buffer.slice(big.byteOffset, big.byteOffset + big.byteLength) as ArrayBuffer);
    await until(() => got.length === 3);
    expect(got[0]).toBe('hello é');
    expect(Array.from(new Uint8Array(got[1] as ArrayBuffer))).toEqual([1, 2, 3]);
    expect(Buffer.from(new Uint8Array(got[2] as ArrayBuffer)).equals(Buffer.from(big))).toBe(true);
  });

  it('keeps plaintext off the wire', async () => {
    const { p, wire } = await securePair();
    const [x, y] = (await Promise.all(p)) as [SecureChannel, SecureChannel];
    y.onmessage = () => {};
    x.send('TOP-SECRET-MARKER-12345');
    await until(() => wire.length >= 3);
    const joined = Buffer.concat(wire.map((w) => Buffer.from(w)));
    expect(joined.includes(Buffer.from('TOP-SECRET-MARKER-12345'))).toBe(false);
  });

  it('fails when the two devices do not share the QR secret', async () => {
    const { p } = await securePair({ pskB: randomPsk() });
    const r = await Promise.allSettled(p);
    expect(r.some((x) => x.status === 'rejected')).toBe(true);
  });

  it('fails when the handshake is bound to a different session', async () => {
    const { p } = await securePair({ ctxB: 'other-session|sender-fp' });
    const r = await Promise.allSettled(p);
    expect(r.some((x) => x.status === 'rejected')).toBe(true);
  });

  it('closes on a tampered message and delivers nothing', async () => {
    const { p, a, b } = await securePair();
    const [x, y] = (await Promise.all(p)) as [SecureChannel, SecureChannel];
    const got: unknown[] = [];
    let closed = false;
    y.onmessage = (e) => got.push(e.data);
    y.onclose = () => { closed = true; };
    // flip one bit in transit
    const origSend = a.send.bind(a);
    a.send = (d) => { const c = (d as ArrayBuffer).slice(0); new Uint8Array(c)[10] ^= 1; origSend(c); };
    x.send('payload');
    await until(() => closed);
    expect(got).toHaveLength(0);
    expect(y.readyState).toBe('closed');
    void b;
  });

  it('rejects a replayed message', async () => {
    const { p, a } = await securePair();
    const [x, y] = (await Promise.all(p)) as [SecureChannel, SecureChannel];
    const got: unknown[] = [];
    let closed = false;
    y.onmessage = (e) => got.push(e.data);
    y.onclose = () => { closed = true; };
    const origSend = a.send.bind(a);
    a.send = (d) => { origSend(d); origSend((d as ArrayBuffer).slice(0)); }; // deliver every frame twice
    x.send('once');
    await until(() => closed);
    expect(got).toEqual(['once']);
  });

  it('refuses cleartext after the handshake (no downgrade)', async () => {
    const { p, a } = await securePair();
    const [, y] = (await Promise.all(p)) as [SecureChannel, SecureChannel];
    let closed = false;
    y.onmessage = () => { throw new Error('must not deliver'); };
    y.onclose = () => { closed = true; };
    a.send('{"t":"hello","v":1,"name":"x"}');
    await until(() => closed);
  });

  it('round-trips a link key and rejects malformed ones', () => {
    const k = randomPsk();
    expect(Array.from(pskFromBase64Url(pskToBase64Url(k)))).toEqual(Array.from(k));
    expect(() => pskFromBase64Url('short')).toThrow();
  });

  it('carries a real file transfer end to end with matching bytes', async () => {
    const { p } = await securePair();
    const [x, y] = (await Promise.all(p)) as [SecureChannel, SecureChannel];
    const data = randomBytes(700_000);
    const sender = new Sender(x, [{ file: makeFile('big.bin', data), path: ['big.bin'] }], { chunk: 64 * 1024, maxMessageSize: 256 * 1024 - SECURE_OVERHEAD });
    const receiver = new Receiver(y);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    expect(await done).toBe('completed');
    await until(() => received.length === 1);
    expect(Buffer.from(await blobBytes(received[0].blob)).equals(Buffer.from(data))).toBe(true);
  });
});
