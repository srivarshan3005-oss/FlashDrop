/**
 * Resumable transfers. MOCKED channel and MOCKED storage (see helpers.ts and fakeopfs.ts): these tests prove the protocol
 * and bookkeeping, not behaviour of a real browser, phone or WebRTC connection.
 */
import { describe, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha2.js';
import { Receiver, Sender } from '../../src/core/transfer';
import { parseMsg } from '../../src/core/protocol';
import { SpeedMeter, toHex } from '../../src/core/format';
import { COMPLETE_RETENTION_MS, MAX_RECORDS, RECOVERY_KEY, RETENTION_MS, RecoveryStore, SEG_SIZE, committedOffset, parseRecord, segName, type RecoveryRecord } from '../../src/core/recovery';
import { OPFS_BLOCK, createOpfsSink, deleteAllRecoveryData, loadCompletedRecord, purgeOpfsLeftovers, type ReceivedFile } from '../../src/core/sink';
import { FakeOpfs, MapKV } from './fakeopfs';
import { blobBytes, makeFile, pair, randomBytes, until } from './helpers';

vi.setConfig({ testTimeout: 90_000 });

const MiB = 1024 * 1024;
const T0 = 1_700_000_000_000;
const sha = (b: Uint8Array) => toHex(sha256(b));
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

function env() {
  const fs = new FakeOpfs();
  const kv = new MapKV();
  let t = T0;
  const store = new RecoveryStore(kv, () => t);
  return { fs, kv, store, now: () => t, advance: (ms: number) => { t += ms; } };
}
type Env = ReturnType<typeof env>;

const mkSink = (e: Env, saved: ReceivedFile[] = [], withStore = true) =>
  createOpfsSink((f) => saved.push(f), { root: e.fs, maxBytes: 1e12, store: withStore ? e.store : null, peer: 'Phone', now: e.now });

interface Opts { interrupt?: { file: number; at: number }; stripResume?: boolean; cancelAt?: number; withStore?: boolean }

/** One sender-to-receiver session over the mocked channel. */
async function session(e: Env, files: { name: string; data: Uint8Array }[], o: Opts = {}) {
  const [a, b] = pair();
  let sentBin = 0;
  const origSend = a.send.bind(a);
  a.send = (d: string | ArrayBuffer) => { if (typeof d !== 'string') sentBin += d.byteLength; origSend(d); };
  const sender = new Sender(a, files.map((f) => ({ file: makeFile(f.name, f.data), path: [f.name] })), 64 * 1024);
  const receiver = new Receiver(b);
  const saved: ReceivedFile[] = [];
  const sink = await mkSink(e, saved, o.withStore ?? true);
  if (o.stripResume) {
    const ob = b.send.bind(b);
    b.send = (d: string | ArrayBuffer) => ob(typeof d === 'string' && d.includes('"accept"') ? JSON.stringify({ t: 'accept' }) : d);
  }
  const real = sink.openFile.bind(sink);
  sink.openFile = async (m, r) => {
    const w = await real(m, r);
    let n = 0;
    return {
      ...w,
      write: async (c) => {
        await w.write(c);
        n += c.byteLength;
        if (o.interrupt && m.id === o.interrupt.file && n >= o.interrupt.at) a.close();
        if (o.cancelAt && n >= o.cancelAt) receiver.cancel();
      },
    };
  };
  receiver.onOffer = async (offer) => {
    const cands = await sink.prepareResume!(offer.files);
    receiver.accept(sink, cands);
  };
  const end = await sender.start();
  return { end, sentBin, sender, receiver, saved, sink, a, b };
}

/** Wait until an interrupted receiver has finished storing what it had. */
async function settled(r: Receiver) {
  await until(() => r.snapshot().state === 'failed' || r.snapshot().state === 'cancelled');
  await new Promise((res) => setTimeout(res, 80));
}

const recs = (e: Env) => e.store.list();

describe('record validation and store', () => {
  const good: RecoveryRecord = { id: `${T0}-abc123xy`, name: 'a.bin', path: ['a.bin'], size: 100, type: '', state: 'partial', segLens: [40], peer: 'Phone', createdAt: T0, updatedAt: T0 };

  it('accepts a well-formed record', () => expect(parseRecord(good)).toEqual(good));

  it.each([
    ['not an object', 'x'],
    ['bad id', { ...good, id: '../../etc' }],
    ['empty name', { ...good, name: '' }],
    ['non-string path part', { ...good, path: [1] }],
    ['empty path', { ...good, path: [] }],
    ['negative size', { ...good, size: -1 }],
    ['fractional size', { ...good, size: 1.5 }],
    ['bad state', { ...good, state: 'done' }],
    ['segment longer than allowed', { ...good, segLens: [SEG_SIZE + 1] }],
    ['zero-length segment', { ...good, segLens: [0] }],
    ['more stored than the file size', { ...good, segLens: [60, 60] }],
    ['complete but short', { ...good, state: 'complete', segLens: [40] }],
  ])('rejects %s', (_n, rec) => expect(parseRecord(rec)).toBeNull());

  it('round-trips records and drops junk, duplicates and corrupt JSON', () => {
    const e = env();
    expect(e.store.put(good)).toBe(true);
    expect(e.store.list()).toHaveLength(1);
    e.kv.map.set(RECOVERY_KEY, JSON.stringify([good, good, { nope: 1 }, 7]));
    expect(e.store.list()).toHaveLength(1);
    e.kv.map.set(RECOVERY_KEY, '{not json');
    expect(e.store.list()).toEqual([]);
    e.kv.map.set(RECOVERY_KEY, '{"a":1}');
    expect(e.store.list()).toEqual([]);
  });

  it('survives blocked or full storage', () => {
    const e = env();
    e.kv.failWrites = true;
    expect(e.store.put(good)).toBe(false);
    expect(new RecoveryStore(null).put(good)).toBe(false);
    expect(new RecoveryStore(null).list()).toEqual([]);
  });

  it('keeps at most MAX_RECORDS', () => {
    const e = env();
    for (let i = 0; i < MAX_RECORDS + 5; i++) e.store.put({ ...good, id: `${T0 + i}-abc123xy` });
    expect(e.store.list()).toHaveLength(MAX_RECORDS);
  });

  it('expires partial records after 24 h and finished ones after 6 h', () => {
    const e = env();
    e.store.put({ ...good, id: `${T0}-aaaaaa11` });
    e.store.put({ ...good, id: `${T0}-bbbbbb22`, state: 'complete', segLens: [100] });
    e.advance(COMPLETE_RETENTION_MS + 1000);
    expect(e.store.expired().map((r) => r.state)).toEqual(['complete']);
    e.advance(RETENTION_MS);
    expect(e.store.expired()).toHaveLength(2);
  });
});

describe('segmented sink: durability and validation', () => {
  const meta = (size: number) => ({ id: 0, name: 'big.bin', path: ['big.bin'], size, type: '' });

  it('after a crash keeps every closed segment, and the offered hash matches exactly those bytes', async () => {
    const e = env();
    const data = randomBytes(17 * MiB);
    const sink = await mkSink(e);
    const w = await sink.openFile(meta(40 * MiB));
    for (let o = 0; o < data.length; o += 64 * 1024) await w.write(data.subarray(o, o + 64 * 1024));
    // no close, no suspend: the page was killed
    expect(committedOffset(recs(e)[0])).toBe(2 * SEG_SIZE);
    expect(Math.max(...e.fs.writes)).toBeLessThanOrEqual(OPFS_BLOCK); // never more than one block in flight
    const sink2 = await mkSink(e);
    const c = await sink2.prepareResume!([meta(40 * MiB)]);
    expect(c).toHaveLength(1);
    expect(c[0].offset).toBe(2 * SEG_SIZE);
    expect(c[0].sha256).toBe(sha(data.subarray(0, 2 * SEG_SIZE)));
  });

  it('suspend keeps the partial segment too', async () => {
    const e = env();
    const data = randomBytes(10 * MiB + 123);
    const sink = await mkSink(e);
    const w = await sink.openFile(meta(30 * MiB));
    await w.write(data);
    await w.suspend!();
    const c = await (await mkSink(e)).prepareResume!([meta(30 * MiB)]);
    expect(c[0].offset).toBe(data.length);
    expect(c[0].sha256).toBe(sha(data));
  });

  it('suspend with recovery off deletes everything', async () => {
    const e = env();
    const sink = await mkSink(e, [], false);
    const w = await sink.openFile(meta(30 * MiB));
    await w.write(randomBytes(9 * MiB));
    await w.suspend!();
    expect(e.fs.files.size).toBe(0);
    expect(await sink.prepareResume!([meta(30 * MiB)])).toEqual([]);
  });

  it('truncates to the intact prefix when a later segment is damaged, and deletes the rest', async () => {
    const e = env();
    const data = randomBytes(26 * MiB);
    const sink = await mkSink(e);
    const w = await sink.openFile(meta(40 * MiB));
    await w.write(data);
    await w.suspend!();
    const rec = recs(e)[0];
    expect(rec.segLens.length).toBe(4);
    e.fs.files.set(segName(rec.id, 2), new Uint8Array(5)); // wrong length
    const c = await (await mkSink(e)).prepareResume!([meta(40 * MiB)]);
    expect(c[0].offset).toBe(2 * SEG_SIZE);
    expect(c[0].sha256).toBe(sha(data.subarray(0, 2 * SEG_SIZE)));
    expect(e.fs.files.has(segName(rec.id, 2))).toBe(false);
    expect(e.fs.files.has(segName(rec.id, 3))).toBe(false);
    expect(recs(e)[0].segLens).toHaveLength(2);
  });

  it('offers nothing when the first segment is missing, and cleans the record', async () => {
    const e = env();
    const sink = await mkSink(e);
    const w = await sink.openFile(meta(40 * MiB));
    await w.write(randomBytes(9 * MiB));
    await w.suspend!();
    e.fs.files.delete(segName(recs(e)[0].id, 0));
    expect(await (await mkSink(e)).prepareResume!([meta(40 * MiB)])).toEqual([]);
    expect(recs(e)).toHaveLength(0);
  });

  it('does not match a different file name or size', async () => {
    const e = env();
    const w = await (await mkSink(e)).openFile(meta(40 * MiB));
    await w.write(randomBytes(9 * MiB));
    await w.suspend!();
    const s2 = await mkSink(e);
    expect(await s2.prepareResume!([{ ...meta(40 * MiB), path: ['other.bin'], name: 'other.bin' }])).toEqual([]);
    expect(await s2.prepareResume!([meta(41 * MiB)])).toEqual([]);
  });

  it('a suspend that arrives while a write is still in flight loses nothing and cannot interleave', async () => {
    const e = env();
    e.fs.writeDelayMs = 5;
    const data = randomBytes(9 * MiB + 777);
    const w = await (await mkSink(e)).openFile(meta(30 * MiB));
    const pending = w.write(data); // not awaited: the connection dropped mid-write
    const suspended = w.suspend!();
    await Promise.all([pending, suspended]);
    e.fs.writeDelayMs = 0;
    const c = await (await mkSink(e)).prepareResume!([meta(30 * MiB)]);
    expect(c[0].offset).toBe(data.length);
    expect(c[0].sha256).toBe(sha(data));
    await expect(w.write(new Uint8Array(10))).rejects.toThrow(/no longer being received/);
  });

  it('abort after suspend is harmless and keeps the stored copy', async () => {
    const e = env();
    const w = await (await mkSink(e)).openFile(meta(30 * MiB));
    await w.write(randomBytes(9 * MiB));
    await w.suspend!();
    await w.abort();
    expect(recs(e)).toHaveLength(1);
  });

  it('openFile refuses to resume from an offset it did not offer', async () => {
    const e = env();
    const sink = await mkSink(e);
    await expect(sink.openFile(meta(40 * MiB), { offset: 123 })).rejects.toThrow(/no longer available/);
  });
});

describe('resuming over the protocol', () => {
  it('continues an interrupted transfer and sends only the missing bytes', async () => {
    const e = env();
    const data = randomBytes(20 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data }], { interrupt: { file: 0, at: 10 * MiB } });
    expect(s1.end).not.toBe('completed');
    await settled(s1.receiver);
    expect(recs(e)).toHaveLength(1);
    const offset = committedOffset(recs(e)[0]);
    expect(offset).toBeGreaterThanOrEqual(10 * MiB);
    expect(offset).toBeLessThan(data.length);

    const s2 = await session(e, [{ name: 'big.bin', data }]);
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(data.length - offset);
    expect(s2.receiver.snapshot().resumed).toBe(offset);
    expect(s2.sender.snapshot().bytes).toBe(data.length);
    expect(s2.saved).toHaveLength(1);
    expect(same(await blobBytes(s2.saved[0].blob), data)).toBe(true);
    expect(recs(e).map((r) => r.state)).toEqual(['complete']);
  });

  it('restarts from zero when a stored segment was corrupted, and the result is still exact', async () => {
    const e = env();
    const data = randomBytes(20 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data }], { interrupt: { file: 0, at: 10 * MiB } });
    await settled(s1.receiver);
    const rec = recs(e)[0];
    const seg = e.fs.files.get(segName(rec.id, 0))!;
    seg[1000] ^= 0xff; // same length, wrong content: only the hash check can catch this
    const s2 = await session(e, [{ name: 'big.bin', data }]);
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(data.length);
    expect(same(await blobBytes(s2.saved[0].blob), data)).toBe(true);
    const only = recs(e);
    expect(only).toHaveLength(1);
    expect([...e.fs.files.keys()].every((k) => k.includes(only[0].id))).toBe(true); // the corrupt copy is gone
  });

  it('restarts when the sender has different content under the same name and size', async () => {
    const e = env();
    const old = randomBytes(20 * MiB);
    const fresh = randomBytes(20 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data: old }], { interrupt: { file: 0, at: 10 * MiB } });
    await settled(s1.receiver);
    const s2 = await session(e, [{ name: 'big.bin', data: fresh }]);
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(fresh.length);
    expect(same(await blobBytes(s2.saved[0].blob), fresh)).toBe(true);
  });

  it('resumes from the intact prefix when a later segment is truncated', async () => {
    const e = env();
    const data = randomBytes(26 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data }], { interrupt: { file: 0, at: 20 * MiB } });
    await settled(s1.receiver);
    const rec = recs(e)[0];
    e.fs.files.set(segName(rec.id, 1), new Uint8Array(3));
    const s2 = await session(e, [{ name: 'big.bin', data }]);
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(data.length - SEG_SIZE);
    expect(same(await blobBytes(s2.saved[0].blob), data)).toBe(true);
  });

  it('works with an older sender that ignores resume offers', async () => {
    const e = env();
    const data = randomBytes(20 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data }], { interrupt: { file: 0, at: 10 * MiB } });
    await settled(s1.receiver);
    const s2 = await session(e, [{ name: 'big.bin', data }], { stripResume: true });
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(data.length);
    expect(same(await blobBytes(s2.saved[0].blob), data)).toBe(true);
    expect(recs(e)).toHaveLength(1); // the unused partial copy was deleted
  });

  it('skips a file that was already completed and resumes the next one', async () => {
    const e = env();
    const one = randomBytes(9 * MiB);
    const two = randomBytes(15 * MiB);
    const files = [{ name: 'one.bin', data: one }, { name: 'two.bin', data: two }];
    const s1 = await session(e, files, { interrupt: { file: 1, at: 9 * MiB } });
    await settled(s1.receiver);
    const partial = recs(e).find((r) => r.state === 'partial')!;
    const off2 = committedOffset(partial);
    const s2 = await session(e, files);
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(two.length - off2);
    expect(s2.receiver.snapshot().resumed).toBe(one.length + off2);
    expect(s2.saved).toHaveLength(2);
    const byName = Object.fromEntries(await Promise.all(s2.saved.map(async (f) => [f.name, await blobBytes(f.blob)])));
    expect(same(byName['one.bin'], one)).toBe(true);
    expect(same(byName['two.bin'], two)).toBe(true);
  });

  it('fails safely when a hostile sender sends a plan with an offset the receiver never offered', async () => {
    const e = env();
    const data = randomBytes(20 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data }], { interrupt: { file: 0, at: 10 * MiB } });
    await settled(s1.receiver);
    const [a, b] = pair();
    const receiver = new Receiver(b);
    const sink = await mkSink(e);
    receiver.onOffer = async (o) => receiver.accept(sink, await sink.prepareResume!(o.files));
    a.onmessage = () => {};
    a.send(JSON.stringify({ t: 'offer', id: 'x', chunk: 65536, total: data.length, files: [{ id: 0, name: 'big.bin', path: ['big.bin'], size: data.length, type: '' }] }));
    await until(() => receiver.snapshot().state === 'transferring');
    a.send(JSON.stringify({ t: 'resume-plan', files: [{ id: 0, offset: 12345 }] }));
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toMatch(/recovery plan/i);
  });

  it('a user cancel deletes the stored partial data', async () => {
    const e = env();
    const data = randomBytes(20 * MiB);
    const s = await session(e, [{ name: 'big.bin', data }], { cancelAt: 9 * MiB });
    expect(s.end).not.toBe('completed');
    await settled(s.receiver);
    expect(recs(e)).toHaveLength(0);
    expect(e.fs.files.size).toBe(0);
  });

  it('with recovery off nothing is kept after an interruption and a retry works', async () => {
    const e = env();
    const data = randomBytes(20 * MiB);
    const s1 = await session(e, [{ name: 'big.bin', data }], { interrupt: { file: 0, at: 10 * MiB }, withStore: false });
    await settled(s1.receiver);
    expect(e.fs.files.size).toBe(0);
    const s2 = await session(e, [{ name: 'big.bin', data }], { withStore: false });
    expect(s2.end).toBe('completed');
    expect(s2.sentBin).toBe(data.length);
  });

  it('a full disk fails with a clear message and keeps every byte that was written successfully', async () => {
    const e = env();
    e.fs.failAfterBytes = 12 * MiB;
    const s = await session(e, [{ name: 'big.bin', data: randomBytes(20 * MiB) }]);
    expect(s.end).not.toBe('completed');
    await settled(s.receiver);
    expect(s.receiver.snapshot().error).toMatch(/free storage/i);
    // 12 MiB were written before the disk filled: that exact prefix is kept; the block that failed is not counted
    expect(recs(e).map((r) => committedOffset(r))).toEqual([12 * MiB]);
  });

  it('transfers an empty file through the segmented sink', async () => {
    const e = env();
    const s = await session(e, [{ name: 'empty.txt', data: new Uint8Array(0) }]);
    expect(s.end).toBe('completed');
    expect(s.saved[0].size).toBe(0);
  });
});

