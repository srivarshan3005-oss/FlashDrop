import { cleanText } from '../shared/signaling-protocol';
import { type JoinInfo } from './signal-link';
import type { SignalingConfig } from './config';
import { MESSAGES, SignalError, WsSignaling, type SessionTicket, type SignalingApi } from './signaling';

/**
 * Multi-receiver lobby client. One QR code (the lobby link) can be scanned by many receivers:
 *
 *   receiver --claim(name)--> LobbyRoom --notifies--> sender (sees a join request)
 *   sender approves or rejects each request individually
 *   approve: the Worker creates an ordinary two-party session for that receiver and hands each side its credentials
 *   receiver --poll--> gets its own single-use session ticket, then continues exactly like a one-to-one join
 *
 * Each receiver therefore has its own session, its own WebRTC connection and its own failure domain. The lobby only
 * carries join requests; file contents never touch it.
 */

export interface LobbyTicket {
  id: string;
  senderToken: string;
  joinToken: string;
  ttlMs: number;
  max: number;
}

export interface LobbyClaim {
  claimId: string;
  name: string;
}

export type ClaimResult =
  | { status: 'pending' }
  | { status: 'rejected' }
  | { status: 'approved'; sessionId: string; joinToken: string };

export const PLACEHOLDER_TOKEN = 'A'.repeat(22);
const ID_RE = /^[A-Za-z0-9_-]{43}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

export class LobbyApi {
  constructor(private cfg: SignalingConfig | null, private WS: typeof WebSocket = WebSocket) {}

  private need(): SignalingConfig {
    if (!this.cfg) throw new SignalError(MESSAGES.unconfigured, 'unconfigured');
    return this.cfg;
  }

  private async post(path: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const cfg = this.need();
    let r: Response;
    try {
      r = await fetch(`${cfg.httpBase}${path}`, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
    } catch {
      throw new SignalError(MESSAGES.unreachable, 'unreachable');
    }
    const json = ((await r.json().catch(() => ({}))) as Record<string, unknown>) ?? {};
    return { status: r.status, json };
  }

  async create(): Promise<LobbyTicket> {
    const { status, json: b } = await this.post('/v1/lobbies', {});
    if (status === 429) throw b.error === 'service-busy' ? new SignalError(MESSAGES.busy, 'busy') : new SignalError(MESSAGES.rateLimited, 'rate-limited');
    if (status !== 201 || typeof b.id !== 'string' || !ID_RE.test(b.id) || typeof b.senderToken !== 'string' || typeof b.joinToken !== 'string' || typeof b.ttlMs !== 'number') {
      throw new SignalError('The connection service does not support multiple receivers (it may need to be updated).', 'protocol');
    }
    return { id: b.id, senderToken: b.senderToken, joinToken: b.joinToken, ttlMs: b.ttlMs, max: typeof b.max === 'number' ? b.max : 8 };
  }

  /** Receiver: ask to join the lobby. Returns what is needed to poll for the sender's decision. */
  async claim(id: string, token: string, name: string): Promise<{ claimId: string; pollToken: string }> {
    const { status, json: b } = await this.post(`/v1/lobbies/${encodeURIComponent(id)}/claims`, { token, name: cleanText(name, 60) });
    if (status === 201 && typeof b.claimId === 'string' && typeof b.pollToken === 'string') return { claimId: b.claimId, pollToken: b.pollToken };
    if (status === 404 || b.error === 'not-found') throw new SignalError(MESSAGES.notFound, 'not-found');
    if (b.error === 'expired') throw new SignalError(MESSAGES.expired, 'expired');
    if (b.error === 'unauthorized') throw new SignalError(MESSAGES.unauthorized, 'unauthorized');
    if (b.error === 'full') throw new SignalError('This sender already has the maximum number of receivers.', 'busy');
    if (status === 429) throw new SignalError(MESSAGES.rateLimited, 'rate-limited');
    throw new SignalError(MESSAGES.unreachable, 'unreachable');
  }

  async poll(id: string, claimId: string, pollToken: string): Promise<ClaimResult> {
    const { status, json: b } = await this.post(`/v1/lobbies/${encodeURIComponent(id)}/claims/${encodeURIComponent(claimId)}/poll`, { pollToken });
    if (status === 404) throw new SignalError(MESSAGES.expired, 'expired');
    if (b.status === 'rejected') return { status: 'rejected' };
    if (b.status === 'approved' && typeof b.sessionId === 'string' && ID_RE.test(b.sessionId) && typeof b.joinToken === 'string' && TOKEN_RE.test(b.joinToken)) {
      return { status: 'approved', sessionId: b.sessionId, joinToken: b.joinToken };
    }
    return { status: 'pending' };
  }

  /** Six-digit-only pairing is disabled until an audited PAKE is available. */
  async createCode(_t: LobbyTicket, _fp: string, _direct: boolean): Promise<{ code: string; ttlMs: number }> {
    throw new SignalError('Six-digit pairing is disabled until audited PAKE authentication is available. Use the QR link instead.', 'protocol');
  }

  /** Six-digit-only pairing is disabled until an audited PAKE is available. */
  async redeemCode(_code: string): Promise<JoinInfo> {
    throw new SignalError('Six-digit pairing is disabled until audited PAKE authentication is available. Scan the sender QR code instead.', 'protocol');
  }

  /** Sender: live channel that delivers join requests and sends decisions. */
  async openSender(id: string, token: string): Promise<LobbyChannel> {
    const cfg = this.need();
    const ch = new LobbyChannel(cfg, this.WS, id, token);
    await ch.connect();
    return ch;
  }
}

export class LobbyChannel {
  onClaim: (c: LobbyClaim) => void = () => {};
  onGone: (claimId: string) => void = () => {};
  onClose: (e: SignalError | null) => void = () => {};
  onSlot: (claimId: string, t: SessionTicket) => void = () => {};
  remainingMs = 0;
  max = 8;
  private ws: WebSocket | null = null;
  private done = false;

