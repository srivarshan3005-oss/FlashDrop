import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from './format';
import type { FileMeta } from './protocol';
import { committedOffset, newRecordId, ORPHAN_MS, SEG_RE, SEG_SIZE, segName, type RecoveryRecord, type RecoveryStore } from './recovery';
import { sanitizeSegment, uniqueName } from './sanitize';

export interface FileWriter {
  write(chunk: Uint8Array): Promise<void>;
  /** Finish the file successfully. Returns the final saved name. */
  close(): Promise<string>;
  /** Discard partial data. */
  abort(): Promise<void>;
  /** Interrupted (connection lost, page closing): keep what has arrived so a later session can continue, and release handles. */
  suspend?(): Promise<void>;
}

/** What a sink can offer to continue for one file: bytes already stored, with the SHA-256 of exactly those bytes. */
export interface ResumeCandidate {
  id: number;
  offset: number;
  sha256: string;
  /** Hash state after `offset` bytes; the receiver keeps feeding it so the final digest covers the whole file. */
  hasher: ReturnType<typeof sha256.create>;
}

export interface Sink {
  readonly kind: 'memory' | 'opfs' | 'file' | 'directory';
  /** Largest total size this sink can hold, or Infinity when it streams to disk. */
  readonly maxBytes: number;
  /** `resume.offset` > 0 continues a file from bytes this sink offered through prepareResume. */
  openFile(meta: FileMeta, resume?: { offset: number }): Promise<FileWriter>;
  /** Look for stored partial or completed copies of these files, verify their segments, and describe what can be continued. */
  prepareResume?(files: FileMeta[]): Promise<ResumeCandidate[]>;
  /** Forget (and delete) the stored copy offered for this file id: the sender asked to start it again. */
  discardResume?(fileId: number): Promise<void>;
}

