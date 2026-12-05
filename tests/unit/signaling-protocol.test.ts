import { describe, expect, it } from 'vitest';
import { cleanText, fromB64Url, normalizeTurnResponse, parseClientFrame, toB64Url, validateCandidate } from '../../src/shared/signaling-protocol';

const cand = (candidate: string) => validateCandidate({ candidate, sdpMid: '0', sdpMLineIndex: 0 });

describe('ICE candidate validation accepts every real-world candidate shape', () => {
  const real = [
    ['Chrome host (with network-id/network-cost)', 'candidate:2680710820 1 udp 2113937151 192.168.1.20 53007 typ host generation 0 ufrag rA9V network-id 1 network-cost 10'],
    ['Chrome srflx', 'candidate:842163049 1 udp 1677729535 203.0.113.9 54321 typ srflx raddr 192.168.1.20 rport 54321 generation 0 ufrag rA9V network-id 1 network-cost 10'],
    ['Chrome mDNS host', 'candidate:3322458461 1 udp 2113937151 b7a4e1c2-9f10-4d3e-8c11-0a7f2d6e5c31.local 61554 typ host generation 0 ufrag Qx1z network-cost 999'],
    ['IPv6 host', 'candidate:1234567 1 udp 2113939711 2401:4900:1c2a:5d00:1c2b:3d4e:5f60:7182 49152 typ host generation 0 ufrag abcd network-id 2 network-cost 10'],
    ['IPv6 link-local with zone', 'candidate:1 1 udp 2113939711 fe80::1%eth0 49152 typ host'],
    ['TCP active', 'candidate:4200000001 1 tcp 1518214911 192.168.1.20 9 typ host tcptype active generation 0 ufrag rA9V network-id 1 network-cost 10'],
    ['TURN relay', 'candidate:2999745851 1 udp 41885439 198.51.100.7 62100 typ relay raddr 203.0.113.9 rport 54321 generation 0 ufrag rA9V network-id 1 network-cost 10'],
    ['Firefox host', 'candidate:0 1 UDP 2122252543 192.168.1.20 52000 typ host'],
    ['Firefox srflx', 'candidate:1 1 UDP 1686052863 203.0.113.9 52000 typ srflx raddr 192.168.1.20 rport 52000'],
  ] as const;
  for (const [name, c] of real) it(name, () => expect(cand(c).ok).toBe(true));

  it('rejects injection and malformed values', () => {
    for (const bad of [
      'candidate:1 1 udp 1 1.2.3.4 5 typ host\r\na=evil',
      'candidate:1 1 udp 1 1.2.3.4 5 typ host generation 0 ufrag x\nm=audio',
      'candidate:1 1 sctp 1 1.2.3.4 5 typ host',
      'candidate:1 1 udp 1 1.2.3.4 99999999 typ host',
      'candidate:1 1 udp 1 1.2.3.4 5 typ evil',
      'a=candidate:1 1 udp 1 1.2.3.4 5 typ host',
      '',
      'x'.repeat(500),
    ]) expect(cand(bad).ok, bad.slice(0, 40)).toBe(false);
  });
  it('accepts null as end-of-candidates and rejects bad ids', () => {
    expect(validateCandidate(null)).toEqual({ ok: true, value: null });
    expect(validateCandidate({ candidate: 'candidate:1 1 udp 1 1.2.3.4 5 typ host', sdpMid: '0', sdpMLineIndex: 99 }).ok).toBe(false);
  });
});

describe('frame parsing', () => {
  const ok = (o: unknown) => parseClientFrame(JSON.stringify(o));
  it('drops unknown fields and cleans text', () => {
    const r = ok({ t: 'manifest', name: 'A\u0000\nB', count: 1, total: 1, files: [{ p: 'x\u202e.txt', s: 1, y: 't', extra: 1 }], injected: true });
    expect(r.ok && r.value).toEqual({ t: 'manifest', name: 'AB', count: 1, total: 1, files: [{ p: 'x.txt', s: 1, y: 't' }] });
  });
  it('rejects oversized, binary, non-object and unknown frames', () => {
    expect(parseClientFrame('x'.repeat(70_000)).ok).toBe(false);
    expect(parseClientFrame(new ArrayBuffer(3) as unknown as string).ok).toBe(false);
    expect(parseClientFrame('[]').ok).toBe(false);
    expect(ok({ t: 'nope' }).ok).toBe(false);
    expect(ok({ t: 'offer', sdp: 'v=0\r\nm=video 9 RTP/AVP 0\r\n' }).ok).toBe(false);
    expect(ok({ t: 'auth', role: 'admin', token: 'a'.repeat(22) }).ok).toBe(false);
    expect(ok({ t: 'auth', role: 'sender', token: 'short' }).ok).toBe(false);
  });
  it('rejects inconsistent manifests', () => {
    expect(ok({ t: 'manifest', name: 'n', count: 1, total: 1, files: [] }).ok).toBe(false);
    expect(ok({ t: 'manifest', name: 'n', count: 1, total: 1, files: [{ p: 'a', s: 1, y: '' }, { p: 'b', s: 1, y: '' }] }).ok).toBe(false);
  });
});

describe('encoding and TURN response filtering', () => {
  it('base64url round-trips', () => {
    const b = crypto.getRandomValues(new Uint8Array(32));
    expect(Array.from(fromB64Url(toB64Url(b))!)).toEqual(Array.from(b));
    expect(fromB64Url('not base64!')).toBeNull();
  });
  it('cleanText strips control and bidi override characters', () => {
    expect(cleanText('a\u0000b\u202ec\n', 10)).toBe('abc');
  });
  it('normalises both Cloudflare response shapes, removes port 53 and unsafe schemes', () => {
    const arr = normalizeTurnResponse({ iceServers: [{ urls: ['stun:s.example:3478', 'stun:s.example:53'] }, { urls: ['turn:t.example:3478?transport=udp', 'turn:t.example:53?transport=udp', 'turns:t.example:443?transport=tcp', 'file:///etc/passwd'], username: 'u', credential: 'c' }] });
    expect(arr!.flatMap((s) => s.urls)).toEqual(['stun:s.example:3478', 'turn:t.example:3478?transport=udp', 'turns:t.example:443?transport=tcp']);
    const single = normalizeTurnResponse({ iceServers: { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' } });
    expect(single![0].username).toBe('u');
    expect(normalizeTurnResponse({ iceServers: [{ urls: ['stun:s.example:3478'] }] })).toBeNull(); // no TURN credentials at all
    expect(normalizeTurnResponse('nope')).toBeNull();
  });
});
