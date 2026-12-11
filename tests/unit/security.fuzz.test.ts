/** Hostile-input tests for the control protocol and the resume handshake. MOCKED channel; not a penetration test. */
import { describe, expect, it, vi } from 'vitest';
import { MAX_CONTROL_MESSAGE, ProtocolError, parseMsg } from '../../src/core/protocol';
import { Receiver, Sender } from '../../src/core/transfer';
import { RecoveryStore, parseRecord } from '../../src/core/recovery';
import { MapKV } from './fakeopfs';
import { makeFile, memSink, pair, randomBytes, until } from './helpers';

vi.setConfig({ testTimeout: 60_000 });

const h = 'b'.repeat(64);
const seeds: unknown[] = [
  { t: 'hello', v: 1, name: 'x' },
  { t: 'offer', id: 'abc', chunk: 65536, total: 10, files: [{ id: 0, name: 'a', path: ['a'], size: 10, type: '' }] },
  { t: 'accept', resume: [{ id: 0, offset: 5, sha256: h }] },
  { t: 'resume-plan', files: [{ id: 0, offset: 5 }] },
  { t: 'file-end', id: 0, sha256: h },
  { t: 'ack', bytes: 5 },
  { t: 'text', id: 'a', text: 'hi' },
];

function mutate(v: unknown, r: () => number): unknown {
  const junk = [null, undefined, -1, 1.5, NaN, Infinity, 2 ** 60, '', 'x'.repeat(5000), [], {}, [[]], { __proto__: { t: 'offer' } }, true, '__proto__', 'constructor'];
  if (Array.isArray(v)) {
    const c = v.map((x) => (r() < 0.3 ? mutate(x, r) : x));
    if (r() < 0.2) c.push(junk[Math.floor(r() * junk.length)]);
    return c;
  }
  if (v && typeof v === 'object') {
    const c: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (r() < 0.1) continue;
      c[k] = r() < 0.4 ? (r() < 0.5 ? junk[Math.floor(r() * junk.length)] : mutate(x, r)) : x;
    }
    if (r() < 0.2) c[['t', '__proto__', 'constructor', 'resume'][Math.floor(r() * 4)]] = junk[Math.floor(r() * junk.length)];
    return c;
  }
  return r() < 0.5 ? junk[Math.floor(r() * junk.length)] : v;
}

describe('parser fuzzing', () => {
  it('only ever returns a well-formed message or throws ProtocolError', () => {
    let seed = 12345;
    const r = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    let accepted = 0;
    for (let i = 0; i < 20_000; i++) {
      const raw = JSON.stringify(mutate(seeds[i % seeds.length], r));
      try {
        const m = parseMsg(raw);
        expect(typeof m.t).toBe('string');
        accepted++;
      } catch (e) {
        expect(e).toBeInstanceOf(ProtocolError);
      }
    }
    expect(accepted).toBeGreaterThan(0); // the fuzzer still produces some valid messages
  });
  it('rejects non-JSON and oversized control messages', () => {
    for (const bad of ['', 'null', '[]', '12', '"x"', '{', '{"t":"nope"}', '{"t":"offer"}']) expect(() => parseMsg(bad)).toThrow(ProtocolError);
    expect(() => parseMsg(`{"t":"text","id":"a","text":"${'x'.repeat(MAX_CONTROL_MESSAGE)}"}`)).toThrow(ProtocolError);
  });
  it('does not let a __proto__ key change what a message means', () => {
    const m = parseMsg('{"t":"accept","__proto__":{"resume":[{"id":0,"offset":9,"sha256":"' + h + '"}]}}');
    expect(m).toEqual({ t: 'accept' });
  });
});

