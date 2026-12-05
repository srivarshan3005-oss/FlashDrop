import { DurableObject } from 'cloudflare:workers';
import {
  bytesToHex, fromB64Url, hexToBytes, MAX_MESSAGES_PER_SOCKET, newToken, normalizeTurnResponse, parseClientFrame,
  RELAY_ALLOWED, safeEqual, sha256Hex, toB64Url, type Role,
} from '../../src/shared/signaling-protocol';

/**
 * FlashDrop signaling Worker.
 *
 * Relays WebRTC connection metadata (manifest, SDP, ICE candidates, accept/reject) between exactly two parties.
 * It never sees file contents. Nothing is logged. Session state lives in a Durable Object and is deleted when the
 * session ends or expires. See ../README.md for limits, privacy and deployment.
 */

export interface Env {
  SESSION: DurableObjectNamespace<SessionRoom>;
  LIMITER: DurableObjectNamespace<Limiter>;
  /** Comma-separated list of origins allowed to use the API (e.g. https://user.github.io). */
  ALLOWED_ORIGINS: string;
  /** "true" only for local tests with non-browser clients that send no Origin header. */
  ALLOW_NO_ORIGIN?: string;
  PENDING_TTL_SECONDS?: string;
  CONNECT_TTL_SECONDS?: string;
  MAX_SESSION_SECONDS?: string;
  MAX_SESSIONS_PER_DAY?: string;
  MAX_SESSIONS_PER_IP_PER_10MIN?: string;
  MAX_TURN_PER_DAY?: string;
  MAX_TURN_PER_IP_PER_HOUR?: string;
  /** Optional TURN. Both must be set to enable. TURN_API_TOKEN must be a Worker *secret*. */
  TURN_KEY_ID?: string;
  TURN_API_TOKEN?: string;
  TURN_TTL_SECONDS?: string;
  /** Test hook only. Defaults to Cloudflare's API host. */
  TURN_API_BASE?: string;
}

const num = (v: string | undefined, d: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : d;
};
const turnEnabled = (env: Env) => !!env.TURN_KEY_ID && !!env.TURN_API_TOKEN;

/* ------------------------------------------------------------------ HTTP entry */

function cors(origin: string | null): Record<string, string> {
  return origin
    ? { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Access-Control-Allow-Methods': 'POST, GET, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '600' }
    : {};
}
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...extra } });

function originOk(req: Request, env: Env): { ok: boolean; origin: string | null } {
  const origin = req.headers.get('Origin');
  if (!origin) return { ok: env.ALLOW_NO_ORIGIN === 'true', origin: null };
  const allowed = env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  return { ok: allowed.includes(origin), origin };
}