export interface ReceivedFile {
  id: number;
  name: string;
  size: number;
  blob: Blob;
  /** Present when the file lives in private browser storage: deletes it to free the space. Call only after the person has saved it. */
  release?: () => Promise<void>;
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

/* ---------------------------------------------------------------- OPFS (private browser storage) */

const OPFS_STALE_MS = 6 * 60 * 60 * 1000;
/** Writes are gathered into blocks of this size before they reach storage, so each async disk call moves more data. */
export const OPFS_BLOCK = 1024 * 1024;

interface OpfsFileHandle {
  name: string;
  createWritable?(): Promise<FSWritable>;
  getFile(): Promise<File>;
}
export interface OpfsDir {
  getFileHandle(name: string, o?: { create?: boolean }): Promise<OpfsFileHandle>;
  removeEntry(name: string): Promise<void>;
  keys?(): AsyncIterable<string>;
}

/** True when the browser can stream into its private file system (works without a save dialog, e.g. Chrome on Android). */
export const supportsOpfs = (): boolean =>
  typeof navigator !== 'undefined' &&
  typeof navigator.storage?.getDirectory === 'function' &&
  typeof FileSystemFileHandle !== 'undefined' &&
  'createWritable' in FileSystemFileHandle.prototype;

/** Free private storage the browser reports, minus a 10% margin. 512 MiB when the browser does not say. */
export async function opfsFreeBytes(): Promise<number> {
  try {
    const e = await navigator.storage.estimate();
    if (e.quota) return Math.max(0, Math.floor((e.quota - (e.usage ?? 0)) * 0.9));
  } catch {
    /* fall through */
  }
  return 512 * 1024 * 1024;
}

const rootDir = async (root?: OpfsDir) => root ?? ((await navigator.storage.getDirectory()) as unknown as OpfsDir);
const samePath = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Delete every segment file of a record and (when given) the record itself. Never throws. */
export async function deleteRecordData(root: OpfsDir, rec: Pick<RecoveryRecord, 'id' | 'segLens'>, store?: RecoveryStore | null, extra = 1): Promise<void> {
  for (let k = 0; k < rec.segLens.length + extra; k++) await root.removeEntry(segName(rec.id, k)).catch(() => {});
  store?.remove(rec.id);
}

/** A finished record as a disk-backed file for the Save button. The Blob only references the segment files; nothing is loaded into memory. */
export async function loadCompletedRecord(root: OpfsDir, rec: RecoveryRecord, store: RecoveryStore | null, taken = new Set<string>()): Promise<ReceivedFile> {
  const parts: File[] = [];
  for (let k = 0; k < rec.segLens.length; k++) parts.push(await (await root.getFileHandle(segName(rec.id, k))).getFile());
  const flat = rec.path.length > 1 ? rec.path.join('_') : rec.name;
  return { id: 0, name: uniqueName(sanitizeSegment(flat), taken), size: committedOffset(rec), blob: new Blob(parts, { type: '' }), release: () => deleteRecordData(root, rec, store, 0) };
}

/**
 * Streams each received file into private storage as numbered segment files and hands back a disk-backed Blob when it is
 * complete. A segment becomes durable when it is closed (every SEG_SIZE bytes and when a transfer is suspended), so a reload
 * keeps everything up to the last closed segment. Memory use is one 1 MiB block however large the file is.
 *
 * With a RecoveryStore the sink also records what it holds so a later session can continue (see prepareResume). Without
 * one, the same segments are written but are not resumable and are removed by purgeOpfsLeftovers.
 */
export async function createOpfsSink(
  onFile?: (f: ReceivedFile) => void,
  o: { root?: OpfsDir; maxBytes?: number; store?: RecoveryStore | null; peer?: string; now?: () => number } = {},
): Promise<Sink> {
  const root = await rootDir(o.root);
  const maxBytes = o.maxBytes ?? (await opfsFreeBytes());
  const store = o.store ?? null;
  const now = o.now ?? Date.now;
  const taken = new Set<string>();
  const claimed = new Map<number, RecoveryRecord>();

  /** Longest run of intact segments (exists, exact length). Anything after the first bad one is deleted. */
  async function intactPrefix(rec: RecoveryRecord): Promise<number> {
    let ok = 0;
    for (; ok < rec.segLens.length; ok++) {
      try {
        const f = await (await root.getFileHandle(segName(rec.id, ok))).getFile();
        if (f.size !== rec.segLens[ok]) break;
      } catch {
        break;
      }
    }
    return ok;
  }

  async function rehash(rec: RecoveryRecord) {
    const hasher = sha256.create();
    for (let k = 0; k < rec.segLens.length; k++) {
      const f = await (await root.getFileHandle(segName(rec.id, k))).getFile();
      for (let off = 0; off < f.size; off += OPFS_BLOCK) hasher.update(new Uint8Array(await f.slice(off, off + OPFS_BLOCK).arrayBuffer()));
    }
    return hasher;
  }

  const sink: Sink = {
    kind: 'opfs',
    maxBytes,

    async prepareResume(files) {
      if (!store) return [];
      const out: ResumeCandidate[] = [];
      const used = new Set<string>();
      for (const meta of files) {
        if (meta.size === 0) continue;
        const rec = store.list().find((r) => !used.has(r.id) && r.size === meta.size && samePath(r.path, meta.path));
        if (!rec) continue;
        used.add(rec.id);
        try {
          const ok = await intactPrefix(rec);
          if (ok < rec.segLens.length) {
            for (let k = ok; k < rec.segLens.length + 1; k++) await root.removeEntry(segName(rec.id, k)).catch(() => {});
            rec.segLens = rec.segLens.slice(0, ok);
            rec.state = 'partial';
          }
          const offset = committedOffset(rec);
          if (offset === 0) {
            await deleteRecordData(root, rec, store);
            continue;
          }
          const hasher = await rehash(rec);
          if (rec.state === 'partial' || ok < rec.segLens.length) store.put(rec);
          claimed.set(meta.id, rec);
          out.push({ id: meta.id, offset, sha256: toHex(hasher.clone().digest()), hasher });
        } catch {
          /* unreadable stored copy: skip it; the file is simply sent from the start */
        }
      }
      return out;
    },

    async discardResume(fileId) {
      const rec = claimed.get(fileId);
      claimed.delete(fileId);
      if (rec) await deleteRecordData(root, rec, store);
    },

    async openFile(meta, resume) {
      let rec: RecoveryRecord;
      const prior = claimed.get(meta.id);
      if (resume && resume.offset > 0) {
        if (!prior || committedOffset(prior) !== resume.offset) throw new Error('The stored part of this file is no longer available.');
        rec = prior;
        claimed.delete(meta.id);
      } else {
        if (prior) await sink.discardResume!(meta.id);
        rec = { id: newRecordId(now()), name: meta.name, path: meta.path, size: meta.size, type: meta.type, state: 'partial', segLens: [], peer: o.peer ?? '', createdAt: now(), updatedAt: now() };
      }
      const block = new Uint8Array(OPFS_BLOCK);
      let fill = 0;
      let segW: FSWritable | null = null;
      let segFill = 0;
      let open = true;
      // One operation at a time: a dropped connection calls suspend() while a block write can still be in flight.
      let chain: Promise<unknown> = Promise.resolve();
      const serial = <T,>(fn: () => Promise<T>): Promise<T> => {
        const run = chain.then(fn, fn);
        chain = run.catch(() => {});
        return run;
      };
      const persist = () => {
        if (store && rec.segLens.length > 0) store.put(rec);
      };
      const closeSeg = async () => {
        if (!segW) return;
        const w = segW;
        segW = null;
        await w.close();
        if (segFill > 0) rec.segLens.push(segFill);
        segFill = 0;
        persist();
      };
      const flushBlock = async () => {
        if (!fill) return;
        if (!segW) {
          const fh = await root.getFileHandle(segName(rec.id, rec.segLens.length), { create: true });
          if (!fh.createWritable) throw new Error('This browser cannot write to private storage.');
          segW = await fh.createWritable();
          segFill = 0;
        }
        const part = block.slice(0, fill); // copy: the shared block is reused while the write is in flight
        fill = 0;
        await segW.write(part);
        segFill += part.byteLength;
        if (segFill >= SEG_SIZE) await closeSeg();
      };
      const dropAll = async () => {
        open = false;
        fill = 0;
        if (segW) await segW.abort().catch(() => {});
        segW = null;
        await deleteRecordData(root, rec, store);
      };
      return {
        write: (c) =>
          serial(async () => {
            if (!open) throw new Error('This file is no longer being received.');
            let off = 0;
            while (off < c.byteLength) {
              const n = Math.min(OPFS_BLOCK - fill, c.byteLength - off);
              block.set(c.subarray(off, off + n), fill);
              fill += n;
              off += n;
              if (fill === OPFS_BLOCK) await flushBlock();
            }
          }),
        close: () =>
          serial(async () => {
            if (!open) throw new Error('This file is no longer being received.');
            await flushBlock();
            await closeSeg();
            open = false;
            rec.state = 'complete';
            if (store) store.put(rec);
            const f = await loadCompletedRecord(root, rec, store, taken);
            onFile?.({ ...f, id: meta.id });
            return f.name;
          }),
        abort: () => serial(async () => { if (open) await dropAll(); }), // after suspend or close the stored copy must survive
        suspend: () =>
          serial(async () => {
            if (!open) return;
            if (!store) return dropAll();
            await flushBlock();
            await closeSeg();
            open = false;
            if (rec.segLens.length === 0) return dropAll();
            store.put(rec);
          }),
      };
    },
  };
  return sink;
}

/**
 * Housekeeping at app start. Removes (1) single-file leftovers from earlier versions older than six hours, (2) segment files
 * that no live record owns and whose transfer started more than ORPHAN_MS ago, and (3) records past their retention time.
 * Other open tabs are not disturbed because recent files are never touched. Returns how many entries were removed.
 */
export async function purgeOpfsLeftovers(root?: OpfsDir, now = Date.now(), store: RecoveryStore | null = null): Promise<number> {
  try {
    const dir = await rootDir(root);
    let removed = 0;
    for (const rec of store?.expired() ?? []) {
      await deleteRecordData(dir, rec, store);
      removed += rec.segLens.length + 1;
    }
    if (!dir.keys) return removed;
    const live = new Set((store?.list() ?? []).map((r) => r.id));
    const old: string[] = [];
    for await (const name of dir.keys()) {
      const legacy = /^flashdrop-recv-(\d+)-/.exec(name);
      if (legacy && now - Number(legacy[1]) > OPFS_STALE_MS) old.push(name);
      const seg = SEG_RE.exec(name);
      if (seg && !live.has(`${seg[1]}-${seg[2]}`) && now - Number(seg[1]) > ORPHAN_MS) old.push(name);
    }
    for (const n of old) await dir.removeEntry(n).catch(() => {});
    return removed + old.length;
  } catch {
    return 0;
  }
}

/** Delete every FlashDrop file in private storage and every record. Used when recovery is turned off or the person asks. */
export async function deleteAllRecoveryData(store: RecoveryStore | null, root?: OpfsDir): Promise<void> {
  try {
    const dir = await rootDir(root);
    if (dir.keys) for await (const name of dir.keys()) if (SEG_RE.test(name)) await dir.removeEntry(name).catch(() => {});
  } catch {
    /* no private storage here */
  }
  store?.clear();
}

/** The receive path for browsers without a save dialog: private storage when available, otherwise memory. */
export async function createFallbackSink(memLimitBytes: number, onFile?: (f: ReceivedFile) => void, o: { store?: RecoveryStore | null; peer?: string } = {}): Promise<Sink> {
  if (supportsOpfs()) {
    try {
      return await createOpfsSink(onFile, o);
    } catch {
      /* fall back to memory */
    }
  }
  return new MemorySink(memLimitBytes, onFile);
}
