import type { Channel } from './protocol';
import { toB64Url, type IceCandidateInit } from '../shared/signaling-protocol';
import { analyzeStats, type PathReport } from './diagnostics';

/**
 * RTCPeerConnection + DataChannel wrapper using trickle ICE. Signaling is somebody else's job: the Peer hands every
 * signaling message it produces to `onSignal` and is fed remote messages through its methods.
 */

export type PeerState = 'new' | 'ready' | 'connecting' | 'connected' | 'failed' | 'closed';
export type ConnectionPath = 'direct' | 'relay' | 'unknown';
export type PeerSignal = { t: 'offer' | 'answer'; sdp: string } | { t: 'ice'; c: IceCandidateInit | null };

export interface PeerOptions {
  /** STUN (and, when available, TURN) servers. */
  iceServers: RTCIceServer[];
  /** Force all traffic through a TURN relay (tests and strict-privacy use). */
  relayOnly?: boolean;
  /** true when a TURN relay is part of iceServers; only changes the wording of failures */
  hasRelay?: boolean;
  connectTimeoutMs?: number;
  /** How long a "disconnected" connection may recover on its own before we restart ICE or give up. */
  disconnectGraceMs?: number;
  /** base64url SHA-256 DTLS fingerprint that the remote offer must carry. Set by the receiver from the QR code. */
  pinFingerprint?: string;
  /**
   * Strict direct-only policy (Global Direct and Local modes): TURN servers are never configured, remote relay
   * candidates are ignored, and the channel is only announced after the selected ICE path was verified as direct.
   */
  directOnly?: boolean;
  /** Share one DTLS certificate between several peers so a single QR fingerprint pins all of them. */
  certificates?: RTCCertificate[];
  /** Test hook: RTCPeerConnection implementation. */
  rtc?: typeof RTCPeerConnection;
  onSignal: (m: PeerSignal) => void;
}

export const STUN_SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const CHANNEL_LABEL = 'flashdrop';
export const DEFAULT_CONNECT_TIMEOUT_MS = 45_000;
const MAX_ICE_RESTARTS = 2;

/* ---------------------------------------------------------------- fingerprints */

/** `a=fingerprint:<alg> <hex:hex>` lines from an SDP. */
export function sdpFingerprints(sdp: string): { alg: string; hex: string }[] {
  return [...sdp.matchAll(/^a=fingerprint:(\S+) ([0-9A-Fa-f:]+)\s*$/gm)].map((m) => ({ alg: m[1].toLowerCase(), hex: m[2].toUpperCase() }));
}

/** "AA:BB:..." -> base64url of the raw bytes (43 characters for SHA-256). */
export function fingerprintToB64(hex: string): string {
  const bytes = Uint8Array.from(hex.split(':').map((h) => parseInt(h, 16)));
  return toB64Url(bytes);
}

/** Sender side: the pin to put in the QR code. */
export function pinFromSdp(sdp: string): string {
  const fps = sdpFingerprints(sdp).filter((f) => f.alg === 'sha-256');
  if (fps.length !== 1) throw new Error('Could not read the secure connection fingerprint.');
  return fingerprintToB64(fps[0].hex);
}

/** Receiver side: every fingerprint in the offer must be the SHA-256 one that was in the QR code. */
export function matchesPin(sdp: string, pin: string): boolean {
  const fps = sdpFingerprints(sdp);
  return fps.length > 0 && fps.every((f) => f.alg === 'sha-256' && fingerprintToB64(f.hex) === pin);
}

const isTurnUrl = (s: RTCIceServer) => [s.urls].flat().some((u) => /^turns?:/i.test(u));
export const isRelayCandidate = (candidate: string) => / typ relay(?: |$)/.test(candidate);

export class Peer {
  state: PeerState = 'new';
  /** remote relay candidates dropped because of the direct-only policy */
  blockedRelay = 0;
  failure = '';
  connectionPath: ConnectionPath = 'unknown';
  onState: ((s: PeerState) => void) | null = null;
  onChannel: ((c: Channel) => void) | null = null;
  /** Remote media arrived (screen sharing). Never used by file transfers. */
  onTrack: ((stream: MediaStream, track: MediaStreamTrack) => void) | null = null;

  private pc: RTCPeerConnection;
  private channel: RTCDataChannel | null = null;
  private role: 'offerer' | 'answerer' | null = null;
  private pendingOffer: RTCSessionDescriptionInit | null = null;
  private remoteSet = false;
  private queued: IceCandidateInit[] = [];
  private seen = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private pathTimer: ReturnType<typeof setTimeout> | null = null;
  private restarts = 0;
  private baseServers: RTCIceServer[];

