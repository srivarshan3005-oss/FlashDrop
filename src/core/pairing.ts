import { cleanText, type IceCandidateInit, type Manifest, type RelayMessage } from '../shared/signaling-protocol';
import { Peer, matchesPin, STUN_SERVERS, type ConnectionPath, type PeerSignal } from './rtc';
import { MESSAGES, SignalError, type SignalChannel, type SignalingApi } from './signaling';
import { buildJoinLink, type JoinInfo } from './signal-link';
import { SECURE_OVERHEAD, pskFromBase64Url, pskToBase64Url, randomPsk, secureChannel } from './secure-channel';
import { sanitizePath } from './sanitize';
import type { Channel } from './protocol';

/**
 * Pairing orchestration for the one-scan flow. Framework free: it talks to a SignalingApi and a Peer, so it runs in
 * browsers and in Node tests alike.
 *
 *   Sender                                       Receiver
 *   create session, prepare offer, show QR
 *                                                scan QR once -> join -> receives manifest + offer
 *                                                shows names/sizes -> user presses Accept
 *                                   <-- accept, answer, ICE (automatic return signaling) --
 *   apply answer, ICE both ways -> data channel opens -> transfer engine starts
 */

export const MAX_MANIFEST_FILES = 200;
const MAX_MANIFEST_BYTES = 40_000;
const PEER_LEFT_GRACE_MS = 10_000;
const REVIEW_WAIT_MS = 15_000;
const ACCEPT_WAIT_MS = 60_000;
const HISTORY_CAP = 300;

export interface FileDescriptor {
  path: string[];
  size: number;
  type: string;
}

/** What the receiver is shown and approves. */
export interface ReceiverManifest {
  senderName: string;
  count: number;
  total: number;
  files: { path: string[]; size: number; type: string }[];
  /** true when the sender sent more files than the list shows */
  truncated: boolean;
}

export type SenderPhase = 'creating' | 'waiting' | 'joined' | 'accepted' | 'connecting' | 'connected' | 'rejected' | 'failed' | 'closed';
export type ReceiverPhase = 'joining' | 'review' | 'accepted' | 'connecting' | 'connected' | 'declined' | 'failed' | 'closed';

/** What the session layer needs from any pairing flow (online one-scan, lobby slot, or local codes). */
export interface PairingLike {
  readonly phase: string;
  readonly error: string;
  readonly encrypted: boolean;
  readonly peer: Peer | null;
  readonly connectionPath: ConnectionPath;
  onChange: (() => void) | null;
  onConnected: ((c: Channel) => void) | null;
  remainingMs(): number;
  releaseSignaling(): void;
  close(): void;
}

const mono = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

abstract class PairingBase<P extends string> {
  abstract phase: P;
  error = '';
  peer: Peer | null = null;
  channel: Channel | null = null;
  onChange: (() => void) | null = null;
  /** Fired once when the data channel is open. */
  onConnected: ((c: Channel) => void) | null = null;

  /** End-to-end key material for this connection, when the QR link carried a secret. Set before the data channel opens. */
  protected e2e: { psk: Uint8Array; context: string; initiator: boolean } | null = null;
  /** true once messages on `channel` are end-to-end encrypted (QR-link sessions only) */
  encrypted = false;

  protected sig: SignalChannel | null = null;
  protected history: RelayMessage[] = [];
  protected peerPresent = false;
  protected deadline = 0;
  protected timers = new Set<ReturnType<typeof setTimeout>>();
  protected leftTimer: ReturnType<typeof setTimeout> | null = null;

  protected abstract terminal(): boolean;
  protected abstract failedPhase(): P;
  protected abstract closedPhase(): P;
  protected abstract setPhase(p: P): void;

  /** Milliseconds until the server expires this session (monotonic clock; unaffected by device clock differences). */
  remainingMs(): number {
    return this.deadline ? Math.max(0, this.deadline - mono()) : 0;
  }
  get connectionPath(): ConnectionPath {
    return this.peer?.connectionPath ?? 'unknown';
  }

  protected emit() {
    this.onChange?.();
  }
  protected timer(ms: number, fn: () => void) {
    const t = setTimeout(() => {
      this.timers.delete(t);
      fn();
    }, ms);
    this.timers.add(t);
    return t;
  }
  protected clearTimers() {
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    if (this.leftTimer) clearTimeout(this.leftTimer);
    this.leftTimer = null;
  }

