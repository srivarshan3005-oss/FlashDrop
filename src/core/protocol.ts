import { sanitizePath, stripControl } from './sanitize';

export const PROTOCOL_VERSION = 1;
export const DEFAULT_CHUNK = 64 * 1024;
export const MAX_CHUNK = 256 * 1024;
export const MIN_CHUNK = 4 * 1024;
export const MAX_FILES = 10_000;
export const MAX_CONTROL_MESSAGE = 512 * 1024;

export interface FileMeta {
  id: number;
  name: string;
  path: string[];
  size: number;
  type: string;
}

export interface ResumeOffer {
  id: number;
  offset: number;
  sha256: string;
}
/** Most resume entries one accept message may carry (keeps it far below MAX_CONTROL_MESSAGE). */
export const MAX_RESUME_ENTRIES = 2000;

export type Msg =
  | { t: 'hello'; v: number; name: string }
  | { t: 'offer'; id: string; chunk: number; files: FileMeta[]; total: number }
  /** `resume` (optional): stored bytes the receiver can continue from, each with the SHA-256 of exactly those bytes. */
  | { t: 'accept'; resume?: ResumeOffer[] }
  /** Sender's answer to `resume`: the offsets it verified against its own file. Anything not listed restarts from zero. */
  | { t: 'resume-plan'; files: { id: number; offset: number }[] }
  /** Keep-alive while a peer is busy verifying stored data, so the other side's stall timer does not fire. */
  | { t: 'working' }
  | { t: 'reject'; reason?: string }
  | { t: 'file-start'; id: number }
  | { t: 'file-end'; id: number; sha256: string }
  | { t: 'file-result'; id: number; ok: boolean; reason?: string }
  | { t: 'pause' }
  | { t: 'resume' }
  | { t: 'cancel'; reason?: string }
  | { t: 'done' }
  /** Receiver progress: cumulative bytes (all files) already handed to storage. Optional; old peers ignore it. */
  | { t: 'ack'; bytes: number }
  | { t: 'ping'; n: number; ts: number }
  | { t: 'pong'; n: number; ts: number }
  | { t: 'text'; id: string; text: string };

