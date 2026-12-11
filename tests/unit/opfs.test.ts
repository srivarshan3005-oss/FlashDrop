import { describe, expect, it } from 'vitest';
import { OPFS_BLOCK, createOpfsSink, purgeOpfsLeftovers } from '../../src/core/sink';
import { blobBytes, randomBytes } from './helpers';
import { FakeOpfs } from './fakeopfs';

const meta = (name: string, size = 1) => ({ id: 0, name, path: [name], size, type: '' });

describe('OPFS sink', () => {
  it('stores bytes exactly across odd chunk boundaries, in whole blocks', async () => {
    const fs = new FakeOpfs();
    const got: { name: string; size: number; blob: Blob }[] = [];
    const sink = await createOpfsSink((f) => got.push(f), { root: fs, maxBytes: 1e12 });
    const w = await sink.openFile(meta('movie.mkv'));
    const data = randomBytes(OPFS_BLOCK * 2 + 12345);
    let off = 0;
    for (const n of [1, 70_001, 131_072, 999_999, 262_144, 5]) {
      while (off < data.length && n > 0) { const take = Math.min(n, data.length - off); await w.write(data.subarray(off, off + take)); off += take; break; }
    }
    while (off < data.length) { const take = Math.min(131_072, data.length - off); await w.write(data.subarray(off, off + take)); off += take; }
    expect(await w.close()).toBe('movie.mkv');
    expect(got).toHaveLength(1);
    expect(got[0].size).toBe(data.length);
    expect(Buffer.from(await blobBytes(got[0].blob)).equals(Buffer.from(data))).toBe(true);
    expect(fs.writes.filter((n) => n === OPFS_BLOCK).length).toBe(2); // full blocks, then one tail write
    expect(fs.writes.length).toBe(3);
  });

  it('removes the partial file on abort and never reports it as saved', async () => {
    const fs = new FakeOpfs();
    const got: unknown[] = [];
    const sink = await createOpfsSink((f) => got.push(f), { root: fs, maxBytes: 1e12 });
    const w = await sink.openFile(meta('a.bin'));
    await w.write(randomBytes(300_000));
    await w.abort();
    expect(fs.files.size).toBe(0);
    expect(got).toHaveLength(0);
  });

  it('gives duplicate names unique saved names', async () => {
    const fs = new FakeOpfs();
    const sink = await createOpfsSink(undefined, { root: fs, maxBytes: 1e12 });
    const w1 = await sink.openFile(meta('x.txt'));
    const w2 = await sink.openFile(meta('x.txt'));
    expect(await w1.close()).not.toBe(await w2.close());
  });

  it('purges only leftovers older than six hours', async () => {
    const fs = new FakeOpfs();
    const now = Date.now();
    fs.files.set(`flashdrop-recv-${now - 7 * 3600_000}-abc.part`, new Uint8Array(0));
    fs.files.set(`flashdrop-recv-${now - 60_000}-def.part`, new Uint8Array(0));
    fs.files.set('unrelated.txt', new Uint8Array(0));
    expect(await purgeOpfsLeftovers(fs, now)).toBe(1);
    expect([...fs.files.keys()].sort()).toEqual([`flashdrop-recv-${now - 60_000}-def.part`, 'unrelated.txt'].sort());
  });

  it('release() deletes the stored file only when called', async () => {
    const fs = new FakeOpfs();
    const got: { release?: () => Promise<void> }[] = [];
    const sink = await createOpfsSink((f) => got.push(f), { root: fs, maxBytes: 1e12 });
    const w = await sink.openFile(meta('keep.bin'));
    await w.write(randomBytes(1000));
    await w.close();
    expect(fs.files.size).toBe(1); // still there after completion, so it can be saved
    await got[0].release!();
    expect(fs.files.size).toBe(0);
  });
});