  protected send(m: RelayMessage) {
    this.history.push(m);
    if (this.history.length > HISTORY_CAP) this.history.shift();
    if (this.peerPresent) this.sig?.send(m);
  }
  /** After a signaling reconnect, resend everything: the other side ignores duplicates. */
  protected replay() {
    for (const m of this.history) this.sig?.send(m);
  }

  /**
   * Candidates are held back while an SDP is being produced, so the SDP always goes out first. (Some stacks emit
   * candidates before setLocalDescription resolves.) The remote side also tolerates any order by queueing.
   */
  private gate: RelayMessage[] | null = null;
  protected holdCandidates() {
    this.gate = [];
  }
  protected openGate() {
    const held = this.gate ?? [];
    this.gate = null;
    for (const m of held) this.send(m);
  }
  protected onPeerSignal = (s: PeerSignal) => {
    const m: RelayMessage = s.t === 'ice' ? { t: 'ice', c: s.c } : { t: s.t, sdp: s.sdp };
    if (this.gate && m.t === 'ice') this.gate.push(m);
    else this.send(m);
  };

  /** End with a failure the user can understand. Tells the other side so it does not have to wait for a timeout. */
  protected fail(message: string, tellPeer = true) {
    if (this.terminal()) return;
    this.error = message;
    this.clearTimers();
    if (tellPeer) this.sig?.send({ t: 'bye' });
    this.sig?.close();
    this.peer?.close();
    this.setPhase(this.failedPhase());
    this.emit();
  }

  protected failFrom(e: unknown) {
    this.fail(e instanceof SignalError ? e.message : e instanceof Error ? e.message : 'Something went wrong while connecting.', !(e instanceof SignalError));
  }

  protected bindSignal(ch: SignalChannel) {
    this.sig = ch;
    ch.onClose = (err) => {
      // After the connection is up, peers talk directly; signaling ending is not a failure.
      if (err && !this.terminal() && !this.channel) this.fail(err.message, false);
    };
    ch.onResume = () => {
      if (!this.terminal() && !this.channel && this.peerPresent) this.replay();
    };
  }

  protected bindPeer(p: Peer) {
    this.peer = p;
    p.onState = (s) => {
      if (s === 'failed') this.fail(p.failure || 'The connection failed.');
      else this.emit();
    };
    p.onChannel = (c) => {
      const e2e = this.e2e;
      if (!e2e) {
        c.close();
        return this.fail('This join has no encryption key, so nothing was transferred. Scan the QR code or open the full link.');
      }
      p.reservedBytes = SECURE_OVERHEAD;
      secureChannel(c, e2e).then(
        (sc) => {
          if (this.terminal()) { sc.close(); return; }
          this.encrypted = sc.encrypted;
          this.channelReady(sc);
        },
        (err: unknown) => this.fail(err instanceof Error ? err.message : 'Secure handshake failed.', false),
      );
    };
  }
  protected channelReady(c: Channel) {
    this.channel = c;
    this.clearTimers();
    this.setPhase(this.connectedPhase());
    this.emit();
    this.onConnected?.(c);
  }
  protected abstract connectedPhase(): P;

  /** Peer finished with signaling (transfer done or user left). Safe to call repeatedly. */
  releaseSignaling() {
    this.clearTimers();
    this.sig?.send({ t: 'bye' });
    this.sig?.close();
  }

  close() {
    if (this.phase === this.closedPhase()) return;
    this.clearTimers();
    this.sig?.send({ t: 'bye' });
    this.sig?.close();
    this.peer?.close();
    this.setPhase(this.closedPhase());
    this.emit();
  }
}

/* ============================================================================ sender */

export interface SenderPairingOptions {
  api: SignalingApi;
  appBase: string;
  deviceName: string;
  files: FileDescriptor[];
  useStun: boolean;
  relayOnly?: boolean;
  /** Global Direct: no relay, ever, and the selected path must be verified direct before data flows */
  directOnly?: boolean;
  /** Lobby slots share one certificate so the single QR fingerprint pins every slot */
  certificates?: RTCCertificate[];
  rtc?: typeof RTCPeerConnection;
  connectTimeoutMs?: number;
  /** Lobby slots: the lobby's QR key (the receiver has it from the shared QR link). Without it a fresh key is made for the join link. */
  e2ePsk?: Uint8Array;
}

