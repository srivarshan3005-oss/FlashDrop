import { describe, expect, it } from 'vitest';
import { parseSignalingUrl } from '../../src/core/config';
import { buildJoinLink, LinkError, parseJoinHash, parseJoinLink } from '../../src/core/signal-link';
import { fingerprintToB64, matchesPin, pinFromSdp, sdpFingerprints } from '../../src/core/rtc';
import { buildManifest, toReceiverManifest } from '../../src/core/pairing';

const APP = 'https://user.github.io/FlashDrop/';
const ID = 'A'.repeat(43), TOK = 'B'.repeat(22), FP = 'C'.repeat(43);
const link = `${APP}#/join/${ID}.${TOK}.${FP}`;

describe('QR join link', () => {
  it('round-trips and contains no file names or SDP', () => {
    expect(buildJoinLink(APP, { id: ID, token: TOK, fp: FP })).toBe(link);
    expect(parseJoinLink(link, APP)).toEqual({ id: ID, token: TOK, fp: FP });
    expect(link.length).toBeLessThan(200); // small enough for a low-density, easily scanned QR code
  });
  it('rejects everything that is not exactly this app’s link', () => {
    const bad: [string, RegExp][] = [
      ['hello', /not a FlashDrop QR code/],
      ['FD1.abcdef', /older version/],
      [`https://evil.example/FlashDrop/#/join/${ID}.${TOK}.${FP}`, /different app or website/],
      [`https://user.github.io/Other/#/join/${ID}.${TOK}.${FP}`, /different app or website/],
      [`http://user.github.io/FlashDrop/#/join/${ID}.${TOK}.${FP}`, /different app or website/],
      [`${APP}#/join/${ID}.${TOK}`, /damaged or incomplete/],
      [`${APP}#/join/${ID}.${TOK}.${FP}extra`, /damaged or incomplete/],
      [`${APP}#/join/${ID.slice(1)}.${TOK}.${FP}`, /damaged or incomplete/],
      [`${APP}#/join/${ID}.${TOK}.${'+'.repeat(43)}`, /damaged or incomplete/],
      [`${APP}#/send`, /damaged or incomplete/],
      ['x'.repeat(500), /not a FlashDrop QR code/],
    ];
    for (const [text, msg] of bad) expect(() => parseJoinLink(text, APP), text.slice(0, 50)).toThrowError(msg);
    expect(() => parseJoinLink('nope', APP)).toThrow(LinkError);
  });
  it('parseJoinHash only accepts the exact shape', () => {
    expect(parseJoinHash(`#/join/${ID}.${TOK}.${FP}`)).toEqual({ id: ID, token: TOK, fp: FP });
    expect(parseJoinHash('#/join/x')).toBeNull();
    expect(parseJoinHash('#/receive')).toBeNull();
  });
  it('buildJoinLink refuses malformed values', () => {
    expect(() => buildJoinLink(APP, { id: 'x', token: TOK, fp: FP })).toThrow(LinkError);
  });
});

describe('signaling URL configuration', () => {
  it('accepts https and localhost http, normalises, derives wss', () => {
    expect(parseSignalingUrl('https://fd.example.workers.dev/')).toEqual({ httpBase: 'https://fd.example.workers.dev', wsBase: 'wss://fd.example.workers.dev' });
    expect(parseSignalingUrl('http://127.0.0.1:8787')).toEqual({ httpBase: 'http://127.0.0.1:8787', wsBase: 'ws://127.0.0.1:8787' });
    expect(parseSignalingUrl('http://localhost:8787')?.wsBase).toBe('ws://localhost:8787');
  });
  it('rejects missing, insecure, credentialed or decorated URLs', () => {
    for (const bad of [undefined, '', 'not a url', 'http://fd.example.workers.dev', 'ftp://x.example', 'https://user:pw@fd.example', 'https://fd.example?x=1', 'https://fd.example#h', 'javascript:alert(1)']) {
      expect(parseSignalingUrl(bad as string | undefined), String(bad)).toBeNull();
    }
  });
});

const HEX = Array.from({ length: 32 }, (_, i) => ((i * 13 + 5) & 255).toString(16).padStart(2, '0').toUpperCase()).join(':');
const sdp = (...fps: string[]) => `v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n${fps.map((f) => `a=fingerprint:${f}\r\n`).join('')}`;

describe('DTLS fingerprint pinning', () => {
  it('derives a 43-character pin and matches only the same certificate', () => {
    const s = sdp(`sha-256 ${HEX}`);
    const pin = pinFromSdp(s);
    expect(pin).toHaveLength(43);
    expect(pin).toBe(fingerprintToB64(HEX));
    expect(matchesPin(s, pin)).toBe(true);
    expect(matchesPin(sdp(`sha-256 ${HEX.replace('05', '06')}`), pin)).toBe(false);
  });
  it('is case-insensitive about the SDP text', () => {
    expect(sdpFingerprints(sdp(`SHA-256 ${HEX.toLowerCase()}`))).toEqual([{ alg: 'sha-256', hex: HEX }]);
  });
  it('rejects offers with no fingerprint, a weaker algorithm, or an extra unpinned fingerprint', () => {
    const pin = fingerprintToB64(HEX);
    expect(matchesPin(sdp(), pin)).toBe(false);
    expect(matchesPin(sdp(`sha-1 ${HEX.split(':').slice(0, 20).join(':')}`), pin)).toBe(false);
    expect(matchesPin(sdp(`sha-256 ${HEX}`, `sha-256 ${HEX.replace('05', '06')}`), pin)).toBe(false);
    expect(() => pinFromSdp(sdp())).toThrow();
  });
});

describe('manifest', () => {
  const file = (n: string, size: number) => ({ path: n.split('/'), size, type: 'text/plain' });
  it('carries count, total and a bounded list; receiver sanitises names', () => {
    const m = buildManifest('Laptop', [file('a.txt', 3), file('d/b.txt', 4)]);
    expect(m).toMatchObject({ count: 2, total: 7, name: 'Laptop' });
    const rm = toReceiverManifest({ ...m, files: [{ p: '../../evil.txt', s: 3, y: '' }, { p: 'd/b.txt', s: 4, y: '' }] })!;
    expect(rm.files[0].path.join('/')).not.toContain('..');
  });
  it('limits very large selections to 200 listed files and a bounded frame size', () => {
    const many = Array.from({ length: 5000 }, (_, i) => file(`folder/${'x'.repeat(100)}${i}.txt`, 10));
    const m = buildManifest('L', many);
    expect(m.count).toBe(5000);
    expect(m.total).toBe(50_000);
    expect(m.files.length).toBeLessThanOrEqual(200);
    expect(JSON.stringify(m).length).toBeLessThan(40_000);
    expect(toReceiverManifest(m)!.truncated).toBe(true);
  });
  it('rejects a manifest whose listed sizes do not add up', () => {
    const m = buildManifest('L', [file('a', 3), file('b', 4)]);
    expect(toReceiverManifest({ ...m, total: 99 })).toBeNull();
  });
});
