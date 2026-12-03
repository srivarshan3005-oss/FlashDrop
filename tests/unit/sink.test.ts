import { afterEach, describe, expect, it } from 'vitest';
import { createDirectorySink, createFileSink } from '../../src/core/sink';

/** Fake File System Access API tree (mock) so the sink's naming/overwrite logic can be verified. */
class FakeDir {
  files = new Map<string, Uint8Array[]>();
  dirs = new Map<string, FakeDir>();
  async getFileHandle(name: string, o?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!o?.create) throw new Error('NotFound');
      this.files.set(name, []);
    }
    const parts = this.files.get(name)!;
    return { name, createWritable: async () => ({ write: async (c: Uint8Array) => void parts.push(c), close: async () => {}, abort: async () => void this.files.delete(name) }) };
  }
  async getDirectoryHandle(name: string, o?: { create?: boolean }) {
    if (!this.dirs.has(name)) {
      if (!o?.create) throw new Error('NotFound');
      this.dirs.set(name, new FakeDir());
    }
    return this.dirs.get(name)!;
  }
}
const g = globalThis as unknown as Record<string, unknown>;
afterEach(() => {
  delete g.showDirectoryPicker;
  delete g.showSaveFilePicker;
});

const meta = (id: number, path: string[]) => ({ id, name: path[path.length - 1], path, size: 1, type: '' });

describe('directory sink (mocked File System Access API)', () => {
  it('recreates folders and never overwrites existing files', async () => {
    const root = new FakeDir();
    await root.getFileHandle('a.txt', { create: true }); // pre-existing
    g.showDirectoryPicker = async () => root;
    const sink = await createDirectorySink();
    const w1 = await sink.openFile(meta(0, ['a.txt']));
    expect(await w1.close()).toBe('a (1).txt');
    const w2 = await sink.openFile(meta(1, ['a.txt']));
    expect(await w2.close()).toBe('a (2).txt');
    const w3 = await sink.openFile(meta(2, ['pics', '2024', 'b.jpg']));
    await w3.write(new Uint8Array([1]));
    await w3.close();
    expect(root.dirs.get('pics')!.dirs.get('2024')!.files.has('b.jpg')).toBe(true);
    expect(root.files.get('a.txt')).toEqual([]); // untouched
  });
  it('abort removes the partial file', async () => {
    const root = new FakeDir();
    g.showDirectoryPicker = async () => root;
    const sink = await createDirectorySink();
    const w = await sink.openFile(meta(0, ['x.bin']));
    await w.abort();
    expect(root.files.has('x.bin')).toBe(false);
  });
  it('single-file sink accepts only one file and sanitises the suggested name', async () => {
    let asked = '';
    const dir = new FakeDir();
    g.showSaveFilePicker = async (o: { suggestedName: string }) => {
      asked = o.suggestedName;
      return dir.getFileHandle(o.suggestedName, { create: true });
    };
    const sink = await createFileSink('../../evil:name.txt');
    expect(asked).not.toMatch(/[/\\:]/);
    await sink.openFile(meta(0, ['x']));
    await expect(sink.openFile(meta(1, ['y']))).rejects.toThrow();
  });
});