export function buildManifest(deviceName: string, files: FileDescriptor[]): Manifest {
  const total = files.reduce((a, f) => a + f.size, 0);
  let list = files.slice(0, MAX_MANIFEST_FILES).map((f) => ({ p: f.path.join('/').slice(0, 400), s: f.size, y: (f.type || 'application/octet-stream').slice(0, 100) }));
  const make = (): Manifest => ({ t: 'manifest', name: deviceName.slice(0, 60), count: files.length, total, files: list });
  while (list.length > 1 && JSON.stringify(make()).length > MAX_MANIFEST_BYTES) list = list.slice(0, Math.ceil(list.length / 2));
  return make();
}

export class SenderPairing extends PairingBase<SenderPhase> {
  phase: SenderPhase = 'creating';
  link = '';
  /** receiver's device label, known once it accepts */
  peerName = '';
  private turnAvailable = false;
  private sessionId = '';

  constructor(private o: SenderPairingOptions) {
    super();
  }
  protected terminal = () => ['rejected', 'failed', 'closed'].includes(this.phase);
  protected failedPhase = (): SenderPhase => 'failed';
  protected closedPhase = (): SenderPhase => 'closed';
  protected connectedPhase = (): SenderPhase => 'connected';
  protected setPhase(p: SenderPhase) {
    this.phase = p;
  }

  async start(): Promise<void> {
    try {
      const ticket = await this.o.api.createSession();
      this.sessionId = ticket.id;
      const { channel, ready } = await this.o.api.open(ticket.id, 'sender', ticket.senderToken);
      this.bindSignal(channel);
      channel.onMessage = (m) => void this.onMessage(m).catch((e) => this.failFrom(e));
      channel.onPeer = (s) => this.onPeer(s);
      this.turnAvailable = ready.turn;
      this.deadline = mono() + ready.remainingMs;
      const peer = new Peer({
        iceServers: this.o.useStun ? STUN_SERVERS : [],
        relayOnly: this.o.relayOnly,
        directOnly: this.o.directOnly,
        certificates: this.o.certificates,
        rtc: this.o.rtc,
        connectTimeoutMs: this.o.connectTimeoutMs,
        onSignal: this.onPeerSignal,
      });
      this.bindPeer(peer);
      const { fingerprint } = await peer.prepareOffer();
      const psk = this.o.e2ePsk ?? randomPsk();
      this.e2e = { psk, context: `${ticket.id}|${fingerprint}`, initiator: false };
      this.link = buildJoinLink(this.o.appBase, { id: ticket.id, token: ticket.joinToken, fp: fingerprint, psk: pskToBase64Url(psk), ...(this.o.directOnly ? { direct: true } : {}) });
      this.phase = 'waiting';
      this.timer(ready.remainingMs, () => {
        if (this.phase === 'waiting') this.fail(MESSAGES.expired, true);
      });
      this.emit();
      if (ready.peer) this.onPeer('joined');
    } catch (e) {
      this.failFrom(e);
    }
  }

  private onPeer(state: 'joined' | 'left') {
    if (this.terminal() || this.channel) return;
    if (state === 'joined') {
      if (this.leftTimer) clearTimeout(this.leftTimer);
      this.leftTimer = null;
      const first = !this.peerPresent && this.phase === 'waiting';
      this.peerPresent = true;
      if (first) {
        this.phase = 'joined';
        this.emit();
        void this.negotiate().catch((e) => this.failFrom(e));
      } else this.replay();
    } else {
      this.peerPresent = false;
      this.leftTimer = setTimeout(() => this.fail('The other device disconnected before the transfer started.', false), PEER_LEFT_GRACE_MS);
    }
  }

