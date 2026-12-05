/**
 * The one QR code the sender shows. It is a normal link to this app so that both the in-app scanner and a phone's
 * built-in camera can use it:
 *
 *   https://<app>/FlashDrop/#/join/<sessionId>.<joinToken>.<fingerprint>
 *
 * - sessionId   256-bit id issued by the signaling Worker (unguessable)
 * - joinToken   128-bit single-use token; the first receiver to present it claims the session
 * - fingerprint SHA-256 DTLS certificate fingerprint of the sender (base64url). The receiver refuses any connection
 *               whose certificate differs, so even the signaling server cannot impersonate the sender.
 *
 * The link contains no file names, no file contents and no SDP.
 */

export const ID_RE = /^[A-Za-z0-9_-]{43}$/;
export const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;
export const FP_RE = /^[A-Za-z0-9_-]{43}$/;

export interface JoinInfo {
  id: string;
  token: string;
  fp: string;
}

export class LinkError extends Error {}

const HASH_RE = /^#\/join\/([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

export function appBaseUrl(): string {
  return `${location.origin}${import.meta.env.BASE_URL}`;
}

export function buildJoinLink(appBase: string, j: JoinInfo): string {
  if (!ID_RE.test(j.id) || !TOKEN_RE.test(j.token) || !FP_RE.test(j.fp)) throw new LinkError('Invalid session values.');
  return `${appBase}#/join/${j.id}.${j.token}.${j.fp}`;
}

/** Parse a "#/join/..." hash. Returns null when the hash is not a join link. */
export function parseJoinHash(hash: string): JoinInfo | null {
  const m = HASH_RE.exec(hash);
  return m ? { id: m[1], token: m[2], fp: m[3] } : null;
}

/** Validate untrusted text read from a QR code. Throws LinkError with a message that is safe to show. */
export function parseJoinLink(text: string, appBase: string = appBaseUrl()): JoinInfo {
  if (text.length > 400) throw new LinkError('That is not a FlashDrop QR code.');
  if (text.startsWith('FD1.')) throw new LinkError('That QR code is from an older version of FlashDrop. Ask the sender to refresh the page and create a new one.');
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    throw new LinkError('That is not a FlashDrop QR code.');
  }
  const base = new URL(appBase);
  if (u.origin !== base.origin || u.pathname !== base.pathname) throw new LinkError('That QR code belongs to a different app or website, not this FlashDrop.');
  const info = parseJoinHash(u.hash);
  if (!info) throw new LinkError('The QR code is damaged or incomplete. Scan it again.');
  return info;
}