async function ipHash(req: Request): Promise<string> {
  return (await sha256Hex(req.headers.get('CF-Connecting-IP') ?? 'unknown')).slice(0, 32);
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const { ok, origin } = originOk(req, env);
  const h = cors(origin);

  if (req.method === 'OPTIONS') return ok ? new Response(null, { status: 204, headers: h }) : new Response(null, { status: 403 });
  if (url.pathname === '/v1/health') return json({ ok: true, turn: turnEnabled(env) }, 200, ok ? h : {});
  if (!ok) return json({ error: 'origin-not-allowed' }, 403);

  if (url.pathname === '/v1/sessions' && req.method === 'POST') {
    const lim = env.LIMITER.get(env.LIMITER.idFromName('global'));
    const r = await lim.check('session', await ipHash(req));
    if (!r.ok) return json({ error: r.reason === 'daily' ? 'service-busy' : 'rate-limited', retryAfter: r.retryAfter }, 429, { ...h, 'Retry-After': String(r.retryAfter) });
    const id = env.SESSION.newUniqueId();
    const senderToken = newToken();
    const joinToken = newToken();
    const now = Date.now();
    const pending = num(env.PENDING_TTL_SECONDS, 300) * 1000;
    const stub = env.SESSION.get(id);
    await stub.init({
      createdAt: now,
      expiresAt: now + pending,
      senderHash: await sha256Hex(senderToken),
      joinHash: await sha256Hex(joinToken),
      joined: false,
    });
    return json({ id: toB64Url(hexToBytes(id.toString())), senderToken, joinToken, ttlMs: pending, turn: turnEnabled(env) }, 201, h);
  }

  const m = /^\/v1\/sessions\/([A-Za-z0-9_-]{43})\/ws$/.exec(url.pathname);
  if (m && req.method === 'GET') {
    const bytes = fromB64Url(m[1]);
    if (!bytes || bytes.length !== 32) return json({ error: 'not-found' }, 404, h);
    let id: DurableObjectId;
    try {
      id = env.SESSION.idFromString(bytesToHex(bytes)); // throws for ids this namespace never issued
    } catch {
      return json({ error: 'not-found' }, 404, h);
    }
    const fwd = new Request(req);
    fwd.headers.set('X-FD-IP', await ipHash(req));
    return env.SESSION.get(id).fetch(fwd);
  }
  return json({ error: 'not-found' }, 404, h);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    try {
      return await route(req, env);
    } catch {
      return json({ error: 'internal' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

/* ------------------------------------------------------------------ session room */

interface SessionRecord {
  createdAt: number;
  expiresAt: number;
  senderHash: string;
  joinHash: string;
  receiverHash?: string;
  joined: boolean;
}
interface Attach {
  role: Role | null;
  n: number;
  tc: number;
  ip: string;
}
const MAX_SOCKETS = 6;

export class SessionRoom extends DurableObject<Env> {
  private cache: SessionRecord | null | undefined;

  async init(rec: SessionRecord): Promise<void> {
    this.cache = rec;
    await this.ctx.storage.put('s', rec);
    await this.ctx.storage.setAlarm(rec.expiresAt);
  }

  private async rec(): Promise<SessionRecord | null> {
    if (this.cache === undefined) this.cache = (await this.ctx.storage.get<SessionRecord>('s')) ?? null;
    return this.cache;
  }
  private live(rec: SessionRecord | null): rec is SessionRecord {
    return !!rec && Date.now() < rec.expiresAt;
  }

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
    if (!this.live(await this.rec())) return json({ error: 'not-found' }, 404);
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return json({ error: 'too-many-connections' }, 429);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ role: null, n: 0, tc: 0, ip: request.headers.get('X-FD-IP') ?? '' } satisfies Attach);
    return new Response(null, { status: 101, webSocket: client });
  }

  private att(ws: WebSocket): Attach {
    return (ws.deserializeAttachment() as Attach | null) ?? { role: null, n: 0, tc: 0, ip: '' };
  }
  private peerOf(role: Role): WebSocket | undefined {
    const other: Role = role === 'sender' ? 'receiver' : 'sender';
    return this.ctx.getWebSockets().find((w) => this.att(w).role === other && w.readyState === WebSocket.READY_STATE_OPEN);
  }
  private send(ws: WebSocket, msg: unknown) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket already closed */
    }
  }

  async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const a = this.att(ws);
    a.n++;
    if (a.n > MAX_MESSAGES_PER_SOCKET) return void ws.close(4008, 'rate-limited');
    ws.serializeAttachment(a);

    const parsed = parseClientFrame(data);
    if (!parsed.ok) {
      this.send(ws, { t: 'error', code: 'bad-message' });
      if (!a.role) ws.close(4003, 'unauthorized');
      return;
    }
    const f = parsed.value;
    if (f.t === 'auth') return this.auth(ws, a, f.role, f.token);
    if (!a.role) return void ws.close(4003, 'unauthorized');

    const rec = await this.rec();
    if (!this.live(rec)) {
      this.send(ws, { t: 'error', code: 'expired' });
      return void ws.close(4001, 'expired');
    }
    if (f.t === 'turn-req') return this.turn(ws, a);
    if (!RELAY_ALLOWED[a.role].includes(f.t)) return this.send(ws, { t: 'error', code: 'forbidden', for: f.t });

    const peer = this.peerOf(a.role);
    if (!peer) return this.send(ws, { t: 'error', code: 'peer-absent', for: f.t });
    peer.send(JSON.stringify(f));
    if (f.t === 'reject' || f.t === 'bye') await this.end(1000, 'done');
  }

  private async auth(ws: WebSocket, a: Attach, role: Role, token: string): Promise<void> {
    if (a.role) return; // already authenticated
    const rec = await this.rec();
    if (!this.live(rec)) {
      this.send(ws, { t: 'error', code: 'expired' });
      return void ws.close(4001, 'expired');
    }
    const h = await sha256Hex(token);
    let receiverToken: string | undefined;
    if (role === 'sender') {
      if (!safeEqual(h, rec.senderHash)) return this.deny(ws, 'unauthorized', 4003);
    } else if (!rec.joined) {
      if (!safeEqual(h, rec.joinHash)) return this.deny(ws, 'unauthorized', 4003);
      receiverToken = newToken(); // single-use join token is now consumed; this one is for reconnects
      rec.joined = true;
      rec.receiverHash = await sha256Hex(receiverToken);
      rec.expiresAt = Math.min(rec.createdAt + num(this.env.MAX_SESSION_SECONDS, 1800) * 1000, Date.now() + num(this.env.CONNECT_TTL_SECONDS, 600) * 1000);
      await this.ctx.storage.put('s', rec);
      await this.ctx.storage.setAlarm(rec.expiresAt);
    } else if (rec.receiverHash && safeEqual(h, rec.receiverHash)) {
      /* receiver reconnecting with its own token */
    } else if (safeEqual(h, rec.joinHash)) {
      return this.deny(ws, 'already-used', 4010); // replay of a QR code that was already scanned
    } else {
      return this.deny(ws, 'unauthorized', 4003);
    }
    for (const other of this.ctx.getWebSockets()) {
      if (other !== ws && this.att(other).role === role) {
        this.send(other, { t: 'error', code: 'replaced' });
        other.close(4009, 'replaced');
      }
    }
    a.role = role;
    ws.serializeAttachment(a);
    const peer = this.peerOf(role);
    this.send(ws, { t: 'ready', role, expiresAt: rec.expiresAt, serverTime: Date.now(), turn: turnEnabled(this.env), peer: !!peer, ...(receiverToken ? { receiverToken } : {}) });
    if (peer) this.send(peer, { t: 'peer', state: 'joined' });
  }

  private deny(ws: WebSocket, code: string, closeCode: number) {
    this.send(ws, { t: 'error', code });
    ws.close(closeCode, code);
  }

  private async turn(ws: WebSocket, a: Attach): Promise<void> {
    const reply = (m: Record<string, unknown>) => this.send(ws, { t: 'turn', ...m });
    if (!turnEnabled(this.env)) return reply({ error: 'disabled' });
    if (a.tc >= 3) return reply({ error: 'limit' });
    a.tc++;
    ws.serializeAttachment(a);
    const lim = this.env.LIMITER.get(this.env.LIMITER.idFromName('global'));
    const r = await lim.check('turn', a.ip);
    if (!r.ok) return reply({ error: 'busy' });
    try {
      const ttl = Math.min(num(this.env.TURN_TTL_SECONDS, 3600), 86_400);
      const base = this.env.TURN_API_BASE || 'https://rtc.live.cloudflare.com';
      const res = await fetch(`${base}/v1/turn/keys/${encodeURIComponent(this.env.TURN_KEY_ID!)}/credentials/generate-ice-servers`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${this.env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ttl }),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return reply({ error: 'failed' }); // never forward the upstream body
      const servers = normalizeTurnResponse(await res.json());
      if (!servers) return reply({ error: 'failed' });
      reply({ iceServers: servers, ttl });
    } catch {
      reply({ error: 'failed' });
    }
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closed');
    } catch {
      /* already closed */
    }
    this.left(ws);
  }
  async webSocketError(ws: WebSocket): Promise<void> {
    this.left(ws);
  }
  private left(ws: WebSocket) {
    const role = this.att(ws).role;
    if (!role) return;
    const peer = this.peerOf(role);
    if (peer) this.send(peer, { t: 'peer', state: 'left' });
  }

  async alarm(): Promise<void> {
    await this.end(4001, 'expired');
  }

  private async end(code: number, reason: string): Promise<void> {
    for (const w of this.ctx.getWebSockets()) {
      try {
        w.close(code, reason);
      } catch {
        /* ignore */
      }
    }
    this.cache = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }
}

