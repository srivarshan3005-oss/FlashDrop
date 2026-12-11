import { fromB64Url, MAX_SDP_CHARS, toB64Url, validateSdp } from '../shared/signaling-protocol';
import { Peer, type ConnectionPath } from './rtc';
import type { PairingLike } from './pairing';
import type { Channel } from './protocol';
import { SECURE_OVERHEAD, pskFromBase64Url, pskToBase64Url, randomPsk, secureChannel } from './secure-channel';

/** Binds the Noise handshake to both DTLS fingerprints. */
const bind = (offer: string, answer: string) =>
  ['local', offer, answer].map((s) => /^a=fingerprint:sha-256 (\S+)/m.exec(s)?.[1]?.toUpperCase() ?? s).join('|');

/**
 * Local Transfer: pairing with no internet and no signaling service. The two devices exchange two short codes
 * (offer, then answer) by QR code or copy and paste. No STUN is used, so only local-network (host) candidates
 * exist, and the direct-only policy applies. It works only where the two devices can reach each other on the
 * local network (not on guest Wi-Fi with client isolation).
 */

const PREFIX = 'FDL1.';
const MAX_CODE_CHARS = 12_000;
const MAX_INFLATED = 64 * 1024;

export type CodeKind = 'offer' | 'answer';

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array> {
  const w = stream.writable.getWriter();
  void w.write(bytes as unknown as BufferSource).then(() => w.close()).catch(() => {});
  const r = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let n = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    n += value.byteLength;
    if (n > limit) {
      await r.cancel().catch(() => {});
      throw new Error('too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(n);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.byteLength;
  }
  return out;
}

/** Remove relay candidates from a remote description. Local mode never uses a relay. */
export function stripRelayCandidates(sdp: string): string {
  return sdp.split(/\r?\n/).filter((l) => !(l.startsWith('a=candidate:') && / typ relay(?: |$)/.test(l))).join('\r\n');
}

export async function encodeCode(kind: CodeKind, sdp: string, key?: string): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify({ k: kind === 'offer' ? 'o' : 'a', s: sdp, p: key }));
  const z = await pipe(json, new CompressionStream('deflate-raw'), MAX_INFLATED);
  return PREFIX + toB64Url(z);
}

export class CodeError extends Error {}

/** Parse a pasted or scanned code. Throws CodeError with a message that is safe to show. */
export async function decodeCode(text: string, expected: CodeKind): Promise<string> {
  return (await parseCode(text, expected)).sdp;
}
async function parseCode(text: string, expected: CodeKind): Promise<{ sdp: string; key?: string }> {
  const t = text.trim().replace(/\s+/g, '');
  if (!t.startsWith(PREFIX) || t.length > MAX_CODE_CHARS) throw new CodeError('That is not a FlashDrop local code.');
  const raw = fromB64Url(t.slice(PREFIX.length));
  if (!raw) throw new CodeError('The code is damaged. Copy or scan it again.');
  let obj: unknown;
  try {
    const bytes = await pipe(raw, new DecompressionStream('deflate-raw'), MAX_INFLATED);
    obj = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new CodeError('The code is damaged or incomplete. Copy or scan it again.');
  }
  const o = obj as { k?: unknown; s?: unknown; p?: unknown };
  const want = expected === 'offer' ? 'o' : 'a';
  if (o.k !== 'o' && o.k !== 'a') throw new CodeError('That is not a FlashDrop local code.');
  if (o.k !== want) throw new CodeError(expected === 'offer' ? 'That is the other device’s reply code. Paste the code the sender showed first.' : 'That is a sender code. Paste the reply code that the receiver created.');
  const v = validateSdp(o.s);
  if (!v.ok || v.value.length > MAX_SDP_CHARS) throw new CodeError('The code does not contain a valid connection description.');
  if (!/^a=fingerprint:sha-256 /m.test(v.value)) throw new CodeError('The code has no secure fingerprint.');
  const key = typeof o.p === 'string' && /^[A-Za-z0-9_-]{43}$/.test(o.p) ? o.p : undefined;
  return { sdp: stripRelayCandidates(v.value), key };
}

