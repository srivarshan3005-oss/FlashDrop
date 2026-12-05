/**
 * Build-time configuration. The signaling URL is public (it ships in the bundle), so it must never contain secrets.
 * TURN credentials are never configured here: they are issued per session by the signaling Worker.
 */

export interface SignalingConfig {
  /** http(s) base URL, no trailing slash */
  httpBase: string;
  /** ws(s) base URL, no trailing slash */
  wsBase: string;
}

/** Validate a signaling URL. Production requires https; plain http is accepted only for localhost testing. */
export function parseSignalingUrl(raw: string | undefined): SignalingConfig | null {
  if (!raw) return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1' || u.hostname === '[::1]';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
  if (u.username || u.password || u.search || u.hash) return null;
  const httpBase = `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, '')}`;
  return { httpBase, wsBase: httpBase.replace(/^http/, 'ws') };
}

export const signalingConfig: SignalingConfig | null = parseSignalingUrl(import.meta.env.VITE_SIGNALING_URL as string | undefined);
