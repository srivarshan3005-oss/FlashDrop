/**
 * Signaling wire protocol (pure, no Cloudflare types so it can be unit-tested in Node).
 *
 * The server relays *connection metadata only*: a short manifest (file names and sizes the receiver must approve),
 * SDP offer/answer, ICE candidates, and accept/reject/bye. It never sees file contents.
 */

export type Role = 'sender' | 'receiver';

export const MAX_FRAME_BYTES = 64 * 1024;
export const MAX_SDP_CHARS = 24_000;
export const MAX_MESSAGES_PER_SOCKET = 400;

/** Message types each role may send for relay to the other role. */
export const RELAY_ALLOWED: Record<Role, readonly string[]> = {
  sender: ['manifest', 'offer', 'ice', 'bye'],
  receiver: ['answer', 'ice', 'accept', 'reject', 'bye'],
};

export interface IceCandidateInit {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
  usernameFragment?: string;
}

export interface ManifestFile {
  /** display path, forward-slash separated */
  p: string;
  /** size in bytes */
  s: number;
  /** MIME type (informational) */
  y: string;
}

export interface Manifest {
  t: 'manifest';
  /** sender device label */
  name: string;
  /** number of files in the real transfer */
  count: number;
  /** total bytes in the real transfer */
  total: number;
  /** first N files (may be fewer than count) */
  files: ManifestFile[];
}

export type RelayMessage =
  | Manifest
  | { t: 'offer'; sdp: string }
  | { t: 'answer'; sdp: string }
  | { t: 'ice'; c: IceCandidateInit | null }
  | { t: 'accept'; name?: string }
  | { t: 'reject'; reason?: string }
  | { t: 'bye' };

export type ClientFrame = { t: 'auth'; role: Role; token: string } | { t: 'turn-req' } | RelayMessage;

export type Parsed<T> = { ok: true; value: T } | { ok: false; reason: string };

const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isStr = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;
const isUInt = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;

/** Strip control characters (including newlines) from a display string. */
export const cleanText = (s: string, max: number): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, max);

const CANDIDATE_RE = /^candidate:[A-Za-z0-9+/]{1,64} [12] (?:udp|tcp|UDP|TCP) \d{1,10} [0-9A-Za-z.:%-]{1,255} \d{1,5} typ (?:host|srflx|prflx|relay)(?: [A-Za-z][A-Za-z0-9-]{0,31} [^\s]{1,255}){0,12}$/;

export function validateCandidate(c: unknown): Parsed<IceCandidateInit | null> {
  if (c === null) return { ok: true, value: null };
  if (!isObj(c)) return fail('bad candidate');
  if (!isStr(c.candidate, 400) || !CANDIDATE_RE.test(c.candidate)) return fail('bad candidate string');
  if (c.sdpMid !== null && !isStr(c.sdpMid, 32)) return fail('bad sdpMid');
  if (c.sdpMLineIndex !== null && !(isUInt(c.sdpMLineIndex) && c.sdpMLineIndex < 8)) return fail('bad sdpMLineIndex');
  if (c.usernameFragment !== undefined && !isStr(c.usernameFragment, 64)) return fail('bad ufrag');
  const out: IceCandidateInit = { candidate: c.candidate, sdpMid: (c.sdpMid as string | null) ?? null, sdpMLineIndex: (c.sdpMLineIndex as number | null) ?? null };
  if (typeof c.usernameFragment === 'string') out.usernameFragment = c.usernameFragment;
  return { ok: true, value: out };
}

export function validateSdp(sdp: unknown): Parsed<string> {
  if (!isStr(sdp, MAX_SDP_CHARS)) return fail('bad sdp');
  if (!/^v=0\r?\n/.test(sdp)) return fail('sdp must start with v=0');
  if (!sdp.includes('m=application')) return fail('sdp has no data channel');
  return { ok: true, value: sdp };
}

