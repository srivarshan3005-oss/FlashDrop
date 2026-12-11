import { afterEach, describe, expect, it } from 'vitest';
import { NATIVE_WRITE_MAX, androidBackend, iosBackend, createNativePickers, installNativePickers, tauriBackend, type NativeFsBackend } from '../../src/core/native-fs';
import { createDirectorySink, createFileSink } from '../../src/core/sink';
import type { FileMeta } from '../../src/core/protocol';

/** In-memory stand-in for the shell's file system with the same rules the Rust/Kotlin code enforces. */
function fakeShell() {
  const disk = new Map<string, Uint8Array[]>();
  const writers = new Map<number, { key: string; parts: Uint8Array[]; done: boolean }>();
  const calls: number[] = [];
  let next = 1;
  const b: NativeFsBackend = {
    pickSave: async (n) => (n === 'cancel' ? null : { handle: 1, name: n }),
    pickFolder: async () => ({ handle: 2, name: 'Downloads' }),
    exists: async (f, d, n) => disk.has(`${f}/${[...d, n].join('/')}`),
    open: async (h, d, n) => {
      const key = h === 1 ? 'save1' : `${h}/${[...d, n].join('/')}`;
      if (h !== 1 && disk.has(key)) throw new Error('exists');
      const id = next++;
      writers.set(id, { key, parts: [], done: false });
      return id;
    },
    write: async (w, c) => { calls.push(c.length); writers.get(w)!.parts.push(c.slice()); },
    close: async (w) => { const x = writers.get(w)!; x.done = true; disk.set(x.key, x.parts); return x.key.split('/').pop()!; },
    abort: async (w) => { writers.get(w)!.done = true; },
  };
  return { b, disk, calls };
}
const meta = (name: string, path: string[]): FileMeta => ({ id: 0, name, path, size: 0, type: '' });
const g = globalThis as Record<string, unknown>;
afterEach(() => { delete g.showSaveFilePicker; delete g.showDirectoryPicker; delete g.__TAURI__; delete g.FlashDropNative; });

describe('native file pickers behind the existing sinks', () => {
  it('saves one file through the native save dialog, splitting large writes', async () => {
    const s = fakeShell();
    Object.assign(g, createNativePickers(s.b));
    const sink = await createFileSink('movie.mkv');
    const w = await sink.openFile(meta('movie.mkv', ['movie.mkv']));
    await w.write(new Uint8Array(NATIVE_WRITE_MAX * 2 + 10).fill(7));
    expect(await w.close()).toBe('movie.mkv'); // the name the user chose in the dialog
    expect(s.calls).toEqual([NATIVE_WRITE_MAX, NATIVE_WRITE_MAX, 10]);
    expect(s.disk.get('save1')!.reduce((n, p) => n + p.length, 0)).toBe(NATIVE_WRITE_MAX * 2 + 10);
  });

  it('a cancelled dialog surfaces as an error the UI already handles', async () => {
    const s = fakeShell();
    Object.assign(g, createNativePickers(s.b));
    await expect(createFileSink('cancel')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('writes a folder tree and never overwrites an existing file', async () => {
    const s = fakeShell();
    s.disk.set('2/album/a.txt', []); // already on disk
    Object.assign(g, createNativePickers(s.b));
    const sink = await createDirectorySink();
    const w = await sink.openFile(meta('a.txt', ['album', 'a.txt']));
    await w.write(new Uint8Array([1, 2, 3]));
    const name = await w.close();
    expect(name).toBe('a (1).txt');
    expect(s.disk.has('2/album/a (1).txt')).toBe(true);
    expect(s.disk.get('2/album/a.txt')).toEqual([]); // untouched
  });

  it('abort discards a partial file', async () => {
    const s = fakeShell();
    Object.assign(g, createNativePickers(s.b));
    const sink = await createDirectorySink();
    const w = await sink.openFile(meta('x.bin', ['x.bin']));
    await w.write(new Uint8Array(10));
    await w.abort();
    expect(s.disk.has('2/x.bin')).toBe(false);
  });
});

describe('shell detection', () => {
  it('does nothing in a normal browser', () => {
    expect(installNativePickers(g)).toBeNull();
    expect(g.showSaveFilePicker).toBeUndefined();
  });

  it('tauri backend sends raw bytes with the writer id in a header', async () => {
    const seen: unknown[][] = [];
    const be = tauriBackend(async (cmd, args, opts) => { seen.push([cmd, args, opts]); return cmd === 'fs_open' ? 5 : undefined; });
    await be.write(5, new Uint8Array([9]));
    expect(seen[0]).toEqual(['fs_write', new Uint8Array([9]), { headers: { 'x-writer': '5' } }]);
    g.__TAURI__ = { core: { invoke: async () => null } };
    expect(installNativePickers(g)).toBe('tauri');
    expect(typeof g.showSaveFilePicker).toBe('function');
  });

  it('android backend resolves picks through the callback and encodes writes as base64', async () => {
    const writes: string[] = [];
    let reqs = 0;
    const bridge = {
      fsPick: () => ++reqs,
      fsExists: () => false,
      fsOpen: () => 3,
      fsWrite: (_w: number, b64: string) => { writes.push(b64); return true; },
      fsClose: () => 'done.bin',
      fsAbort: () => {},
    };
    const holder: { __fdFsResolve?: (id: number, h: number, n: string) => void } = {};
    const be = androidBackend(bridge, holder);
    const p = be.pickFolder();
    holder.__fdFsResolve!(1, 7, 'Docs');
    expect(await p).toEqual({ handle: 7, name: 'Docs' });
    const c = be.pickSave('x');
    holder.__fdFsResolve!(2, -1, '');
    expect(await c).toBeNull();
    await be.write(3, new Uint8Array([104, 105]));
    expect(writes).toEqual(['aGk=']);
    expect(await be.close(3)).toBe('done.bin');
  });

  it('ios backend uses promise-returning messages and detects failed writes', async () => {
    const sent: Record<string, unknown>[] = [];
    let writeOk = true;
    const be = iosBackend(async (m) => {
      sent.push(m);
      if (m.op === 'open') return 4;
      if (m.op === 'write') return writeOk;
      if (m.op === 'close') return 'a.bin';
      return null;
    });
    const id = await be.open(1, ['d'], 'a.bin');
    await be.write(id, new Uint8Array([104, 105]));
    expect(sent[1]).toEqual({ op: 'write', writer: 4, data: 'aGk=' });
    expect(await be.close(id)).toBe('a.bin');
    writeOk = false;
    await expect(be.write(id, new Uint8Array([1]))).rejects.toThrow();
    g.webkit = { messageHandlers: { flashdropFs: { postMessage: async () => null } } };
    expect(installNativePickers(g)).toBe('ios');
    delete g.webkit;
  });
});