  /** The receiver scanned the QR: now (and only now) start ICE and send what the receiver must approve. */
  private async negotiate() {
    let extra: RTCIceServer[] = [];
    if (this.turnAvailable && !this.o.directOnly) extra = (await this.sig?.requestTurn()) ?? [];
    this.holdCandidates();
    const sdp = await this.peer!.startOffer(extra);
    this.send(buildManifest(this.o.deviceName, this.o.files));
    this.send({ t: 'offer', sdp });
    this.openGate();
    // Candidates produced from here on are streamed by the Peer's onSignal as they are found.
  }

  private async onMessage(m: RelayMessage) {
    if (this.terminal()) return;
    switch (m.t) {
      case 'accept':
        if (this.phase !== 'joined') return;
        this.peerName = cleanText(m.name ?? '', 60) || 'the receiver';
        this.phase = 'accepted';
        this.timer(ACCEPT_WAIT_MS, () => {
          if (this.phase === 'accepted') this.fail('The receiver accepted but did not finish connecting. Try again.');
        });
        this.emit();
        return;
      case 'answer':
        if (this.phase !== 'accepted' && this.phase !== 'joined' && this.phase !== 'connecting' && this.phase !== 'connected') return;
        await this.peer!.applyAnswer(m.sdp);
        if (this.phase === 'accepted' || this.phase === 'joined') {
          this.phase = 'connecting';
          this.emit();
        }
        return;
      case 'ice':
        await this.peer?.addRemoteCandidate(m.c);
        return;
      case 'reject':
        this.error = `${this.peerName || 'The receiver'} declined the transfer.${m.reason ? ' ' + m.reason : ''}`;
        this.clearTimers();
        this.sig?.close();
        this.peer?.close();
        this.phase = 'rejected';
        this.emit();
        return;
      case 'bye':
        if (!this.channel) this.fail('The receiver closed the connection.', false);
        return;
    }
  }

  /** Sender cancels before the connection is up. */
  cancel() {
    this.close();
  }
  get id() {
    return this.sessionId;
  }
}

/* ============================================================================ receiver */

export interface ReceiverPairingOptions {
  api: SignalingApi;
  join: JoinInfo;
  deviceName: string;
  useStun: boolean;
  relayOnly?: boolean;
  directOnly?: boolean;
  rtc?: typeof RTCPeerConnection;
  connectTimeoutMs?: number;
}

export function toReceiverManifest(m: Manifest): ReceiverManifest | null {
  const files = m.files.map((f) => ({ path: sanitizePath(f.p), size: f.s, type: f.y }));
  const listed = files.reduce((a, f) => a + f.size, 0);
  if (m.count === files.length && listed !== m.total) return null;
  if (listed > m.total) return null;
  return { senderName: m.name, count: m.count, total: m.total, files, truncated: m.count > files.length };
}

/** True when the transfer announced over the data channel is exactly what the user approved. */
export function matchesApproved(approved: ReceiverManifest, offer: { files: { path: string[]; size: number }[]; total: number }): boolean {
  if (offer.files.length !== approved.count || offer.total !== approved.total) return false;
  return approved.files.every((f, i) => {
    const o = offer.files[i];
    return !!o && o.size === f.size && o.path.join('/').slice(0, 400) === f.path.join('/').slice(0, 400);
  });
}

export class ReceiverPairing extends PairingBase<ReceiverPhase> {
  phase: ReceiverPhase = 'joining';
  manifest: ReceiverManifest | null = null;
  private offerSdp = '';
  private buffered: IceCandidateInit[] = [];
  private turnAvailable = false;

  constructor(private o: ReceiverPairingOptions) {
    super();
    if (o.join.psk) this.e2e = { psk: pskFromBase64Url(o.join.psk), context: `${o.join.id}|${o.join.fp}`, initiator: true };
  }
  protected terminal = () => ['declined', 'failed', 'closed'].includes(this.phase);
  protected failedPhase = (): ReceiverPhase => 'failed';
  protected closedPhase = (): ReceiverPhase => 'closed';
  protected connectedPhase = (): ReceiverPhase => 'connected';
  protected setPhase(p: ReceiverPhase) {
    this.phase = p;
  }
  get senderName() {
    return this.manifest?.senderName ?? '';
  }