export const MAX_TEXT_CHARS = 20_000;
/** Remove control characters (keeping tab and newline) and bidi overrides from untrusted text. */
// eslint-disable-next-line no-control-regex
export const cleanMessageText = (s: string): string => s.replace(/\r/g, '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '');

export class ProtocolError extends Error {}

const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const isStr = (x: unknown, max = 1000): x is string => typeof x === 'string' && x.length <= max;
const HEX64 = /^[0-9a-f]{64}$/;

/** Parse and strictly validate an untrusted control message. Throws ProtocolError. */
export function parseMsg(raw: string, limits: { maxTotal?: number } = {}): Msg {
  if (raw.length > MAX_CONTROL_MESSAGE) throw new ProtocolError('Control message too large');
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    throw new ProtocolError('Malformed message');
  }
  if (typeof o !== 'object' || o === null) throw new ProtocolError('Malformed message');
  const m = o as Record<string, unknown>;
  switch (m.t) {
    case 'hello':
      if (!isInt(m.v) || !isStr(m.name, 100)) break;
      return { t: 'hello', v: m.v, name: stripControl(m.name).slice(0, 60) || 'Unknown device' };
    case 'offer': {
      if (!isStr(m.id, 64) || !isInt(m.chunk) || !isInt(m.total) || !Array.isArray(m.files)) break;
      if (m.files.length === 0 || m.files.length > MAX_FILES) throw new ProtocolError('Invalid file count');
      if (m.chunk < MIN_CHUNK || m.chunk > MAX_CHUNK) throw new ProtocolError('Invalid chunk size');
      const files: FileMeta[] = [];
      let sum = 0;
      for (let i = 0; i < m.files.length; i++) {
        const f = m.files[i] as Record<string, unknown>;
        if (!f || f.id !== i || !isStr(f.name, 1000) || !isInt(f.size) || !isStr(f.type, 200)) {
          throw new ProtocolError('Invalid file metadata');
        }
        const rel = Array.isArray(f.path) ? f.path.filter((p): p is string => typeof p === 'string').join('/') : f.name;
        const path = sanitizePath(rel.length ? rel : f.name);
        sum += f.size;
        files.push({ id: i, name: path[path.length - 1], path, size: f.size, type: f.type.slice(0, 100) });
      }
      if (!Number.isSafeInteger(sum) || sum !== m.total) throw new ProtocolError('Size mismatch in offer');
      if (limits.maxTotal !== undefined && sum > limits.maxTotal) throw new ProtocolError('Transfer exceeds size limit');
      return { t: 'offer', id: m.id, chunk: m.chunk, files, total: sum };
    }
    case 'accept': {
      if (m.resume === undefined) return { t: 'accept' };
      if (!Array.isArray(m.resume) || m.resume.length > MAX_RESUME_ENTRIES) break;
      const resume: ResumeOffer[] = [];
      const ids = new Set<number>();
      for (const e of m.resume as Record<string, unknown>[]) {
        if (!e || !isInt(e.id) || !isInt(e.offset) || e.offset === 0 || typeof e.sha256 !== 'string' || !HEX64.test(e.sha256) || ids.has(e.id)) throw new ProtocolError('Invalid resume entry');
        ids.add(e.id);
        resume.push({ id: e.id, offset: e.offset, sha256: e.sha256 });
      }
      return resume.length ? { t: 'accept', resume } : { t: 'accept' };
    }
    case 'resume-plan': {
      if (!Array.isArray(m.files) || m.files.length > MAX_RESUME_ENTRIES) break;
      const files: { id: number; offset: number }[] = [];
      const ids = new Set<number>();
      for (const e of m.files as Record<string, unknown>[]) {
        if (!e || !isInt(e.id) || !isInt(e.offset) || ids.has(e.id)) throw new ProtocolError('Invalid recovery plan');
        ids.add(e.id);
        files.push({ id: e.id, offset: e.offset });
      }
      return { t: 'resume-plan', files };
    }
    case 'working':
      return { t: 'working' };
    case 'pause':
    case 'resume':
    case 'done':
      return { t: m.t };
    case 'reject':
    case 'cancel':
      return { t: m.t, reason: isStr(m.reason, 200) ? m.reason : undefined };
    case 'ping':
    case 'pong':
      if (!isInt(m.n) || typeof m.ts !== 'number' || !Number.isFinite(m.ts)) break;
      return { t: m.t, n: m.n, ts: m.ts };
    case 'text':
      if (!isStr(m.id, 64) || !isStr(m.text, MAX_TEXT_CHARS)) break;
      return { t: 'text', id: m.id, text: cleanMessageText(m.text) };
    case 'ack':
      if (!isInt(m.bytes)) break;
      return { t: 'ack', bytes: m.bytes };
    case 'file-start':
      if (!isInt(m.id)) break;
      return { t: 'file-start', id: m.id };
    case 'file-end':
      if (!isInt(m.id) || typeof m.sha256 !== 'string' || !HEX64.test(m.sha256)) break;
      return { t: 'file-end', id: m.id, sha256: m.sha256 };
    case 'file-result':
      if (!isInt(m.id) || typeof m.ok !== 'boolean') break;
      return { t: 'file-result', id: m.id, ok: m.ok, reason: isStr(m.reason, 200) ? m.reason : undefined };
  }
  throw new ProtocolError('Unknown or invalid message');
}

/** The slice of RTCDataChannel that the transfer engine needs. Lets tests substitute an in-memory pair. */
export interface Channel {
  send(data: string | ArrayBuffer): void;
  close(): void;
  readonly readyState: 'connecting' | 'open' | 'closing' | 'closed';
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onbufferedamountlow: (() => void) | null;
}
