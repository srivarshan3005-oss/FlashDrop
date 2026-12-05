import { parseClientFrame, type RelayMessage, type Role } from '../shared/signaling-protocol';
import type { SignalingConfig } from './config';

/**
 * Client for the FlashDrop signaling Worker. It carries connection metadata only (manifest, SDP, ICE, accept/reject).
 * File contents never touch it. Tokens are sent in the first WebSocket message, never in a URL.
 */

export type SignalCode =
  | 'unconfigured'
  | 'unreachable'
  | 'busy'
  | 'rate-limited'
  | 'not-found'
  | 'expired'
  | 'unauthorized'
  | 'already-used'
  | 'replaced'
  | 'protocol';

export class SignalError extends Error {
  constructor(message: string, readonly code: SignalCode) {
    super(message);
  }
}

export interface SessionTicket {
  id: string;
  senderToken: string;
  joinToken: string;
  ttlMs: number;
  turn: boolean;
}
export interface ReadyInfo {
  /** milliseconds until the session expires, measured by the server (no device clocks involved) */
  remainingMs: number;
  turn: boolean;
  peer: boolean;
  receiverToken?: string;
}

export interface SignalChannel {
  send(m: RelayMessage): void;
  requestTurn(): Promise<RTCIceServer[] | null>;
  close(): void;
  onMessage: (m: RelayMessage) => void;
  onPeer: (state: 'joined' | 'left') => void;
  /** Called after the socket dropped and was re-established; the caller should replay what it already sent. */
  onResume: () => void;
  /** Permanent close. `error` is null when this side closed the channel. */
  onClose: (error: SignalError | null) => void;
}

export interface SignalingApi {
  createSession(): Promise<SessionTicket>;
  open(id: string, role: Role, token: string): Promise<{ channel: SignalChannel; ready: ReadyInfo }>;
}

export const MESSAGES = {
  unconfigured: 'This copy of FlashDrop has no signaling service configured, so it cannot start a connection.',
  unreachable: 'Could not reach the FlashDrop connection service. Check your internet connection and try again.',
  busy: 'FlashDrop’s free connection service is at its daily limit. Try again tomorrow.',
  rateLimited: 'Too many connections were started from this network. Wait a few minutes and try again.',
  notFound: 'This transfer request was not found. It may have expired or already been used. Ask the sender to create a new QR code.',
  expired: 'This transfer request has expired. Ask the sender to create a new QR code.',
  unauthorized: 'This QR code is not valid.',
  alreadyUsed: 'This QR code has already been scanned by a device. Ask the sender to create a new one.',
  replaced: 'This transfer was opened in another tab or window.',
} as const;

const FATAL_SERVER_CODES: Record<string, SignalError> = {
  expired: new SignalError(MESSAGES.expired, 'expired'),
  unauthorized: new SignalError(MESSAGES.unauthorized, 'unauthorized'),
  'already-used': new SignalError(MESSAGES.alreadyUsed, 'already-used'),
  replaced: new SignalError(MESSAGES.replaced, 'replaced'),
};
const RECONNECT_DELAYS_MS = [500, 1500, 3000];
const OPEN_TIMEOUT_MS = 10_000;
const TURN_TIMEOUT_MS = 8_000;

export class WsSignaling implements SignalingApi {
  constructor(private cfg: SignalingConfig | null, private WS: typeof WebSocket = WebSocket) {}

  private need(): SignalingConfig {
    if (!this.cfg) throw new SignalError(MESSAGES.unconfigured, 'unconfigured');
    return this.cfg;
  }

