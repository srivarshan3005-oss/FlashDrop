/**
 * Resumable-transfer records. Metadata only (never file contents) is kept in localStorage; the received bytes themselves
 * live in private browser storage (OPFS) as numbered segment files. The records are untrusted input on every load.
 *
 * Retention: an incomplete record is deleted RETENTION_MS (24 h) and a finished-but-unfreed one COMPLETE_RETENTION_MS (6 h) after its last activity, when the person
 * deletes it, or when recovery is turned off. Segment files that no record owns are deleted after ORPHAN_MS.
 */
export const RECOVERY_KEY = 'flashdrop.recovery.v1';
/** Incomplete transfers are kept 24 hours after their last activity. */
export const RETENTION_MS = 24 * 60 * 60 * 1000;
/** Finished files that were never freed are kept 6 hours, since the person normally saves them straight away. */
export const COMPLETE_RETENTION_MS = 6 * 60 * 60 * 1000;
/** Segment files with no record are removed once their transfer started more than 6 hours ago. */
export const ORPHAN_MS = 6 * 60 * 60 * 1000;
export const MAX_RECORDS = 200;
/** A segment is closed (and so made durable) when it reaches this size, and when a transfer is suspended. */
export const SEG_SIZE = 8 * 1024 * 1024;

export interface RecoveryRecord {
  /** `<startTimestamp>-<random>`; also embedded in segment file names. */
  id: string;
  name: string;
  path: string[];
  size: number;
  type: string;
  state: 'partial' | 'complete';
  /** Length in bytes of each durable segment, in order. Their sum is the committed offset. */
  segLens: number[];
  /** Display label of the sending device (a name the sender chose; shown as text only). */
  peer: string;
  createdAt: number;
  updatedAt: number;
}

export const ID_RE = /^\d{10,16}-[a-z0-9]{6,12}$/;
export const segName = (id: string, index: number) => `flashdrop-rec-${id}-${index}.seg`;
export const SEG_RE = /^flashdrop-rec-(\d{10,16})-([a-z0-9]{6,12})-(\d{1,6})\.seg$/;
export const newRecordId = (now = Date.now()) => `${now}-${Math.random().toString(36).slice(2, 10).padEnd(6, '0')}`;
export const committedOffset = (r: Pick<RecoveryRecord, 'segLens'>) => r.segLens.reduce((a, b) => a + b, 0);

const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const isStr = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;

/** Strictly validate one stored record. Returns null for anything that is not exactly a well-formed record. */
export function parseRecord(o: unknown): RecoveryRecord | null {
  if (typeof o !== 'object' || o === null) return null;
  const r = o as Record<string, unknown>;
  if (!isStr(r.id, 40) || !ID_RE.test(r.id)) return null;
  if (!isStr(r.name, 255) || !r.name || !isStr(r.type, 100) || !isStr(r.peer, 60)) return null;
  if (!Array.isArray(r.path) || r.path.length < 1 || r.path.length > 32 || !r.path.every((p) => isStr(p, 255) && p.length > 0)) return null;
  if (!isInt(r.size) || !isInt(r.createdAt) || !isInt(r.updatedAt)) return null;
  if (r.state !== 'partial' && r.state !== 'complete') return null;
  if (!Array.isArray(r.segLens) || r.segLens.length > 200_000 || !r.segLens.every((n) => isInt(n) && n > 0 && n <= SEG_SIZE)) return null;
  const rec: RecoveryRecord = { id: r.id, name: r.name, path: r.path as string[], size: r.size, type: r.type, state: r.state, segLens: r.segLens as number[], peer: r.peer, createdAt: r.createdAt, updatedAt: r.updatedAt };
  const off = committedOffset(rec);
  if (off > rec.size) return null;
  if (rec.state === 'complete' && off !== rec.size) return null;
  return rec;
}

export interface KeyValueStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

/** Reads and writes the record list. Every failure (blocked or full storage, bad JSON) degrades to "no records". */
export class RecoveryStore {
  constructor(private kv: KeyValueStorage | null, private now: () => number = Date.now) {}

  list(): RecoveryRecord[] {
    if (!this.kv) return [];
    try {
      const raw = this.kv.getItem(RECOVERY_KEY);
      if (!raw) return [];
      const arr = JSON.parse(raw) as unknown;
      if (!Array.isArray(arr)) return [];
      const seen = new Set<string>();
      const out: RecoveryRecord[] = [];
      for (const o of arr.slice(0, MAX_RECORDS)) {
        const r = parseRecord(o);
        if (r && !seen.has(r.id)) {
          seen.add(r.id);
          out.push(r);
        }
      }
      return out;
    } catch {
      return [];
    }
  }

  get(id: string): RecoveryRecord | undefined {
    return this.list().find((r) => r.id === id);
  }

  /** Insert or replace. Returns false when storage refused the write (the transfer still continues, just not resumably). */
  put(rec: RecoveryRecord): boolean {
    if (!this.kv) return false;
    const rest = this.list().filter((r) => r.id !== rec.id);
    rest.push({ ...rec, updatedAt: this.now() });
    return this.write(rest.slice(-MAX_RECORDS));
  }

  remove(id: string): void {
    if (!this.kv) return;
    this.write(this.list().filter((r) => r.id !== id));
  }

  clear(): void {
    try {
      this.kv?.removeItem(RECOVERY_KEY);
    } catch {
      /* ignore */
    }
  }

  /** Records past their retention time. */
  expired(): RecoveryRecord[] {
    const t = this.now();
    return this.list().filter((r) => t - r.updatedAt > (r.state === 'complete' ? COMPLETE_RETENTION_MS : RETENTION_MS));
  }

  private write(list: RecoveryRecord[]): boolean {
    try {
      this.kv!.setItem(RECOVERY_KEY, JSON.stringify(list));
      return true;
    } catch {
      return false;
    }
  }
}