abstract class LocalBase implements PairingLike {
  error = '';
  peer: Peer | null = null;
  channel: Channel | null = null;
  onChange: (() => void) | null = null;
  onConnected: ((c: Channel) => void) | null = null;
  abstract phase: string;
  encrypted = false;
  protected e2e: { psk: Uint8Array; context: string; initiator: boolean } | null = null;
  protected abstract setPhase(p: string): void;
  get connectionPath(): ConnectionPath {
    return this.peer?.connectionPath ?? 'unknown';
  }
  remainingMs() {
    return 0;
  }
  releaseSignaling() {
    /* there is no signaling service in local mode */
  }
  protected emit() {
    this.onChange?.();
  }
  protected makePeer(rtc?: typeof RTCPeerConnection, connectTimeoutMs?: number): Peer {
    const p = new Peer({ iceServers: [], directOnly: true, rtc, connectTimeoutMs: connectTimeoutMs ?? 180_000, onSignal: () => {} });
    this.peer = p;
    p.onState = (s) => {
      if (s === 'failed') this.failWith(p.failure || 'The connection failed.');
      else this.emit();
    };
    p.onChannel = (c) => {
      if (!this.e2e) {
        c.close();
        return this.failWith('No encryption key for this connection. Nothing was transferred.');
      }
      p.reservedBytes = SECURE_OVERHEAD;
      secureChannel(c, this.e2e).then(
        (sc) => {
          if (['failed', 'closed'].includes(this.phase)) return sc.close();
          this.encrypted = true;
          this.onSecured();
          this.channel = sc;
          this.setPhase('connected');
          this.emit();
          this.onConnected?.(sc);
        },
        () => this.failWith('Could not verify the other device. Nothing was transferred.'),
      );
    };
    return p;
  }
  protected onSecured() {}
  protected failWith(msg: string) {
    if (['failed', 'closed'].includes(this.phase)) return;
    this.error = msg;
    this.peer?.close();
    this.setPhase('failed');
    this.emit();
  }
  close() {
    if (this.phase === 'closed') return;
    this.peer?.close();
    this.setPhase('closed');
    this.emit();
  }
}

export type LocalSenderPhase = 'creating' | 'code' | 'connecting' | 'connected' | 'failed' | 'closed';
export class LocalSender extends LocalBase {
  phase: LocalSenderPhase = 'creating';
  offerCode = '';
  private psk = randomPsk();
  private offerSdp = '';
  peerName = 'the receiver';
  constructor(private o: { rtc?: typeof RTCPeerConnection; connectTimeoutMs?: number; stream?: MediaStream } = {}) {
    super();
  }
  protected setPhase(p: string) {
    this.phase = p as LocalSenderPhase;
  }
  /** Media is not covered by the data-channel handshake, so it stays blank until the viewer is verified. */
  private setMedia(on: boolean) {
    this.o.stream?.getTracks().forEach((t) => (t.enabled = on));
  }
  protected onSecured() {
    this.setMedia(true);
  }
  async start(): Promise<void> {
    this.setMedia(false);
    try {
      const peer = this.makePeer(this.o.rtc, this.o.connectTimeoutMs);
      if (this.o.stream) peer.addStream(this.o.stream); // screen sharing: the stream the person picked
      await peer.prepareOffer();
      await peer.startOffer([]);
      const sdp = await peer.gatheredSdp();
      if (!/a=candidate:/.test(sdp)) throw new Error('No local network address was found. Connect this device to Wi-Fi or Ethernet and try again.');
      this.offerSdp = sdp;
      this.offerCode = await encodeCode('offer', sdp, pskToBase64Url(this.psk));
      this.phase = 'code';
      this.emit();
    } catch (e) {
      this.failWith(e instanceof Error ? e.message : 'Could not create the local code.');
    }
  }
  /** The receiver's reply code, pasted or scanned. */
  async applyAnswer(text: string): Promise<void> {
    if (this.phase !== 'code') return;
    try {
      const sdp = await decodeCode(text, 'answer');
      this.e2e = { psk: this.psk, context: bind(this.offerSdp, sdp), initiator: false };
      this.phase = 'connecting';
      this.emit();
      await this.peer!.applyAnswer(sdp);
    } catch (e) {
      if (e instanceof CodeError) {
        this.error = e.message; // recoverable: the user can paste again
        this.emit();
      } else this.failWith(e instanceof Error ? e.message : 'Could not apply the reply code.');
    }
  }
}

export type LocalReceiverPhase = 'idle' | 'answer' | 'connecting' | 'connected' | 'failed' | 'closed';
export class LocalReceiver extends LocalBase {
  phase: LocalReceiverPhase = 'idle';
  answerCode = '';
  /** A shared screen arrived from the sender. */
  onStream: ((s: MediaStream) => void) | null = null;
  constructor(private o: { rtc?: typeof RTCPeerConnection; connectTimeoutMs?: number } = {}) {
    super();
  }
  protected setPhase(p: string) {
    this.phase = p as LocalReceiverPhase;
  }
  /** The sender's code, pasted or scanned. Produces the reply code to show back to the sender. */
  async start(text: string): Promise<void> {
    try {
      const { sdp: offer, key } = await parseCode(text, 'offer');
      if (!key) throw new CodeError('This code has no encryption key. Update FlashDrop on the sending device.');
      const peer = this.makePeer(this.o.rtc, this.o.connectTimeoutMs);
      peer.onTrack = (s) => this.onStream?.(s);
      const answer = await peer.acceptOffer(offer, []);
      void answer;
      const sdp = await peer.gatheredSdp();
      this.e2e = { psk: pskFromBase64Url(key), context: bind(offer, sdp), initiator: true };
      this.answerCode = await encodeCode('answer', sdp);
      this.phase = 'answer';
      this.emit();
    } catch (e) {
      if (e instanceof CodeError) {
        this.error = e.message;
        this.emit();
      } else this.failWith(e instanceof Error ? e.message : 'Could not use that code.');
    }
  }
}