  constructor(private opts: PeerOptions) {
    const RTC = opts.rtc ?? RTCPeerConnection;
    this.baseServers = opts.directOnly ? opts.iceServers.filter((s) => !isTurnUrl(s)) : opts.iceServers;
    this.pc = new RTC({ iceServers: this.baseServers, iceTransportPolicy: opts.relayOnly && !opts.directOnly ? 'relay' : 'all', ...(opts.certificates?.length ? { certificates: opts.certificates } : {}) });
    this.pc.onconnectionstatechange = () => this.onPcState();
    this.pc.oniceconnectionstatechange = () => this.onPcState();
    this.pc.onicecandidate = (e) => {
      const c = e.candidate;
      if (!c) return this.opts.onSignal({ t: 'ice', c: null });
      if (!c.candidate) return;
      const init: IceCandidateInit = { candidate: c.candidate, sdpMid: c.sdpMid ?? null, sdpMLineIndex: c.sdpMLineIndex ?? null };
      if (c.usernameFragment) init.usernameFragment = c.usernameFragment;
      this.opts.onSignal({ t: 'ice', c: init });
    };
    this.pc.ondatachannel = (e) => this.bind(e.channel);
    this.pc.ontrack = (e) => this.onTrack?.(e.streams[0] ?? new MediaStream([e.track]), e.track);
  }

  /** Offerer only, before prepareOffer(): send this stream's tracks (screen sharing). The person chose the stream. */
  addStream(stream: MediaStream): void {
    for (const t of stream.getTracks()) this.pc.addTrack(t, stream);
  }
  videoSender(): RTCRtpSender | null {
    return this.pc.getSenders().find((s) => s.track?.kind === 'video') ?? null;
  }
  getStats(): Promise<RTCStatsReport> {
    return this.pc.getStats();
  }

  private set(s: PeerState, failure = '') {
    if (this.state === 'closed' || (this.state === 'failed' && s !== 'closed')) return;
    this.state = s;
    if (failure) this.failure = failure;
    this.onState?.(s);
  }

  /* ------------------------------------------------------------ failures */

  private explainFailure(): string {
    if (this.opts.directOnly) {
      return 'A direct connection between the two devices could not be established. Strict NAT, carrier-grade NAT, a firewall or a VPN on either side can prevent it, and this mode never falls back to a relay. Try again, switch one device to a different network, or use Online mode if a relay is acceptable.';
    }
    return this.opts.hasRelay
      ? 'The two devices could not connect, even through the relay. A very strict firewall may be blocking both. Try the same Wi-Fi network on both devices.'
      : 'The two devices could not connect directly. This is common when one of them is on mobile data or a strict office or school network. Try again with both devices on the same Wi-Fi, or ask whoever runs this FlashDrop to enable the relay.';
  }

  private fail(reason: string) {
    this.clearTimers();
    this.set('failed', reason);
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
  }

  private clearTimers() {
    for (const t of [this.timer, this.graceTimer, this.pathTimer]) if (t) clearTimeout(t);
    this.timer = this.graceTimer = this.pathTimer = null;
  }