describe('completed files after a restart, cleanup and retention', () => {
  it('a completed file can be loaded again from its record, then freed', async () => {
    const e = env();
    const data = randomBytes(9 * MiB);
    const s = await session(e, [{ name: 'done.bin', data }]);
    expect(s.end).toBe('completed');
    const store2 = new RecoveryStore(e.kv, e.now); // a new page load reads the same records
    const rec = store2.list()[0];
    expect(rec.state).toBe('complete');
    const f = await loadCompletedRecord(e.fs, rec, store2);
    expect(same(await blobBytes(f.blob), data)).toBe(true);
    await f.release!();
    expect(e.fs.files.size).toBe(0);
    expect(store2.list()).toHaveLength(0);
  });

  it('purge removes expired records and old orphans but leaves recent data alone', async () => {
    const e = env();
    const mk = async (fill: number) => {
      const w = await (await mkSink(e)).openFile({ id: 0, name: `f${fill}`, path: [`f${fill}`], size: 40 * MiB, type: '' });
      await w.write(randomBytes(9 * MiB));
      await w.suspend!();
    };
    await mk(1);
    e.advance(2 * 3600_000);
    await mk(2);
    e.advance(RETENTION_MS - 3600_000); // first record is now older than 24 h, second is not
    e.fs.files.set(segName(`${T0 - 10 * 3600_000}-orphan01`, 0), new Uint8Array(1)); // old, owned by no record
    e.fs.files.set(segName(`${e.now()}-fresh0001`, 0), new Uint8Array(1)); // new, owned by no record
    await purgeOpfsLeftovers(e.fs, e.now(), e.store);
    expect(recs(e).map((r) => r.name)).toEqual(['f2']);
    const names = [...e.fs.files.keys()];
    expect(names.some((n) => n.includes('orphan01'))).toBe(false);
    expect(names.some((n) => n.includes('fresh0001'))).toBe(true);
    expect(names.some((n) => n.includes(recs(e)[0].id))).toBe(true);
  });

  it('turning recovery off deletes every stored segment and record', async () => {
    const e = env();
    const w = await (await mkSink(e)).openFile({ id: 0, name: 'x', path: ['x'], size: 40 * MiB, type: '' });
    await w.write(randomBytes(9 * MiB));
    await w.suspend!();
    e.fs.files.set('unrelated.txt', new Uint8Array(1));
    await deleteAllRecoveryData(e.store, e.fs);
    expect([...e.fs.files.keys()]).toEqual(['unrelated.txt']);
    expect(recs(e)).toEqual([]);
  });
});

