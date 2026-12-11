import type { OpfsDir } from '../../src/core/sink';
import type { KeyValueStorage } from '../../src/core/recovery';

/**
 * MOCKED STORAGE standing in for the origin-private file system. Like the real one, bytes written through a writable
 * only become part of the file when the writable is closed; an unclosed writable (a crash) leaves the file as it was.
 * NOT evidence of how a real browser behaves.
 */
export class FakeOpfs implements OpfsDir {
  files = new Map<string, Uint8Array>();
  writes: number[] = [];
  written = 0;
  /** Throw a QuotaExceededError once this many bytes have been written in total. */
  failAfterBytes = Infinity;
  /** Make every write take this long, so operations overlap the way they do on a real disk. */
  writeDelayMs = 0;
  async getFileHandle(name: string, o?: { create?: boolean }) {
    if (!this.files.has(name)) {
      if (!o?.create) throw new Error('NotFoundError');
      this.files.set(name, new Uint8Array(0));
    }
    return {
      name,
      createWritable: async () => {
        const chunks: Uint8Array[] = [];
        return {
          write: async (c: Uint8Array) => {
            if (this.writeDelayMs) await new Promise((r) => setTimeout(r, this.writeDelayMs));
            this.writes.push(c.byteLength);
            this.written += c.byteLength;
            if (this.written > this.failAfterBytes) {
              const e = new Error('storage full');
              e.name = 'QuotaExceededError';
              throw e;
            }
            chunks.push(new Uint8Array(c));
          },
          close: async () => {
            const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0));
            let off = 0;
            for (const c of chunks) { out.set(c, off); off += c.byteLength; }
            this.files.set(name, out);
          },
          abort: async () => {},
        };
      },
      getFile: async () => new File([this.files.get(name)! as unknown as BlobPart], name),
    };
  }
  async removeEntry(name: string) {
    if (!this.files.delete(name)) throw new Error('NotFoundError');
  }
  async *keys() {
    yield* [...this.files.keys()];
  }
}

export class MapKV implements KeyValueStorage {
  map = new Map<string, string>();
  failWrites = false;
  getItem(k: string) { return this.map.get(k) ?? null; }
  setItem(k: string, v: string) { if (this.failWrites) throw new Error('QuotaExceededError'); this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}
