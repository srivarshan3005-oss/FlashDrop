import { parseClientFrame, RELAY_ALLOWED, newToken, type RelayMessage, type Role } from '../../src/shared/signaling-protocol';
import { MESSAGES, SignalError, type ReadyInfo, type SessionTicket, type SignalChannel, type SignalingApi } from '../../src/core/signaling';

/**
 * TEST DOUBLE (not the real service). An in-memory stand-in for the signaling Worker that enforces the same relay
 * rules: token auth, single-use join token, per-role allowed message types, schema validation. The real Worker is
 * tested separately in worker/test against workerd. Used to drive real WebRTC (werift) through the pairing logic.
 */
interface Session {
  senderToken: string;
  joinToken: string;
  receiverToken?: string;
  joined: boolean;
  ends: Partial<Record<Role, End>>;
  gone: boolean;
}

export class MemoryHub implements SignalingApi {
  sessions = new Map<string, Session>();
  /** every frame that crossed the hub, for assertions about ordering and consent */
  log: { from: Role; msg: RelayMessage }[] = [];
  /** when set, TURN is "enabled" and these servers are returned */
  turn: RTCIceServer[] | null = null;
  turnRequests = 0;
  /** optional tamper hook applied to relayed messages */
  tamper?: (from: Role, m: RelayMessage) => RelayMessage;
  private n = 0;

  async createSession(): Promise<SessionTicket> {
    const id = `${String(++this.n).padStart(2, '0')}${'A'.repeat(41)}`;
    const s: Session = { senderToken: newToken(), joinToken: newToken(), joined: false, ends: {}, gone: false };
    this.sessions.set(id, s);
    return { id, senderToken: s.senderToken, joinToken: s.joinToken, ttlMs: 300_000, turn: !!this.turn };
  }

  async open(id: string, role: Role, token: string): Promise<{ channel: SignalChannel; ready: ReadyInfo }> {
    const s = this.sessions.get(id);
    if (!s || s.gone) throw new SignalError(MESSAGES.notFound, 'not-found');
    let receiverToken: string | undefined;
    if (role === 'sender') {
      if (token !== s.senderToken) throw new SignalError(MESSAGES.unauthorized, 'unauthorized');
    } else if (!s.joined) {
      if (token !== s.joinToken) throw new SignalError(MESSAGES.unauthorized, 'unauthorized');
      s.joined = true;
      receiverToken = s.receiverToken = newToken();
    } else if (token === s.receiverToken) {
      /* reconnect */
    } else if (token === s.joinToken) throw new SignalError(MESSAGES.alreadyUsed, 'already-used');
    else throw new SignalError(MESSAGES.unauthorized, 'unauthorized');

    const end = new End(this, s, role);
    s.ends[role] = end;
    const peer = s.ends[role === 'sender' ? 'receiver' : 'sender'];
    queueMicrotask(() => peer?.channel.onPeer('joined'));
    return { channel: end.channel, ready: { remainingMs: 300_000, turn: !!this.turn, peer: !!peer, receiverToken } };
  }

  /** Simulate the signaling socket of `role` dropping (messages sent meanwhile are lost). */
  drop(id: string, role: Role) {
    this.sessions.get(id)!.ends[role]!.online = false;
  }
  /** Simulate it reconnecting. */
  resume(id: string, role: Role) {
    const e = this.sessions.get(id)!.ends[role]!;
    e.online = true;
    e.channel.onResume();
  }
  /** Simulate server-side expiry (alarm): close both ends with the expired error. */
  expire(id: string) {
    const s = this.sessions.get(id)!;
    s.gone = true;
    for (const e of Object.values(s.ends)) e?.channel.onClose(new SignalError(MESSAGES.expired, 'expired'));
  }
}

class End {
  online = true;
  channel: SignalChannel;
  constructor(private hub: MemoryHub, private s: Session, private role: Role) {
    const other = () => this.s.ends[this.role === 'sender' ? 'receiver' : 'sender'];
    this.channel = {
      onMessage: () => {},
      onPeer: () => {},
      onResume: () => {},
      onClose: () => {},
      send: (m) => {
        if (!this.online || this.s.gone) return;
        const parsed = parseClientFrame(JSON.stringify(m));
        if (!parsed.ok || parsed.value.t === 'auth' || parsed.value.t === 'turn-req') return;
        if (!RELAY_ALLOWED[this.role].includes(parsed.value.t)) return;
        this.hub.log.push({ from: this.role, msg: parsed.value as RelayMessage });
        const to = other();
        if (!to || !to.online) return;
        const out = this.hub.tamper ? this.hub.tamper(this.role, parsed.value as RelayMessage) : (parsed.value as RelayMessage);
        setTimeout(() => to.channel.onMessage(out), 0);
        if (parsed.value.t === 'reject' || parsed.value.t === 'bye') this.s.gone = true;
      },
      requestTurn: async () => {
        this.hub.turnRequests++;
        return this.hub.turn;
      },
      close: () => {
        const to = other();
        this.channel.onClose(null);
        if (to) setTimeout(() => to.channel.onPeer('left'), 0);
      },
    };
  }
}