  async createSession(): Promise<SessionTicket> {
    const cfg = this.need();
    let r: Response;
    try {
      r = await fetch(`${cfg.httpBase}/v1/sessions`, { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new SignalError(MESSAGES.unreachable, 'unreachable');
    }
    if (r.status === 429) {
      const b = (await r.json().catch(() => ({}))) as { error?: string };
      throw b.error === 'service-busy' ? new SignalError(MESSAGES.busy, 'busy') : new SignalError(MESSAGES.rateLimited, 'rate-limited');
    }
    if (!r.ok) throw new SignalError(MESSAGES.unreachable, 'unreachable');
    const b = (await r.json().catch(() => null)) as Partial<SessionTicket> | null;
    if (!b || typeof b.id !== 'string' || typeof b.senderToken !== 'string' || typeof b.joinToken !== 'string' || typeof b.ttlMs !== 'number') {
      throw new SignalError('The connection service sent an unexpected reply.', 'protocol');
    }
    return { id: b.id, senderToken: b.senderToken, joinToken: b.joinToken, ttlMs: b.ttlMs, turn: b.turn === true };
  }

  async open(id: string, role: Role, token: string): Promise<{ channel: SignalChannel; ready: ReadyInfo }> {
    const cfg = this.need();
    const ch = new WsChannel(cfg, this.WS, id, role, token);
    const ready = await ch.connectFirst();
    return { channel: ch, ready };
  }
}

class WsChannel implements SignalChannel {
  onMessage: SignalChannel['onMessage'] = () => {};
  onPeer: SignalChannel['onPeer'] = () => {};
  onResume: SignalChannel['onResume'] = () => {};
  onClose: SignalChannel['onClose'] = () => {};

  private ws: WebSocket | null = null;
  private closedByUs = false;
  private ended = false;
  private attempt = 0;
  private turnWaiter: ((s: RTCIceServer[] | null) => void) | null = null;
  private firstReady: ((r: ReadyInfo) => void) | null = null;
  private firstFail: ((e: SignalError) => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private cfg: SignalingConfig, private WS: typeof WebSocket, private id: string, private role: Role, private token: string) {}

  connectFirst(): Promise<ReadyInfo> {
    return new Promise<ReadyInfo>((resolve, reject) => {
      this.firstReady = resolve;
      this.firstFail = reject;
      this.dial();
      setTimeout(() => {
        if (this.firstFail) this.failFirst(new SignalError(MESSAGES.unreachable, 'unreachable'));
      }, OPEN_TIMEOUT_MS);
    });
  }

  private failFirst(e: SignalError) {
    const f = this.firstFail;
    this.firstFail = this.firstReady = null;
    this.ended = true;
    this.closedByUs = true;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    f?.(e);
  }

  private dial() {
    const ws = new this.WS(`${this.cfg.wsBase}/v1/sessions/${encodeURIComponent(this.id)}/ws`);
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', role: this.role, token: this.token }));
    ws.onmessage = (ev) => this.handle(ev.data);
    ws.onclose = () => void this.onSocketClosed(ws);
  }

  private handle(data: unknown) {
    if (typeof data !== 'string' || data.length > 70_000) return;
    let o: Record<string, unknown>;
    try {
      o = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    switch (o.t) {
      case 'ready': {
        const serverTime = Number(o.serverTime);
        const expiresAt = Number(o.expiresAt);
        const info: ReadyInfo = {
          remainingMs: Number.isFinite(serverTime) && Number.isFinite(expiresAt) ? Math.max(0, expiresAt - serverTime) : 0,
          turn: o.turn === true,
          peer: o.peer === true,
          receiverToken: typeof o.receiverToken === 'string' && /^[A-Za-z0-9_-]{22}$/.test(o.receiverToken) ? o.receiverToken : undefined,
        };
        if (info.receiverToken) this.token = info.receiverToken; // single-use join token is spent; reconnect with this one
        this.attempt = 0;
        if (this.firstReady) {
          const f = this.firstReady;
          this.firstReady = this.firstFail = null;
          f(info);
        } else this.onResume();
        return;
      }
      case 'peer':
        if (o.state === 'joined' || o.state === 'left') this.onPeer(o.state);
        return;
      case 'turn': {
        const w = this.turnWaiter;
        this.turnWaiter = null;
        w?.(Array.isArray(o.iceServers) ? (o.iceServers as RTCIceServer[]) : null);
        return;
      }
      case 'error': {
        const fatal = typeof o.code === 'string' ? FATAL_SERVER_CODES[o.code] : undefined;
        if (fatal) this.fatal(fatal);
        return; // peer-absent / forbidden / bad-message are non-fatal; the replay logic recovers from lost messages
      }
    }
    // Everything else must be a valid relay message coming from the other party.
    if (o.t === 'auth' || o.t === 'turn-req') return;
    const parsed = parseClientFrame(data);
    if (parsed.ok && parsed.value.t !== 'auth' && parsed.value.t !== 'turn-req') this.onMessage(parsed.value);
  }

  private fatal(e: SignalError) {
    if (this.firstFail) return this.failFirst(e);
    if (this.ended) return;
    this.ended = true;
    this.closedByUs = true;
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
    this.onClose(e);
  }

  private async onSocketClosed(ws: WebSocket) {
    if (ws !== this.ws || this.closedByUs || this.ended) return;
    if (this.firstFail) {
      // Failed during the initial connect. Browsers hide the HTTP status of a failed upgrade, so probe the service.
      const alive = await fetch(`${this.cfg.httpBase}/v1/health`, { cache: 'no-store', signal: AbortSignal.timeout(5000) }).then((r) => r.ok).catch(() => false);
      return this.failFirst(alive ? new SignalError(MESSAGES.notFound, 'not-found') : new SignalError(MESSAGES.unreachable, 'unreachable'));
    }
    if (this.attempt >= RECONNECT_DELAYS_MS.length) {
      this.ended = true;
      return this.onClose(new SignalError(MESSAGES.unreachable, 'unreachable'));
    }
    const delay = RECONNECT_DELAYS_MS[this.attempt++];
    this.retryTimer = setTimeout(() => {
      if (!this.closedByUs && !this.ended) this.dial();
    }, delay);
  }

  send(m: RelayMessage) {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(m));
  }

  requestTurn(): Promise<RTCIceServer[] | null> {
    if (this.ws?.readyState !== 1 || this.turnWaiter) return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.turnWaiter = null;
        resolve(null);
      }, TURN_TIMEOUT_MS);
      this.turnWaiter = (s) => {
        clearTimeout(timer);
        resolve(s);
      };
      this.ws!.send(JSON.stringify({ t: 'turn-req' }));
    });
  }

  close() {
    this.closedByUs = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const was = this.ended;
    this.ended = true;
    try {
      this.ws?.close(1000);
    } catch {
      /* ignore */
    }
    if (!was) this.onClose(null);
  }
}
