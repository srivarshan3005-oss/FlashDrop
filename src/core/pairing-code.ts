/**
 * Six-digit pairing codes (client side). A code is a short, typed alias for a multi-receiver lobby link; the Worker
 * holds it for five minutes, lets it be used once, and rate-limits wrong guesses. The sender still approves every
 * device. See docs/PAIRING-CODES.md for the security model, including the trade-off against the QR code.
 */
import { sha256 } from '@noble/hashes/sha2.js';

export const CODE_RE = /^\d{6}$/;

/** What a person typed ("123 456", "123-456") as six digits, or null. */
export function normalizeCode(input: string): string | null {
  const s = input.replace(/[\s-]/g, '');
  return CODE_RE.test(s) ? s : null;
}

/** "123456" -> "123 456" for reading aloud. */
export function formatCode(code: string): string {
  return CODE_RE.test(code) ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/**
 * A short check value for the join details a six-digit code leads to, e.g. "3F9A-0C21-7B44-D0E5". It covers BOTH the lobby
 * id and the device key (DTLS fingerprint). The sender shows the value for what it really created; the receiver shows the
 * value for what the connection service handed it. If a service redirected the receiver to another lobby or substituted
 * a key, the two values differ, so people can compare them aloud.
 *
 * What this is and is not: it is a HUMAN comparison, nothing is blocked automatically, and it only helps if people
 * actually compare. 64 bits means an attacker would need about 2^64 attempts to forge a matching key, which is out of
 * reach inside the five-minute life of a code; the earlier 32-bit form was not (about 2^32 key variants can be hashed in
 * seconds on a GPU). It does not replace the QR code, whose link carries the key without the service choosing it.
 */
export function keyCheck(lobbyId: string, fp: string): string {
  const h = sha256.create().update(new TextEncoder().encode(`flashdrop-key-check-v2:${lobbyId}:${fp}`)).digest();
  const hex = Array.from(h.subarray(0, 8), (b: number) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}-${hex.slice(12)}`;
}
