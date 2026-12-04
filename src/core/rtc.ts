import type { Channel } from './protocol';
import { decodeSignal, encodeSignal, verificationCode, type SignalPayload } from './signaling';

export type PeerState = 'new' | 'gathering' | 'waiting-for-reply' | 'connecting' | 'connected' | 'failed' | 'closed';

export interface PeerOptions {
  deviceName: string;
  /** Public STUN servers help across different networks. Off by default because it contacts a third party. */
  useStun: boolean;
  connectTimeoutMs?: number;
  /** Test hook / advanced: override ICE servers entirely. */
  iceServers?: RTCIceServer[];
  /** Test hook: RTCPeerConnection implementation. */
  rtc?: typeof RTCPeerConnection;
}

export const STUN_SERVERS: RTCIceServer[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
const CHANNEL_LABEL = 'flashdrop';
/**
 * Upper bound on how long we wait for ICE gathering before using the candidates found so far. With public STUN
 * enabled the QR payload does not exist until gathering finishes (or this ceiling passes), so anything that waits
 * for the QR code, including tests, must allow at least this long.
 */
export const ICE_GATHER_TIMEOUT_MS = 6000;

export class Peer {
  state: PeerState = 'new';
  failure = '';
  peerName = '';
  /** Six-digit code both people compare once connected. */
  verification = '';
  onState: ((s: PeerState) => void) | null = null;
  onChannel: ((c: Channel) => void) | null = null;

  private pc: RTCPeerConnection;
  private channel: RTCDataChannel | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private localSdp = '';
  private offerSignalAt = 0;

  constructor(private opts: PeerOptions) {
    const RTC = opts.rtc ?? RTCPeerConnection;
    this.pc = new RTC({ iceServers: opts.iceServers ?? (opts.useStun ? STUN_SERVERS : []) });
    this.pc.onconnectionstatechange = () => this.onPcState();
    this.pc.oniceconnectionstatechange = () => this.onPcState();
    this.pc.ondatachannel = (e) => this.bind(e.channel);
  }

  private set(s: PeerState, failure = '') {
    if (this.state === 'closed' || (this.state === 'failed' && s !== 'closed')) return;
    this.state = s;
    if (failure) this.failure = failure;
    this.onState?.(s);
  }

  private onPcState() {
    const c = this.pc.connectionState;
    const i = this.pc.iceConnectionState;
    if (c === 'failed' || i === 'failed') this.fail(this.explainFailure());
    else if (c === 'disconnected' && this.state === 'connected') this.fail('The connection to the other device was lost.');
  }

  private explainFailure(): string {
    return this.opts.useStun
      ? 'The devices could not reach each other directly. A strict firewall or a network that blocks peer-to-peer traffic (common on mobile data, school and office Wi-Fi) is the usual cause. Try both devices on the same Wi-Fi or a phone hotspot.'
      : 'The devices could not reach each other. Local-network mode only works when both are on the same Wi-Fi, hotspot or LAN. To connect across different networks, turn on “Use public STUN servers” in Settings on both devices.';
  }

  private fail(reason: string) {
    this.clearTimer();
    this.set('failed', reason);
    try {
      this.pc.close();
    } catch {
      /* already closed */
    }
  }

  private clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private armConnectTimeout() {
    this.clearTimer();
    this.timer = setTimeout(() => {
      if (this.state !== 'connected') this.fail('Timed out while connecting. ' + this.explainFailure());
    }, this.opts.connectTimeoutMs ?? 30_000);
  }

  private bind(dc: RTCDataChannel) {
    dc.binaryType = 'arraybuffer';
    this.channel = dc;
    const announce = () => {
      this.clearTimer();
      this.set('connected');
      this.onChannel?.(dc as unknown as Channel);
    };
    if (dc.readyState === 'open') announce();
    else dc.onopen = announce;
  }

  private async gather(): Promise<string> {
    this.set('gathering');
    await new Promise<void>((resolve) => {
      if (this.pc.iceGatheringState === 'complete') return resolve();
      const done = () => {
        if (this.pc.iceGatheringState === 'complete') {
          this.pc.removeEventListener('icegatheringstatechange', done);
          resolve();
        }
      };
      this.pc.addEventListener('icegatheringstatechange', done);
      setTimeout(resolve, ICE_GATHER_TIMEOUT_MS); // use whatever candidates exist by then
    });
    const sdp = this.pc.localDescription?.sdp;
    if (!sdp) throw new Error('Could not create a connection description.');
    this.localSdp = sdp;
    return sdp;
  }

  /** Sender side, step 1: produce the code to show as text/QR. */
  async createOffer(): Promise<string> {
    this.bind(this.pc.createDataChannel(CHANNEL_LABEL, { ordered: true }));
    await this.pc.setLocalDescription(await this.pc.createOffer());
    const sdp = await this.gather();
    this.offerSignalAt = Date.now();
    const code = await encodeSignal({ k: 'offer', sdp, c: this.offerSignalAt, n: this.opts.deviceName });
    this.set('waiting-for-reply');
    return code;
  }

  /** Sender side, step 2: apply the receiver's reply code. */
  async applyAnswer(code: string): Promise<void> {
    if (this.state !== 'waiting-for-reply') throw new Error('This connection is not waiting for a reply.');
    const p = await decodeSignal(code, 'answer');
    if (p.c < this.offerSignalAt - 1000) throw new Error('This reply belongs to an older connection.');
    this.peerName = p.n;
    this.verification = await verificationCode(this.localSdp, p.sdp);
    this.set('connecting');
    this.armConnectTimeout();
    await this.pc.setRemoteDescription({ type: 'answer', sdp: p.sdp });
  }

  /** Receiver side: take the sender's code, return the reply code to give back. */
  async acceptOffer(code: string): Promise<{ answer: string; offer: SignalPayload }> {
    const offer = await decodeSignal(code, 'offer');
    this.peerName = offer.n;
    await this.pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    await this.pc.setLocalDescription(await this.pc.createAnswer());
    const sdp = await this.gather();
    this.verification = await verificationCode(sdp, offer.sdp);
    const answer = await encodeSignal({ k: 'answer', sdp, c: Date.now(), n: this.opts.deviceName });
    this.set('connecting');
    this.armConnectTimeout();
    return { answer, offer };
  }

  close() {
    this.clearTimer();
    try {
      this.channel?.close();
      this.pc.close();
    } catch {
      /* ignore */
    }
    this.set('closed');
  }
}
