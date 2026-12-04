import { stripControl } from './sanitize';

/**
 * Serverless signaling: a WebRTC session description is packed into a short
 * text payload ("FD1.<base64url of deflated JSON>") that is shown as a QR code and read by scanning it with the camera.
 * FlashDrop has no typed, pasted or copied code entry: QR scanning is the only pairing method.
 */

export const CODE_PREFIX = 'FD1.';
export const CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_CODE_LENGTH = 20_000;

export type SignalKind = 'offer' | 'answer';
export interface SignalPayload {
  v: 1;
  k: SignalKind;
  sdp: string;
  /** creation time (ms since epoch) */
  c: number;
  /** device label shown to the other person */
  n: string;
}

export class SignalError extends Error {}

function b64urlEncode(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? '' : '='.repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function pipe(data: Uint8Array, stream: CompressionStream | DecompressionStream, maxOut = 200_000): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  void writer.write(data as unknown as BufferSource).catch(() => {});
  void writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxOut) {
      await reader.cancel();
      throw new SignalError('Connection code is too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

/** Remove SDP parts FlashDrop never uses (keeps codes short enough for a QR code). */
export function slimSdp(sdp: string): string {
  // Keep only the best candidate of each useful ICE type per media section.
  // This keeps QR payloads small while preserving LAN (host) and cross-network
  // direct connectivity (server-reflexive/STUN). TURN relay candidates are kept
  // when a caller supplies them; peer-reflexive candidates are discovered later.
  const lines = sdp.split(/\r?\n/).filter((l) => l !== '' && !/^a=(extmap|rtcp-fb|fmtp|rtpmap|ssrc|msid)/.test(l));
  const best = new Map<string, { priority: number; line: string }>();
  const kept: string[] = [];
  let media = 0;
  for (const line of lines) {
    if (line.startsWith('m=')) {
      media++;
      best.clear();
      kept.push(line);
      continue;
    }
    if (!line.startsWith('a=candidate:')) {
      kept.push(line);
      continue;
    }
    const type = /\btyp\s+(host|srflx|relay|prflx)\b/.exec(line)?.[1];
    if (!type || type === 'prflx') continue;
    const priority = Number(/^a=candidate:\S+\s+\d+\s+\S+\s+(\d+)/.exec(line)?.[1] ?? 0);
    const key = `${media}:${type}`;
    const previous = best.get(key);
    if (!previous || priority > previous.priority) best.set(key, { priority, line });
  }
  // Insert selected candidates after the non-candidate SDP attributes. ICE
  // candidates may appear anywhere after the m= line; append them before the
  // end-of-candidates marker (or at the end when it is absent).
  const selected = [...best.values()].map((v) => v.line);
  const end = kept.indexOf('a=end-of-candidates');
  if (end >= 0) kept.splice(end, 0, ...selected);
  else kept.push(...selected);
  return kept.join('\r\n') + '\r\n';
}

export async function encodeSignal(p: Omit<SignalPayload, 'v'>): Promise<string> {
  const json = JSON.stringify({ ...p, v: 1, sdp: slimSdp(p.sdp) });
  const packed = await pipe(new TextEncoder().encode(json), new CompressionStream('deflate-raw'));
  return CODE_PREFIX + b64urlEncode(packed);
}

/** Decode and validate an untrusted connection code. */
export async function decodeSignal(
  code: string,
  expect?: SignalKind,
  now: number = Date.now(),
): Promise<SignalPayload> {
  const text = code.replace(/\s+/g, '');
  if (text.length > MAX_CODE_LENGTH) throw new SignalError('That QR code is too long to be a FlashDrop code.');
  if (!text.startsWith(CODE_PREFIX)) throw new SignalError('That is not a FlashDrop QR code.');
  let obj: unknown;
  try {
    const raw = await pipe(b64urlDecode(text.slice(CODE_PREFIX.length)), new DecompressionStream('deflate-raw'));
    obj = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch (e) {
    if (e instanceof SignalError) throw e;
    throw new SignalError('The QR code is damaged or incomplete. Scan it again.');
  }
  const o = obj as Partial<SignalPayload> | null;
  if (!o || o.v !== 1 || (o.k !== 'offer' && o.k !== 'answer') || typeof o.sdp !== 'string' || typeof o.c !== 'number' || typeof o.n !== 'string') {
    throw new SignalError('The code has an unexpected format.');
  }
  if (!/^v=0\r?\n/.test(o.sdp) || o.sdp.length > 60_000 || !o.sdp.includes('m=application')) {
    throw new SignalError('The code does not describe a data connection.');
  }
  if (expect && o.k !== expect) {
    throw new SignalError(expect === 'offer' ? 'That is a reply QR code. The receiver needs to scan the sender’s QR code instead.' : 'That is a sender QR code. The sender needs to scan the receiver’s reply QR code instead.');
  }
  const age = now - o.c;
  if (age > CODE_TTL_MS) throw new SignalError('This code has expired. Create a new connection.');
  if (age < -2 * 60_000) throw new SignalError('This code is dated in the future. Check the clock on the other device.');
  return { v: 1, k: o.k, sdp: o.sdp, c: o.c, n: stripControl(o.n).slice(0, 60) || 'Unknown device' };
}

/** DTLS fingerprints found in an SDP. */
export function fingerprints(sdp: string): string[] {
  return [...sdp.matchAll(/^a=fingerprint:\S+ ([0-9A-Fa-f:]+)\s*$/gm)].map((m) => m[1].toUpperCase());
}

/**
 * Short code both people can read aloud to confirm nobody swapped the connection codes.
 * Derived from both DTLS fingerprints, so it is identical on both devices and independent of who is sender.
 */
export async function verificationCode(localSdp: string, remoteSdp: string): Promise<string> {
  const all = [...fingerprints(localSdp), ...fingerprints(remoteSdp)].sort();
  if (all.length < 2) return '—';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(all.join('|'))));
  const n = ((digest[0] << 24) | (digest[1] << 16) | (digest[2] << 8) | digest[3]) >>> 0;
  const s = String(n % 1_000_000).padStart(6, '0');
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}
