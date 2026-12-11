import Noise from 'noise-handshake';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import type { Channel } from './protocol';

/**
 * Application-layer end-to-end encryption on top of the WebRTC data channel.
 *
 * Protocol (nothing here is a new design):
 *  - Handshake: Noise_NNpsk0_25519_ChaChaPoly_SHA256, implemented by the maintained `noise-handshake` library
 *    (https://noiseprotocol.org/noise.html). The 32-byte pre-shared key comes from the QR link's fragment (`#...`), which
 *    browsers never send to any server, so only the two devices that saw the QR code can complete the handshake. A signaling
 *    server, a TURN relay or an attacker who replaced the DTLS certificate does not have it.
 *  - The prologue binds the handshake to this session (session id + sender fingerprint).
 *  - Transport: the Noise CipherState rules (ChaCha20-Poly1305, 96-bit nonce = 32 zero bits + 64-bit little-endian counter,
 *    one counter per direction, never reused), run with the audited @noble/ciphers implementation. Noise limits one record to
 *    65535 bytes, so a larger message is split into records. A per-record flag (authenticated as associated data) marks the last
 *    record, so truncation is detected. Because the counter must match, a dropped, repeated or reordered message fails to decrypt.
 *  - Any failure closes the channel. After the handshake, cleartext frames are refused (no downgrade).
 *
 * It does NOT authenticate people when the QR code was not used (six-digit codes carry no strong secret; that flow keeps the
 * manual key check). Not a post-quantum scheme. No forward secrecy beyond one session (a fresh ephemeral key each time).
 */
export const PSK_BYTES = 32;
const MAX_PLAIN = 65535 - 16;
const TAG = 16;
/** Extra bytes a message may grow by. The sender lowers its maximum message size by this much. */
export const SECURE_OVERHEAD = 512;

export class SecureChannelError extends Error {}

const enc = new TextEncoder();
const KIND_TEXT = 0;
const KIND_BIN = 1;

function toBytes(d: unknown): Uint8Array | null {
  if (d instanceof ArrayBuffer) return new Uint8Array(d);
  if (ArrayBuffer.isView(d)) return new Uint8Array(d.buffer, d.byteOffset, d.byteLength);
  return null;
}

function nonce(counter: number): Uint8Array {
  const n = new Uint8Array(12);
  new DataView(n.buffer).setBigUint64(4, BigInt(counter), true);
  return n;
}

export function randomPsk(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(PSK_BYTES));
}

export const pskToBase64Url = (k: Uint8Array): string => btoa(String.fromCharCode(...k)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function pskFromBase64Url(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]{43}$/.test(s)) throw new SecureChannelError('Invalid key in link.');
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '=');
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
}

export interface SecureOptions {
  psk: Uint8Array;
  initiator: boolean;
  /** Binds the handshake to this session, for example `${sessionId}|${senderFingerprint}`. Both sides must pass the same text. */
  context: string;
  timeoutMs?: number;
}

/** Runs the handshake over `inner` and returns an encrypted Channel. Rejects (and closes `inner`) on any failure. */
export function secureChannel(inner: Channel, opts: SecureOptions): Promise<SecureChannel> {
  if (opts.psk.length !== PSK_BYTES) return Promise.reject(new SecureChannelError('Invalid key size.'));
  return new Promise((resolve, reject) => {
    const noise = new Noise('NNpsk0', opts.initiator, undefined, { psk: opts.psk });
    noise.initialise(enc.encode(`flashdrop-e2e-v1|${opts.context}`));
    let settled = false;
    const queue: unknown[] = []; // frames that arrive right after the handshake, before the owner set onmessage
    const fail = (why: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      inner.onmessage = null;
      try { inner.close(); } catch { /* already closed */ }
      reject(new SecureChannelError(why));
    };
    inner.onclose = () => fail('The connection closed during the secure handshake.');
    const timer = setTimeout(() => fail('Secure handshake timed out.'), opts.timeoutMs ?? 15_000);
    const done = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!noise.tx || !noise.rx) return fail('Secure handshake did not finish.');
      resolve(new SecureChannel(inner, noise.tx.slice(), noise.rx.slice(), queue));
    };
    inner.onmessage = (ev) => {
      if (settled) { queue.push(ev.data); return; }
      const b = toBytes(ev.data);
      if (!b) return fail('Unexpected message during the secure handshake.');
      try {
        if (opts.initiator) {
          noise.recv(b); // <- e, ee
          if (!noise.complete) return fail('Secure handshake did not finish.');
          done();
        } else {
          noise.recv(b); // -> psk, e
          inner.send(toArrayBuffer(noise.send())); // <- e, ee
          if (!noise.complete) return fail('Secure handshake did not finish.');
          done();
        }
      } catch {
        fail('Secure handshake failed. The two devices did not share the same QR code.');
      }
    };
    if (opts.initiator) {
      try { inner.send(toArrayBuffer(noise.send())); } catch { fail('Could not start the secure handshake.'); } // -> psk, e
    }
  });
}

function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