export function validateManifest(m: Record<string, unknown>): Parsed<Manifest> {
  if (!isStr(m.name, 100)) return fail('bad name');
  if (!isUInt(m.count) || m.count < 1 || m.count > 10_000) return fail('bad count');
  if (!isUInt(m.total)) return fail('bad total');
  if (!Array.isArray(m.files) || m.files.length < 1 || m.files.length > 200 || m.files.length > m.count) return fail('bad file list');
  const files: ManifestFile[] = [];
  for (const f of m.files) {
    if (!isObj(f) || !isStr(f.p, 400) || !isUInt(f.s) || !isStr(f.y, 100)) return fail('bad file entry');
    files.push({ p: cleanText(f.p, 400), s: f.s, y: cleanText(f.y, 100) });
  }
  return { ok: true, value: { t: 'manifest', name: cleanText(m.name, 60) || 'Unknown device', count: m.count, total: m.total, files } };
}

/** Parse and strictly validate one text frame from a client. Unknown keys are dropped. */
export function parseClientFrame(raw: unknown): Parsed<ClientFrame> {
  if (typeof raw !== 'string') return fail('binary frames are not allowed');
  if (raw.length > MAX_FRAME_BYTES) return fail('frame too large');
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return fail('invalid json');
  }
  if (!isObj(o) || typeof o.t !== 'string') return fail('invalid message');
  switch (o.t) {
    case 'auth':
      if ((o.role !== 'sender' && o.role !== 'receiver') || !isStr(o.token, 64) || !/^[A-Za-z0-9_-]{16,64}$/.test(o.token)) return fail('invalid auth');
      return { ok: true, value: { t: 'auth', role: o.role, token: o.token } };
    case 'turn-req':
      return { ok: true, value: { t: 'turn-req' } };
    case 'manifest': {
      const r = validateManifest(o);
      return r.ok ? { ok: true, value: r.value } : r;
    }
    case 'offer':
    case 'answer': {
      const s = validateSdp(o.sdp);
      return s.ok ? { ok: true, value: { t: o.t, sdp: s.value } } : s;
    }
    case 'ice': {
      const c = validateCandidate(o.c);
      return c.ok ? { ok: true, value: { t: 'ice', c: c.value } } : c;
    }
    case 'bye':
      return { ok: true, value: { t: 'bye' } };
    case 'accept':
      return { ok: true, value: { t: 'accept', name: isStr(o.name, 100) ? cleanText(o.name, 60) || undefined : undefined } };
    case 'reject':
      return { ok: true, value: { t: 'reject', reason: isStr(o.reason, 200) ? cleanText(o.reason, 200) : undefined } };
  }
  return fail('unknown message type');
}

/* ------------------------------------------------------------------ ids and tokens */

export function toB64Url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64Url(s: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s)) return null;
  try {
    const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const bytesToHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const hexToBytes = (h: string): Uint8Array => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

/** 128-bit cryptographically secure random token, base64url (22 chars). */
export function newToken(): string {
  return toB64Url(crypto.getRandomValues(new Uint8Array(16)));
}

export async function sha256Hex(text: string): Promise<string> {
  return bytesToHex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
}

/** Constant-time string equality for equal-length hex digests. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ------------------------------------------------------------------ TURN response filtering */

export interface TurnIceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

/**
 * Normalise the Cloudflare credentials response (either the current `iceServers: [...]` array or the older single
 * object) into a browser-safe list. Port 53 URLs are removed because browsers block that port.
 */
export function normalizeTurnResponse(body: unknown): TurnIceServer[] | null {
  if (!isObj(body)) return null;
  const raw = Array.isArray(body.iceServers) ? body.iceServers : isObj(body.iceServers) ? [body.iceServers] : null;
  if (!raw) return null;
  const out: TurnIceServer[] = [];
  for (const s of raw) {
    if (!isObj(s)) continue;
    const urls = (Array.isArray(s.urls) ? s.urls : typeof s.urls === 'string' ? [s.urls] : []).filter((u): u is string => typeof u === 'string' && /^(stun|turns?):[A-Za-z0-9.-]+(:\d+)?(\?transport=(udp|tcp))?$/.test(u) && !/:53(\?|$)/.test(u));
    if (!urls.length) continue;
    const entry: TurnIceServer = { urls };
    if (typeof s.username === 'string' && typeof s.credential === 'string') {
      entry.username = s.username;
      entry.credential = s.credential;
    }
    out.push(entry);
  }
  return out.some((s) => s.username) ? out : null;
}