describe('protocol messages for recovery', () => {
  const h = 'a'.repeat(64);
  it('parses a plain accept and an accept with resume entries', () => {
    expect(parseMsg('{"t":"accept"}')).toEqual({ t: 'accept' });
    expect(parseMsg(JSON.stringify({ t: 'accept', resume: [{ id: 0, offset: 5, sha256: h }] }))).toEqual({ t: 'accept', resume: [{ id: 0, offset: 5, sha256: h }] });
  });
  it.each([
    ['zero offset', { id: 0, offset: 0, sha256: h }],
    ['bad hash', { id: 0, offset: 5, sha256: 'xyz' }],
    ['negative id', { id: -1, offset: 5, sha256: h }],
    ['string offset', { id: 0, offset: '5', sha256: h }],
  ])('rejects a resume entry with %s', (_n, e) => expect(() => parseMsg(JSON.stringify({ t: 'accept', resume: [e] }))).toThrow());
  it('rejects duplicate ids, non-arrays and oversized lists', () => {
    expect(() => parseMsg(JSON.stringify({ t: 'accept', resume: [{ id: 0, offset: 5, sha256: h }, { id: 0, offset: 6, sha256: h }] }))).toThrow();
    expect(() => parseMsg('{"t":"accept","resume":"x"}')).toThrow();
    expect(() => parseMsg(JSON.stringify({ t: 'accept', resume: Array.from({ length: 2001 }, (_, i) => ({ id: i, offset: 1, sha256: h })) }))).toThrow();
  });
  it('parses plans and keep-alives and rejects bad plans', () => {
    expect(parseMsg('{"t":"resume-plan","files":[{"id":0,"offset":9}]}')).toEqual({ t: 'resume-plan', files: [{ id: 0, offset: 9 }] });
    expect(parseMsg('{"t":"working"}')).toEqual({ t: 'working' });
    expect(() => parseMsg('{"t":"resume-plan","files":[{"id":0,"offset":-1}]}')).toThrow();
    expect(() => parseMsg('{"t":"resume-plan"}')).toThrow();
  });
});

describe('speed accounting for resumed bytes', () => {
  it('skip() keeps already-stored bytes out of the rate', () => {
    let now = 0;
    const m = new SpeedMeter(3000, () => now);
    m.add(0);
    now = 1000;
    m.add(1000);
    m.skip(500 * MiB); // a large stored part is acknowledged at once
    now = 2000;
    m.add(500 * MiB + 2000);
    expect(m.rate()).toBeCloseTo(1000, 0);
  });
});