export class SecureChannel implements Channel {
  private sendKey: Uint8Array | null;
  private recvKey: Uint8Array | null;
  private sendCount = 0;
  private recvCount = 0;
  private _onmessage: ((ev: { data: unknown }) => void) | null = null;
  private pending: unknown[];
  private dead = false;
  readonly encrypted = true;

  onclose: (() => void) | null = null;
  onbufferedamountlow: (() => void) | null = null;

  constructor(private inner: Channel, sendKey: Uint8Array | null, recvKey: Uint8Array | null, early: unknown[]) {
    this.sendKey = sendKey;
    this.recvKey = recvKey;
    this.pending = early;
    inner.onmessage = (ev) => this.onFrame(ev.data);
    inner.onclose = () => { this.wipe(); this.onclose?.(); };
    inner.onbufferedamountlow = () => this.onbufferedamountlow?.();
  }

  get readyState() { return this.dead ? 'closed' as const : this.inner.readyState; }
  get bufferedAmount() { return this.inner.bufferedAmount; }
  get bufferedAmountLowThreshold() { return this.inner.bufferedAmountLowThreshold; }
  set bufferedAmountLowThreshold(v: number) { this.inner.bufferedAmountLowThreshold = v; }

  get onmessage() { return this._onmessage; }
  set onmessage(fn: ((ev: { data: unknown }) => void) | null) {
    this._onmessage = fn;
    if (fn && this.pending.length) {
      const early = this.pending;
      this.pending = [];
      queueMicrotask(() => { for (const f of early) this.onFrame(f); });
    }
  }

  send(data: string | ArrayBuffer): void {
    if (this.dead || !this.sendKey) throw new SecureChannelError('Secure channel is closed.');
    const isText = typeof data === 'string';
    const body = isText ? enc.encode(data) : new Uint8Array(data);
    const plain = new Uint8Array(1 + body.length);
    plain[0] = isText ? KIND_TEXT : KIND_BIN;
    plain.set(body, 1);
    const records: Uint8Array[] = [];
    let total = 0;
    for (let off = 0; off < plain.length || off === 0; off += MAX_PLAIN) {
      const part = plain.subarray(off, Math.min(off + MAX_PLAIN, plain.length));
      const last = off + MAX_PLAIN >= plain.length;
      if (this.sendCount >= Number.MAX_SAFE_INTEGER - 1) throw new SecureChannelError('Counter exhausted.');
      const ct = chacha20poly1305(this.sendKey, nonce(this.sendCount++), Uint8Array.of(last ? 1 : 0)).encrypt(part);
      const rec = new Uint8Array(2 + ct.length);
      rec[0] = ct.length >> 8; rec[1] = ct.length & 255;
      rec.set(ct, 2);
      records.push(rec);
      total += rec.length;
      if (last) break;
    }
    const out = new Uint8Array(total);
    let p = 0;
    for (const r of records) { out.set(r, p); p += r.length; }
    this.inner.send(toArrayBuffer(out));
  }

  close(): void {
    this.wipe();
    this.inner.close();
  }

  private wipe() {
    this.dead = true;
    this.sendKey?.fill(0); this.recvKey?.fill(0);
    this.sendKey = null; this.recvKey = null;
  }

  private onFrame(raw: unknown) {
    const b = raw instanceof Uint8Array ? raw : toBytes(raw);
    if (!b) return this.kill(); // cleartext text or unknown frame after the handshake: refuse, never downgrade
    if (this.dead || !this.recvKey) return;
    if (!this._onmessage) { this.pending.push(b); return; }
    try {
      const parts: Uint8Array[] = [];
      let off = 0;
      let sawLast = false;
      while (off < b.length) {
        if (sawLast || off + 2 > b.length) throw new SecureChannelError('Bad framing.');
        const len = (b[off] << 8) | b[off + 1];
        off += 2;
        if (len < TAG + 1 || off + len > b.length) throw new SecureChannelError('Bad framing.');
        const ct = b.subarray(off, off + len);
        off += len;
        // The associated data cannot be known before decrypting, so try "not last" first and then "last".
        const key = this.recvKey, n = nonce(this.recvCount);
        let pt: Uint8Array | null = null;
        if (off < b.length) pt = chacha20poly1305(key, n, Uint8Array.of(0)).decrypt(ct);
        else { pt = chacha20poly1305(key, n, Uint8Array.of(1)).decrypt(ct); sawLast = true; }
        this.recvCount++;
        parts.push(pt);
      }
      if (!sawLast) throw new SecureChannelError('Truncated message.');
      const all = parts.length === 1 ? parts[0] : concat(parts);
      const kind = all[0];
      const body = all.subarray(1);
      if (kind === KIND_TEXT) this._onmessage({ data: new TextDecoder('utf-8', { fatal: true }).decode(body) });
      else if (kind === KIND_BIN) this._onmessage({ data: toArrayBuffer(body) });
      else throw new SecureChannelError('Unknown message kind.');
    } catch {
      this.kill();
    }
  }

  private kill() {
    if (this.dead) return;
    this.wipe();
    try { this.inner.close(); } catch { /* ignore */ }
    this.onclose?.();
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
