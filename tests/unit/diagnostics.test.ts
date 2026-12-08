import { describe, expect, it } from 'vitest';
import { analyzeStats, readiness } from '../../src/core/diagnostics';

const mk = (local: string, remote: string, extra: Record<string, unknown> = {}) => {
  const m = new Map<string, Record<string, unknown>>();
  m.set('T', { id: 'T', type: 'transport', selectedCandidatePairId: 'P' });
  m.set('P', { id: 'P', type: 'candidate-pair', localCandidateId: 'L', remoteCandidateId: 'R', currentRoundTripTime: 0.0421, bytesSent: 10, bytesReceived: 20, ...extra });
  m.set('L', { id: 'L', type: 'local-candidate', candidateType: local, protocol: 'udp', address: '203.0.113.9', port: 5555 });
  m.set('R', { id: 'R', type: 'remote-candidate', candidateType: remote, address: '198.51.100.2' });
  m.set('L2', { id: 'L2', type: 'local-candidate', candidateType: 'host' });
  return m;
};

describe('analyzeStats', () => {
  it('reports a direct path for host/srflx/prflx pairs', () => {
    for (const [l, r] of [['host', 'host'], ['srflx', 'srflx'], ['srflx', 'prflx']]) expect(analyzeStats(mk(l, r)).path).toBe('direct');
  });
  it('reports a relay path if either side is relay', () => {
    expect(analyzeStats(mk('relay', 'srflx')).path).toBe('relay');
    expect(analyzeStats(mk('host', 'relay')).path).toBe('relay');
  });
  it('is unknown without a selected pair or with unknown types', () => {
    expect(analyzeStats(new Map()).path).toBe('unknown');
    expect(analyzeStats(mk('weird', 'host')).path).toBe('unknown');
  });
  it('exposes RTT, protocol, counters and candidate counts but never addresses or ports', () => {
    const r = analyzeStats(mk('srflx', 'srflx'));
    expect(r.rttMs).toBe(42);
    expect(r.protocol).toBe('udp');
    expect(r.bytesSent).toBe(10);
    expect(r.gathered.host).toBe(1);
    const text = JSON.stringify(r);
    expect(text).not.toMatch(/203\.0\.113|198\.51\.100|5555/);
  });
  it('falls back to the nominated succeeded pair when the transport has no selected pair', () => {
    const m = new Map<string, Record<string, unknown>>();
    m.set('P', { id: 'P', type: 'candidate-pair', nominated: true, state: 'succeeded', localCandidateId: 'L', remoteCandidateId: 'R' });
    m.set('L', { id: 'L', type: 'local-candidate', candidateType: 'host' });
    m.set('R', { id: 'R', type: 'remote-candidate', candidateType: 'host' });
    expect(analyzeStats(m).path).toBe('direct');
  });
});

describe('readiness', () => {
  it('classifies what was gathered without promising anything', () => {
    const z = { host: 0, srflx: 0, prflx: 0, relay: 0, unknown: 0 };
    expect(readiness({ ...z, host: 1, srflx: 1 }).level).toBe('good');
    expect(readiness({ ...z, host: 2 }).level).toBe('limited');
    expect(readiness(z).level).toBe('poor');
    expect(readiness({ ...z, host: 1, srflx: 1 }).text).toMatch(/plausible/);
  });
});