  private armConnectTimeout() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.state !== 'connected') this.fail('Timed out while connecting. ' + this.explainFailure());
    }, this.opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS);
  }

  private onPcState() {
    const c = this.pc.connectionState;
    const i = this.pc.iceConnectionState;
    if (c === 'failed' || i === 'failed') return void this.onLost();
    if (c === 'connected' || i === 'connected' || i === 'completed') {
      if (this.graceTimer) clearTimeout(this.graceTimer);
      this.graceTimer = null;
      return;
    }
    if ((c === 'disconnected' || i === 'disconnected') && this.state === 'connected' && !this.graceTimer) {
      this.graceTimer = setTimeout(() => {
        this.graceTimer = null;
        if (this.pc.connectionState === 'disconnected' || this.pc.iceConnectionState === 'disconnected') void this.onLost();
      }, this.opts.disconnectGraceMs ?? 8000);
    }
  }

  /** Connection failed or stayed disconnected. Try an ICE restart first (offerer only), otherwise fail honestly. */
  private async onLost() {
    if (this.state === 'closed' || this.state === 'failed') return;
    if (this.state === 'connected' && this.role === 'offerer' && this.restarts < MAX_ICE_RESTARTS) {
      this.restarts++;
      try {
        this.pc.restartIce?.();
        const offer = await this.pc.createOffer({ iceRestart: true });
        await this.pc.setLocalDescription(offer);
        this.opts.onSignal({ t: 'offer', sdp: offer.sdp ?? '' });
        // Give the restart a bounded amount of time to work.
        this.graceTimer = setTimeout(() => {
          this.graceTimer = null;
          if (this.pc.connectionState !== 'connected') this.fail('The connection to the other device was lost.');
        }, 15_000);
        return;
      } catch {
        /* fall through to failure */
      }
    }
    this.fail(this.state === 'connected' ? 'The connection to the other device was lost.' : this.explainFailure());
  }

  /* ------------------------------------------------------------ data channel */

  private bind(dc: RTCDataChannel) {
    dc.binaryType = 'arraybuffer';
    this.channel = dc;
    const announce = () => {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      if (this.opts.directOnly) {
        void this.verifyDirect().then((ok) => {
          if (this.state === 'closed' || this.state === 'failed') return;
          if (!ok) return this.fail('The connection was not a verified direct path, so FlashDrop refused to transfer anything. ' + this.explainFailure());
          this.set('connected');
          this.pathTimer = setTimeout(() => void this.detectPath(), 1500);
          this.onChannel?.(dc as unknown as Channel);
        });
        return;
      }
      this.set('connected');
      this.pathTimer = setTimeout(() => void this.detectPath(), 1500);
      void this.detectPath();
      this.onChannel?.(dc as unknown as Channel);
    };
    if (dc.readyState === 'open') announce();
    else dc.onopen = announce;
  }

  /** Whether the selected route is a direct one or goes through the relay. Reported to the user honestly. */
  async detectPath(): Promise<ConnectionPath> {
    const r = await this.diagnostics();
    if (r && r.path !== 'unknown') {
      this.connectionPath = r.path;
      this.onState?.(this.state);
    }
    return this.connectionPath;
  }

  /** Bytes the layer above adds to every message (end-to-end encryption framing); the usable maximum shrinks by this much. */
  reservedBytes = 0;
  /** Largest single DataChannel message the peer accepts (negotiated), minus reserved bytes. Conservative 64 KiB when it cannot be read. */
  get maxMessageSize(): number {
    const m = (this.pc as unknown as { sctp?: { maxMessageSize?: number } }).sctp?.maxMessageSize;
    const base = typeof m === 'number' && m > 0 ? Math.min(m, 256 * 1024) : 64 * 1024;
    return Math.max(4096, base - this.reservedBytes);
  }

  /** Safe-to-display connection report (candidate types, protocol, RTT, counters). Null when stats are unavailable. */
  async diagnostics(): Promise<PathReport | null> {
    try {
      return analyzeStats((await this.pc.getStats()) as unknown as Map<string, Record<string, unknown>>);
    } catch {
      return null;
    }
  }

  /** Direct-only gate: the selected pair must be reported as non-relay. A few retries, because stats lag the channel opening. */
  private async verifyDirect(): Promise<boolean> {
    for (let i = 0; i < 8; i++) {
      const r = await this.diagnostics();
      if (r?.path === 'relay') return false;
      if (r?.path === 'direct') {
        this.connectionPath = 'direct';
        return true;
      }
      await new Promise((res) => setTimeout(res, 150));
    }
    return false;
  }

  /** Non-trickle helper (Local mode): resolves with the local description including every gathered candidate. */
  async gatheredSdp(timeoutMs = 4000, graceMs = 11_000): Promise<string> {
    const wait = () => new Promise((r) => setTimeout(r, 40));
    const hasCandidate = () => /a=candidate:/.test(this.pc.localDescription?.sdp ?? '');
    const end = Date.now() + timeoutMs;
    while (this.pc.iceGatheringState !== 'complete' && Date.now() < end) await wait();
    // Some browsers never report "complete", and a slow or busy device may not have produced its first candidate within
    // the normal wait. While there is still nothing to offer, keep waiting up to a hard cap. Once a candidate exists
    // (the usual case) or gathering has finished, this adds no delay.
    const hardEnd = end + graceMs;
    while (!hasCandidate() && this.pc.iceGatheringState !== 'complete' && Date.now() < hardEnd) await wait();
    return this.pc.localDescription?.sdp ?? '';
  }

  /* ------------------------------------------------------------ offerer (sender) */

  /** Create the data channel and offer WITHOUT starting ICE, so the certificate fingerprint can go into the QR code. */
  async prepareOffer(): Promise<{ fingerprint: string }> {
    this.role = 'offerer';
    this.bind(this.pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
    const offer = await this.pc.createOffer();
    if (!offer.sdp) throw new Error('Could not create a connection description.');
    this.pendingOffer = offer;
    this.set('ready');
    return { fingerprint: pinFromSdp(offer.sdp) };
  }

  /** Start ICE gathering (optionally with relay servers received from the signaling service). Returns the offer SDP. */
  async startOffer(extraServers: RTCIceServer[] = []): Promise<string> {
    if (!this.pendingOffer) throw new Error('prepareOffer() must be called first.');
    this.applyServers(extraServers);
    await this.pc.setLocalDescription(this.pendingOffer);
    return this.pendingOffer.sdp!;
  }

  /** Apply the receiver's answer. Also used for the answer to an ICE-restart offer. */
  async applyAnswer(sdp: string): Promise<void> {
    if (this.state === 'closed' || this.state === 'failed') return;
    if (this.pc.signalingState !== 'have-local-offer') return; // duplicate answer after a signaling reconnect
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    await this.flushQueued();
    if (this.state === 'ready') this.set('connecting');
    this.armConnectTimeout();
  }

  /* ------------------------------------------------------------ answerer (receiver) */

  /** Receiver: validate the offer against the QR pin, apply it and return the answer SDP. Call only after the user accepted. */
  async acceptOffer(sdp: string, extraServers: RTCIceServer[] = []): Promise<string> {
    if (this.opts.pinFingerprint && !matchesPin(sdp, this.opts.pinFingerprint)) {
      throw new Error('The sender’s secure connection did not match its QR code. Do not continue; ask the sender to start again.');
    }
    this.role = 'answerer';
    this.applyServers(extraServers);
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    await this.flushQueued();
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    this.set('connecting');
    this.armConnectTimeout();
    return answer.sdp ?? '';
  }

  /** Receiver: the sender restarted ICE after a network change. Same pin check, then answer. */
  async answerRestart(sdp: string): Promise<string | null> {
    if (this.role !== 'answerer' || this.state === 'closed' || this.state === 'failed') return null;
    if (this.opts.pinFingerprint && !matchesPin(sdp, this.opts.pinFingerprint)) return null;
    await this.pc.setRemoteDescription({ type: 'offer', sdp });
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    return answer.sdp ?? '';
  }

  /* ------------------------------------------------------------ candidates */

  /** Add a remote candidate (already validated by the signaling layer). Duplicates are ignored. */
  async addRemoteCandidate(c: IceCandidateInit | null): Promise<void> {
    if (!c) return; // end-of-candidates is implicit
    if (this.opts.directOnly && isRelayCandidate(c.candidate)) {
      this.blockedRelay++;
      return;
    }
    if (this.seen.has(c.candidate)) return;
    this.seen.add(c.candidate);
    if (!this.remoteSet && this.pc.remoteDescription === null) {
      this.queued.push(c);
      return;
    }
    await this.add(c);
  }

  private async add(c: IceCandidateInit) {
    try {
      await this.pc.addIceCandidate({ candidate: c.candidate, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment });
    } catch {
      /* a stale candidate from before an ICE restart is harmless */
    }
  }

  private async flushQueued() {
    this.remoteSet = true;
    const q = this.queued.splice(0);
    for (const c of q) await this.add(c);
  }

  private applyServers(extra: RTCIceServer[]) {
    if (this.opts.directOnly) return; // never configure a relay in direct-only mode
    if (!extra.length) return;
    if (extra.some((s) => [s.urls].flat().some((u) => u.startsWith('turn')))) this.opts.hasRelay = true;
    try {
      this.pc.setConfiguration({ iceServers: [...this.baseServers, ...extra], iceTransportPolicy: this.opts.relayOnly ? 'relay' : 'all' });
    } catch {
      /* configuration could not be changed; continue with STUN only */
    }
  }

  close() {
    this.clearTimers();
    try {
      this.channel?.close();
      this.pc.close();
    } catch {
      /* ignore */
    }
    this.set('closed');
  }
}

/**
 * One DTLS certificate shared by every peer of a multi-receiver lobby, so the single QR code can pin them all.
 * Returns null when the browser cannot generate certificates (multi-receiver is then unavailable, honestly).
 */
export async function createSharedCertificate(RTC: typeof RTCPeerConnection = RTCPeerConnection): Promise<{ certificate: RTCCertificate; fingerprint: string } | null> {
  try {
    const gen = (RTC as unknown as { generateCertificate?: (a: { name: string; namedCurve: string }) => Promise<RTCCertificate> }).generateCertificate;
    if (!gen) return null;
    const certificate = await gen.call(RTC, { name: 'ECDSA', namedCurve: 'P-256' });
    const pc = new RTC({ certificates: [certificate], iceServers: [] });
    pc.createDataChannel('fp');
    const offer = await pc.createOffer();
    pc.close();
    return { certificate, fingerprint: pinFromSdp(offer.sdp ?? '') };
  } catch {
    return null;
  }
}
