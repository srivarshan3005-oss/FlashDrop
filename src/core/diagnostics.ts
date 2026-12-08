/**
 * Connection diagnostics derived from RTCPeerConnection.getStats(). Deliberately limited to values that are safe to
 * show: candidate TYPES, protocol, round-trip time and byte counters. IP addresses and ports are never read.
 */

export type CandidateType = 'host' | 'srflx' | 'prflx' | 'relay' | 'unknown';
export type PathKind = 'direct' | 'relay' | 'unknown';

export interface PathReport {
  path: PathKind;
  localType: CandidateType;
  remoteType: CandidateType;
  protocol: 'udp' | 'tcp' | 'unknown';
  rttMs: number | null;
  bytesSent: number;
  bytesReceived: number;
  /** how many local candidates of each type were gathered */
  gathered: Record<CandidateType, number>;
}

type Stat = Record<string, unknown>;
const asType = (x: unknown): CandidateType => (x === 'host' || x === 'srflx' || x === 'prflx' || x === 'relay' ? x : 'unknown');

export function analyzeStats(stats: Map<string, Stat> | { forEach(cb: (v: Stat) => void): void }): PathReport {
  const byId = new Map<string, Stat>();
  stats.forEach((r) => byId.set(String(r.id), r));
  let pair: Stat | undefined;
  byId.forEach((r) => {
    if (r.type === 'transport' && typeof r.selectedCandidatePairId === 'string') pair = byId.get(r.selectedCandidatePairId);
  });
  if (!pair) byId.forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair = r; });
  const gathered: Record<CandidateType, number> = { host: 0, srflx: 0, prflx: 0, relay: 0, unknown: 0 };
  byId.forEach((r) => { if (r.type === 'local-candidate') gathered[asType(r.candidateType)]++; });
  const empty: PathReport = { path: 'unknown', localType: 'unknown', remoteType: 'unknown', protocol: 'unknown', rttMs: null, bytesSent: 0, bytesReceived: 0, gathered };
  if (!pair) return empty;
  const l = byId.get(String(pair.localCandidateId));
  const rm = byId.get(String(pair.remoteCandidateId));
  const localType = asType(l?.candidateType);
  const remoteType = asType(rm?.candidateType);
  const path: PathKind = localType === 'relay' || remoteType === 'relay' ? 'relay' : localType !== 'unknown' && remoteType !== 'unknown' ? 'direct' : 'unknown';
  const proto = String(l?.protocol ?? '').toLowerCase();
  const rtt = typeof pair.currentRoundTripTime === 'number' ? Math.round(pair.currentRoundTripTime * 1000) : null;
  return {
    path, localType, remoteType, protocol: proto === 'udp' || proto === 'tcp' ? proto : 'unknown', rttMs: rtt,
    bytesSent: typeof pair.bytesSent === 'number' ? pair.bytesSent : 0, bytesReceived: typeof pair.bytesReceived === 'number' ? pair.bytesReceived : 0, gathered,
  };
}

/** Plain-language reading of what was gathered, used by the Network Readiness Check. Heuristic, never a guarantee. */
export function readiness(g: Record<CandidateType, number>): { level: 'good' | 'limited' | 'poor'; text: string } {
  if (g.srflx > 0 && g.host > 0) return { level: 'good', text: 'This network revealed a public address, so a direct connection to a device on another network is plausible. It still depends on the other device’s network (strict NAT or firewalls can block it).' };
  if (g.host > 0 && g.srflx === 0) return { level: 'limited', text: 'Only local addresses were found. Devices on this same network can connect, but a connection to another network is unlikely: STUN may be blocked or turned off.' };
  return { level: 'poor', text: 'No usable network addresses were found. Check that WebRTC is allowed in this browser and that you are online.' };
}