  async start(): Promise<void> {
    try {
      const { channel, ready } = await this.o.api.open(this.o.join.id, 'receiver', this.o.join.token);
      this.bindSignal(channel);
      channel.onMessage = (m) => void this.onMessage(m).catch((e) => this.failFrom(e));
      channel.onPeer = (s) => this.onPeer(s);
      this.turnAvailable = ready.turn;
      this.deadline = mono() + ready.remainingMs;
      this.peerPresent = true;
      this.timer(REVIEW_WAIT_MS, () => {
        if (this.phase === 'joining') this.fail('The sender did not respond. Ask them to keep FlashDrop open on their screen and scan again.');
      });
      this.timer(ready.remainingMs, () => {
        if (this.phase === 'review') this.fail(MESSAGES.expired, true);
      });
      this.emit();
    } catch (e) {
      this.failFrom(e);
    }
  }

  private onPeer(state: 'joined' | 'left') {
    if (this.terminal() || this.channel) return;
    if (state === 'joined') {
      if (this.leftTimer) clearTimeout(this.leftTimer);
      this.leftTimer = null;
      this.peerPresent = true;
      this.replay();
    } else {
      this.peerPresent = false;
      this.leftTimer = setTimeout(() => this.fail('The sender went offline before the transfer started.', false), PEER_LEFT_GRACE_MS);
    }
  }

  private async onMessage(m: RelayMessage) {
    if (this.terminal()) return;
    switch (m.t) {
      case 'manifest': {
        if (this.manifest) return;
        const rm = toReceiverManifest(m);
        if (!rm) return this.fail('The sender’s file list was inconsistent, so the request was cancelled.');
        this.manifest = rm;
        this.maybeReview();
        return;
      }
      case 'offer':
        if (this.phase === 'connected' || this.phase === 'connecting') {
          const ans = await this.peer?.answerRestart(m.sdp); // sender restarted ICE after a network change
          if (ans) this.send({ t: 'answer', sdp: ans });
          return;
        }
        if (this.offerSdp) return;
        if (!matchesPin(m.sdp, this.o.join.fp)) {
          return this.fail('The sender’s secure connection did not match its QR code. Nothing was transferred. Ask the sender to start again.');
        }
        this.offerSdp = m.sdp;
        this.maybeReview();
        return;
      case 'ice':
        if (this.peer) await this.peer.addRemoteCandidate(m.c);
        else if (m.c && this.buffered.length < 200) this.buffered.push(m.c);
        return;
      case 'bye':
        if (!this.channel) this.fail('The sender cancelled the transfer.', false);
        return;
    }
  }

  private maybeReview() {
    if (this.phase === 'joining' && this.manifest && this.offerSdp) {
      this.phase = 'review';
      this.emit();
    }
  }

  /** The user pressed Accept. Everything after this is automatic. */
  async accept(): Promise<void> {
    if (this.phase !== 'review') return;
    this.phase = 'accepted';
    this.emit();
    try {
      this.send({ t: 'accept', name: this.o.deviceName.slice(0, 60) });
      let extra: RTCIceServer[] = [];
      const direct = this.o.directOnly ?? this.o.join.direct ?? false;
      if (this.turnAvailable && !direct) extra = (await this.sig?.requestTurn()) ?? [];
      const peer = new Peer({
        iceServers: this.o.useStun ? STUN_SERVERS : [],
        relayOnly: this.o.relayOnly,
        directOnly: direct,
        rtc: this.o.rtc,
        connectTimeoutMs: this.o.connectTimeoutMs,
        pinFingerprint: this.o.join.fp,
        onSignal: this.onPeerSignal,
      });
      this.bindPeer(peer);
      for (const c of this.buffered.splice(0)) await peer.addRemoteCandidate(c);
      this.holdCandidates();
      const answer = await peer.acceptOffer(this.offerSdp, extra);
      this.send({ t: 'answer', sdp: answer });
      this.openGate();
      if (this.phase === 'accepted') {
        this.phase = 'connecting';
        this.emit();
      }
    } catch (e) {
      this.failFrom(e);
    }
  }

  /** The user pressed Reject: tell the sender and clean everything up. */
  reject(reason?: string) {
    if (this.phase !== 'review' && this.phase !== 'joining') return;
    this.clearTimers();
    this.sig?.send({ t: 'reject', reason });
    this.sig?.close();
    this.peer?.close();
    this.phase = 'declined';
    this.emit();
  }
}