describe('stored records are untrusted', () => {
  it('rejects records crafted to escape the segment namespace or exhaust memory', () => {
    const base = { id: '1700000000000-abc123xy', name: 'a', path: ['a'], size: 10, type: '', state: 'partial', segLens: [5], peer: '', createdAt: 1, updatedAt: 1 };
    expect(parseRecord(base)).not.toBeNull();
    for (const evil of [
      { ...base, id: '../../../x' },
      { ...base, id: '1700000000000-abc123xy/../../y' },
      { ...base, id: `1700000000000-${'a'.repeat(100)}` },
      { ...base, segLens: new Array(200_001).fill(1) },
      { ...base, name: 'x'.repeat(256) },
      { ...base, path: new Array(33).fill('a') },
      { ...base, size: Number.MAX_SAFE_INTEGER + 2 },
    ]) expect(parseRecord(evil)).toBeNull();
  });
  it('a huge or corrupt record list cannot grow beyond the cap', () => {
    const kv = new MapKV();
    kv.setItem('flashdrop.recovery.v1', JSON.stringify(Array.from({ length: 5000 }, (_, i) => ({ id: `${1700000000000 + i}-abc123xy`, name: 'a', path: ['a'], size: 1, type: '', state: 'partial', segLens: [1], peer: '', createdAt: 1, updatedAt: 1 }))));
    expect(new RecoveryStore(kv).list().length).toBeLessThanOrEqual(200);
  });
});

describe('hostile peers during resume', () => {
  it('a hostile receiver offering impossible resume entries cannot break or shortcut a send', async () => {
    const [a, b] = pair();
    const data = randomBytes(600_000);
    const sender = new Sender(a, [{ file: makeFile('f.bin', data), path: ['f.bin'] }], 64 * 1024);
    const { sink, received } = memSink();
    const r = new Receiver(b);
    // Replace the honest accept with one that claims stored bytes that do not exist or do not match.
    const ob = b.send.bind(b);
    b.send = (d: string | ArrayBuffer) => ob(typeof d === 'string' && d.includes('"accept"') ? JSON.stringify({ t: 'accept', resume: [{ id: 0, offset: 300_000, sha256: h }, { id: 7, offset: 5, sha256: h }, { id: 0, offset: 999_999_999, sha256: h }].slice(0, 2) }) : d);
    r.onOffer = () => r.accept(sink);
    const end = await sender.start();
    // The sender hashed its own bytes, found no match, and sent everything; the receiver then got a plan with no entries.
    expect(end).toBe('completed');
    expect(received).toHaveLength(1);
    expect(Buffer.from(new Uint8Array(await received[0].blob.arrayBuffer())).equals(Buffer.from(data))).toBe(true);
    expect(sender.snapshot().resumed).toBe(0); // nothing was skipped on the strength of unverifiable claims
  });

  it('a sender that skips bytes the receiver never stored is caught by the final hash', async () => {
    const [a, b] = pair();
    const data = randomBytes(300_000);
    const { sink, received } = memSink();
    const r = new Receiver(b);
    r.onOffer = () => r.accept(sink);
    a.onmessage = () => {};
    a.send(JSON.stringify({ t: 'offer', id: 'x', chunk: 65536, total: data.length, files: [{ id: 0, name: 'f.bin', path: ['f.bin'], size: data.length, type: '' }] }));
    await until(() => r.snapshot().state === 'transferring');
    a.send(JSON.stringify({ t: 'file-start', id: 0 }));
    a.send(data.slice(0, 100_000).buffer as ArrayBuffer); // only part of the file
    a.send(JSON.stringify({ t: 'file-end', id: 0, sha256: h }));
    await until(() => r.snapshot().state === 'failed');
    expect(received).toHaveLength(0); // never reported as a saved file
  });

  it('data or control messages before approval are refused', async () => {
    const [a, b] = pair();
    const r = new Receiver(b);
    a.onmessage = () => {};
    a.send(JSON.stringify({ t: 'offer', id: 'x', chunk: 65536, total: 5, files: [{ id: 0, name: 'f', path: ['f'], size: 5, type: '' }] }));
    await until(() => r.snapshot().state === 'awaiting-approval');
    a.send(JSON.stringify({ t: 'resume-plan', files: [{ id: 0, offset: 3 }] }));
    a.send(new ArrayBuffer(5));
    await until(() => r.snapshot().state === 'failed');
  });
});