/* ------------------------------------------------------------------ rate and quota limiter */

type Kind = 'session' | 'turn';
type Verdict = { ok: true } | { ok: false; reason: 'rate' | 'daily'; retryAfter: number };

/**
 * One global instance. Keeps per-IP windows in memory (hashed IPs, never persisted) and a persisted per-day counter so
 * that a burst of traffic cannot exhaust the Workers Free quota or, for TURN, the free relay allowance.
 */
export class Limiter extends DurableObject<Env> {
  private windows = new Map<string, number[]>();
  private daily = new Map<Kind, { day: string; n: number }>();

  async check(kind: Kind, ip: string): Promise<Verdict> {
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const cfg =
      kind === 'session'
        ? { perIp: num(this.env.MAX_SESSIONS_PER_IP_PER_10MIN, 20), windowMs: 600_000, perDay: num(this.env.MAX_SESSIONS_PER_DAY, 3000) }
        : { perIp: num(this.env.MAX_TURN_PER_IP_PER_HOUR, 20), windowMs: 3_600_000, perDay: num(this.env.MAX_TURN_PER_DAY, 2000) };

    let d = this.daily.get(kind);
    if (!d) {
      d = (await this.ctx.storage.get<{ day: string; n: number }>(`d:${kind}`)) ?? { day, n: 0 };
      this.daily.set(kind, d);
    }
    if (d.day !== day) d = { day, n: 0 };
    if (d.n >= cfg.perDay) {
      const tomorrow = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate() + 1);
      return { ok: false, reason: 'daily', retryAfter: Math.max(60, Math.ceil((tomorrow - now) / 1000)) };
    }

    const key = `${kind}:${ip}`;
    const hits = (this.windows.get(key) ?? []).filter((t) => now - t < cfg.windowMs);
    if (hits.length >= cfg.perIp) return { ok: false, reason: 'rate', retryAfter: Math.max(1, Math.ceil((hits[0] + cfg.windowMs - now) / 1000)) };
    hits.push(now);
    this.windows.set(key, hits);
    if (this.windows.size > 5000) for (const [k, v] of this.windows) if (!v.some((t) => now - t < cfg.windowMs)) this.windows.delete(k);

    d.n++;
    this.daily.set(kind, d);
    await this.ctx.storage.put(`d:${kind}`, d);
    return { ok: true };
  }
}
