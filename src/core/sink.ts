import type { FileMeta } from './protocol';
import { sanitizeSegment, uniqueName } from './sanitize';

export interface FileWriter {
  write(chunk: Uint8Array): Promise<void>;
  /** Finish the file successfully. Returns the final saved name. */
  close(): Promise<string>;
  /** Discard partial data. */
  abort(): Promise<void>;
}

export interface Sink {
  readonly kind: 'memory' | 'file' | 'directory';
  /** Largest total size this sink can hold, or Infinity when it streams to disk. */
  readonly maxBytes: number;
  openFile(meta: FileMeta): Promise<FileWriter>;
}

export interface ReceivedFile {
  id: number;
  name: string;
  size: number;
  blob: Blob;
}

/** Fallback for browsers without the File System Access API: chunks are kept in memory, then saved on request. */
export class MemorySink implements Sink {
  readonly kind = 'memory' as const;
  files: ReceivedFile[] = [];
  private taken = new Set<string>();
  constructor(public maxBytes: number = 512 * 1024 * 1024, private onFile?: (f: ReceivedFile) => void) {}
  async openFile(meta: FileMeta): Promise<FileWriter> {
    const parts: Uint8Array[] = [];
    const flat = meta.path.length > 1 ? meta.path.join('_') : meta.name;
    return {
      write: async (c) => {
        parts.push(c);
      },
      close: async () => {
        const name = uniqueName(sanitizeSegment(flat), this.taken);
        const blob = new Blob(parts as unknown as BlobPart[], { type: 'application/octet-stream' });
        const f = { id: meta.id, name, size: blob.size, blob };
        this.files.push(f);
        this.onFile?.(f);
        parts.length = 0;
        return name;
      },
      abort: async () => {
        parts.length = 0;
      },
    };
  }
}

/* Minimal typings for the File System Access API (not in all TS lib versions). */
interface FSWritable {
  write(data: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}
interface FSFileHandle {
  name: string;
  createWritable(): Promise<FSWritable>;
}
interface FSDirHandle {
  getFileHandle(name: string, o?: { create?: boolean }): Promise<FSFileHandle>;
  getDirectoryHandle(name: string, o?: { create?: boolean }): Promise<FSDirHandle>;
}
type W = {
  showSaveFilePicker?: (o?: { suggestedName?: string }) => Promise<FSFileHandle>;
  showDirectoryPicker?: (o?: { mode?: 'readwrite' }) => Promise<FSDirHandle>;
};

export const supportsSaveFilePicker = () => typeof (globalThis as W).showSaveFilePicker === 'function';
export const supportsDirectoryPicker = () => typeof (globalThis as W).showDirectoryPicker === 'function';

function streamWriter(w: FSWritable, name: string): FileWriter {
  return {
    write: (c) => w.write(c),
    close: async () => {
      await w.close();
      return name;
    },
    abort: () => w.abort().catch(() => {}),
  };
}

/** Streams a single file straight to disk. Must be created from a user gesture (the Accept click). */
export async function createFileSink(suggestedName: string): Promise<Sink> {
  const pick = (globalThis as W).showSaveFilePicker;
  if (!pick) throw new Error('This browser cannot stream to disk.');
  const handle = await pick({ suggestedName: sanitizeSegment(suggestedName) });
  let used = false;
  return {
    kind: 'file',
    maxBytes: Infinity,
    async openFile() {
      if (used) throw new Error('This sink holds a single file.');
      used = true;
      return streamWriter(await handle.createWritable(), handle.name);
    },
  };
}

function numbered(name: string, i: number): string {
  if (i === 0) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  return sanitizeSegment(`${base} (${i})${ext}`);
}

async function freeName(dir: FSDirHandle, dirKey: string, base: string, planned: Set<string>): Promise<string> {
  for (let i = 0; i <= 10000; i++) {
    const name = numbered(base, i);
    const key = `${dirKey}/${name.toLowerCase()}`;
    if (planned.has(key)) continue;
    let exists = true;
    try {
      await dir.getFileHandle(name);
    } catch {
      exists = false;
    }
    if (!exists) {
      planned.add(key);
      return name;
    }
  }
  throw new Error('Could not choose a file name');
}

/** Streams many files into a folder the receiver chose, recreating relative paths, never overwriting. */
export async function createDirectorySink(): Promise<Sink> {
  const pick = (globalThis as W).showDirectoryPicker;
  if (!pick) throw new Error('This browser cannot save to a folder.');
  const root = await pick({ mode: 'readwrite' });
  const planned = new Set<string>();
  return {
    kind: 'directory',
    maxBytes: Infinity,
    async openFile(meta) {
      let dir = root;
      const segs = meta.path.slice(0, -1).map(sanitizeSegment);
      for (const seg of segs) dir = await dir.getDirectoryHandle(seg, { create: true });
      const dirKey = segs.map((s) => s.toLowerCase()).join('/');
      const name = await freeName(dir, dirKey, sanitizeSegment(meta.name), planned);
      const fh = await dir.getFileHandle(name, { create: true });
      return streamWriter(await fh.createWritable(), name);
    },
  };
}
