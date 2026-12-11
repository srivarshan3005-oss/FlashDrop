/**
 * Six-digit pairing codes: a short, human-typable alias for a multi-receiver lobby link.
 *
 * Security model (also see docs/PAIRING-CODES.md). Six digits are only 1,000,000 values, so a code is safe only because of
 * the limits enforced here, not because it is unguessable:
 *   - it lives at most CODE_TTL_MS (5 minutes) and works once;
 *   - at most MAX_ACTIVE_CODES exist at once, so one random guess succeeds with probability <= MAX_ACTIVE_CODES / 1,000,000;
 *   - each client (hashed IP) may make only MAX_FAILS_PER_IP wrong guesses per FAIL_WINDOW_MS, then is refused;
 *   - all clients together may make only MAX_FAILS_GLOBAL wrong guesses per FAIL_WINDOW_MS; beyond that every redeem is
 *     refused until the window clears (this can be abused to deny service, which is accepted: it fails closed);
 *   - redeeming a code only yields the lobby join details; the sender must still approve every device individually.
 * Unknown, expired and already-used codes are indistinguishable to the caller.
 * This module is plain TypeScript with no Cloudflare types so it can be tested with `node --test`.
 */

export const CODE_TTL_MS = 5 * 60 * 1000;
export const MAX_ACTIVE_CODES = 200;
export const FAIL_WINDOW_MS = 10 * 60 * 1000;
export const MAX_FAILS_PER_IP = 8;
export const MAX_FAILS_GLOBAL = 150;
export const CODE_RE = /^\d{6}$/;

export interface CodeEntry {
  code: string;
  lobbyId: string;
  joinToken: string;
  fp: string;
  direct: boolean;
  expiresAt: number;
}

export type CreateResult = { ok: true; code: string; expiresAt: number } | { ok: false; error: 'busy' };
export type RedeemResult =
  | { ok: true; lobbyId: string; joinToken: string; fp: string; direct: boolean }
  | { ok: false; error: 'not-found' }
  | { ok: false; error: 'rate-limited' | 'busy'; retryAfter: number };

/** Uniform random integer in [0, max) from a 32-bit source, without modulo bias. */
export function randomBelow(max: number, rand32: () => number): number {
  const limit = Math.floor(0x100000000 / max) * max;
  for (let i = 0; i < 1000; i++) {
    const v = rand32() >>> 0;
    if (v < limit) return v % max;
  }
  throw new Error('random source failed');
}

export const webRand32 = (): number => crypto.getRandomValues(new Uint32Array(1))[0];

/** Normalise what a person typed ("123 456", "123-456") to six digits, or null. */
export function normalizeCode(input: string): string | null {
  const s = input.replace(/[\s-]/g, '');
  return CODE_RE.test(s) ? s : null;
}

export class CodeBook {
  private codes = new Map<string, CodeEntry>();
  private byLobby = new Map<string, string>();
  private ipFails = new Map<string, number[]>();
  private globalFails: number[] = [];

  private rand32: () => number;
  constructor(rand32: () => number = webRand32) {
    this.rand32 = rand32;
  }

  /** For persistence by the Durable Object. */
  snapshot(): { codes: CodeEntry[]; globalFails: number[] } {
    // Per-client failure lists are deliberately NOT persisted: they are derived from IP addresses and stay in memory only.
    return { codes: [...this.codes.values()], globalFails: [...this.globalFails] };
  }
  restore(s: { codes?: CodeEntry[]; globalFails?: number[] } | undefined | null): void {
    this.codes.clear();
    this.byLobby.clear();
    for (const c of s?.codes ?? []) {
      if (typeof c?.code === 'string' && CODE_RE.test(c.code) && typeof c.lobbyId === 'string' && typeof c.expiresAt === 'number') {
        this.codes.set(c.code, c);
        this.byLobby.set(c.lobbyId, c.code);
      }
    }
    this.ipFails = new Map();
    this.globalFails = Array.isArray(s?.globalFails) ? s!.globalFails.filter((n) => typeof n === 'number') : [];
  }

  /** Drops expired codes and old failures. Called by every operation and by the Durable Object alarm. */
  sweep(now: number): void {
    this.purge(now);
  }

  private purge(now: number): void {
    for (const [code, e] of this.codes) {
      if (e.expiresAt <= now) {
        this.codes.delete(code);
        if (this.byLobby.get(e.lobbyId) === code) this.byLobby.delete(e.lobbyId);
      }
    }
    this.globalFails = this.globalFails.filter((t) => now - t < FAIL_WINDOW_MS);
    for (const [ip, v] of this.ipFails) {
      const kept = v.filter((t) => now - t < FAIL_WINDOW_MS);
      if (kept.length) this.ipFails.set(ip, kept);
      else this.ipFails.delete(ip);
    }
  }

  get activeCount(): number {
    return this.codes.size;
  }
  nextExpiry(): number | null {
    let m: number | null = null;
    for (const e of this.codes.values()) m = m === null ? e.expiresAt : Math.min(m, e.expiresAt);
    return m;
  }

  /** One active code per lobby: a new one replaces the old. `ttlMs` is capped at CODE_TTL_MS. */
  create(e: Omit<CodeEntry, 'code' | 'expiresAt'>, now: number, ttlMs: number = CODE_TTL_MS): CreateResult {
    this.purge(now);
    const old = this.byLobby.get(e.lobbyId);
    if (old) {
      this.codes.delete(old);
      this.byLobby.delete(e.lobbyId);
    }
    if (this.codes.size >= MAX_ACTIVE_CODES) return { ok: false, error: 'busy' };
    let code = '';
    for (let i = 0; i < 50; i++) {
      const c = String(randomBelow(1_000_000, this.rand32)).padStart(6, '0');
      if (!this.codes.has(c)) {
        code = c;
        break;
      }
    }
    if (!code) return { ok: false, error: 'busy' };
    const expiresAt = now + Math.max(1000, Math.min(ttlMs, CODE_TTL_MS));
    this.codes.set(code, { ...e, code, expiresAt });
    this.byLobby.set(e.lobbyId, code);
    return { ok: true, code, expiresAt };
  }

  /** Redeem once. Wrong guesses are counted per client and globally. */
  redeem(rawCode: string, ip: string, now: number): RedeemResult {
    this.purge(now);
    const mine = this.ipFails.get(ip) ?? [];
    if (mine.length >= MAX_FAILS_PER_IP) return { ok: false, error: 'rate-limited', retryAfter: Math.max(1, Math.ceil((mine[0] + FAIL_WINDOW_MS - now) / 1000)) };
    if (this.globalFails.length >= MAX_FAILS_GLOBAL) return { ok: false, error: 'busy', retryAfter: Math.max(1, Math.ceil((this.globalFails[0] + FAIL_WINDOW_MS - now) / 1000)) };
    const entry = CODE_RE.test(rawCode) ? this.codes.get(rawCode) : undefined;
    if (!entry) {
      mine.push(now);
      this.ipFails.set(ip, mine);
      this.globalFails.push(now);
      if (this.ipFails.size > 5000) this.ipFails.delete(this.ipFails.keys().next().value as string);
      return { ok: false, error: 'not-found' };
    }
    this.codes.delete(entry.code);
    if (this.byLobby.get(entry.lobbyId) === entry.code) this.byLobby.delete(entry.lobbyId);
    return { ok: true, lobbyId: entry.lobbyId, joinToken: entry.joinToken, fp: entry.fp, direct: entry.direct };
  }
}