  constructor(private cfg: SignalingConfig, private WS: typeof WebSocket, private id: string, private token: string) {}

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new this.WS(`${this.cfg.wsBase}/v1/lobbies/${encodeURIComponent(this.id)}/ws`);
      this.ws = ws;
      const timer = setTimeout(() => fail(new SignalError(MESSAGES.unreachable, 'unreachable')), 10_000);
      let settled = false;
      const fail = (e: SignalError) => {
        if (settled) return this.finish(e);
        settled = true;
        clearTimeout(timer);
        this.done = true;
        try { ws.close(); } catch { /* ignore */ }
        reject(e);
      };
      ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: this.token }));
      ws.onclose = () => (settled ? this.finish(this.done ? null : new SignalError(MESSAGES.unreachable, 'unreachable')) : fail(new SignalError(MESSAGES.unreachable, 'unreachable')));
      ws.onmessage = (ev) => {
        if (typeof ev.data !== 'string' || ev.data.length > 20_000) return;
        let o: Record<string, unknown>;
        try { o = JSON.parse(ev.data) as Record<string, unknown>; } catch { return; }
        if (o.t === 'ready') {
          const st = Number(o.serverTime), ex = Number(o.expiresAt);
          this.remainingMs = Number.isFinite(st) && Number.isFinite(ex) ? Math.max(0, ex - st) : 0;
          if (typeof o.max === 'number') this.max = o.max;
          if (!settled) { settled = true; clearTimeout(timer); resolve(); }
        } else if (o.t === 'error') {
          fail(o.code === 'expired' ? new SignalError(MESSAGES.expired, 'expired') : new SignalError(MESSAGES.unauthorized, 'unauthorized'));
        } else if (o.t === 'claim' && typeof o.claimId === 'string' && typeof o.name === 'string') {
          this.onClaim({ claimId: o.claimId, name: cleanText(o.name, 60) || 'Unknown device' });
        } else if (o.t === 'claim-gone' && typeof o.claimId === 'string') {
          this.onGone(o.claimId);
        } else if (o.t === 'slot' && typeof o.claimId === 'string' && o.ticket && typeof o.ticket === 'object') {
          const t = o.ticket as Record<string, unknown>;
          if (typeof t.id === 'string' && ID_RE.test(t.id) && typeof t.senderToken === 'string' && typeof t.ttlMs === 'number') {
            this.onSlot(o.claimId, { id: t.id, senderToken: t.senderToken, joinToken: PLACEHOLDER_TOKEN, ttlMs: t.ttlMs, turn: t.turn === true });
          }
        }
      };
    });
  }
  private finish(e: SignalError | null) {
    if (this.done && e) return;
    this.done = true;
    this.onClose(e);
  }
  approve(claimId: string) {
    this.ws?.send(JSON.stringify({ t: 'approve', claimId }));
  }
  reject(claimId: string) {
    this.ws?.send(JSON.stringify({ t: 'reject', claimId }));
  }
  close() {
    this.done = true;
    try { this.ws?.close(1000); } catch { /* ignore */ }
  }
}

/**
 * A SignalingApi for one lobby slot: the ticket was created by the lobby, so createSession just hands it out and
 * open() delegates to the normal session socket. This lets SenderPairing be reused unchanged for every receiver.
 */
export class SlotSignaling implements SignalingApi {
  private inner: WsSignaling;
  constructor(cfg: SignalingConfig | null, private ticket: SessionTicket) {
    this.inner = new WsSignaling(cfg);
  }
  createSession(): Promise<SessionTicket> {
    return Promise.resolve(this.ticket);
  }
  open(id: string, role: 'sender' | 'receiver', token: string) {
    return this.inner.open(id, role, token);
  }
}
