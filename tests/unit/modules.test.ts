import { describe, expect, it } from 'vitest';
import { parseMsg, ProtocolError } from '../../src/core/protocol';
import { historyToCsv, historyToJson } from '../../src/core/exportData';
import { hashBlob, sameHash } from '../../src/core/hashfile';
import { mergeSelection, pastedName } from '../../src/core/selection';
import { DEFAULT_PREFS, normalizePrefs } from '../../src/core/prefs';
import { buildJoinLink, buildLobbyLink, LinkError, parseJoinHash, parseLobbyHash, parseScan } from '../../src/core/signal-link';
import { CodeError, decodeCode, encodeCode, stripRelayCandidates } from '../../src/core/local';
import { analyzeStats } from '../../src/core/diagnostics';
import type { HistoryEntry } from '../../src/core/store';
import { makeFile } from './helpers';

const APP = 'https://example.test/FlashDrop/';
const id = 'A'.repeat(43), tok = 'B'.repeat(22), fp = 'C'.repeat(43);

describe('protocol: ping, pong and text', () => {
  it('parses valid control messages and strips control characters from text', () => {
    expect(parseMsg('{"t":"ping","n":1,"ts":12.5}')).toEqual({ t: 'ping', n: 1, ts: 12.5 });
    expect(parseMsg('{"t":"pong","n":2,"ts":1}').t).toBe('pong');
    const m = parseMsg(JSON.stringify({ t: 'text', id: 'x', text: 'hi\u0007\u202e there\nline' }));
    expect(m).toEqual({ t: 'text', id: 'x', text: 'hi there\nline' });
  });
  it('rejects malformed or oversized ones', () => {
    for (const raw of ['{"t":"ping","n":-1,"ts":1}', '{"t":"ping","n":1}', '{"t":"text","id":"x","text":5}', JSON.stringify({ t: 'text', id: 'x', text: 'a'.repeat(20_001) })]) expect(() => parseMsg(raw)).toThrow(ProtocolError);
  });
});

describe('links: Global Direct flag and lobby', () => {
  it('round-trips the direct flag and keeps old links valid', () => {
    expect(buildJoinLink(APP, { id, token: tok, fp })).toBe(`${APP}#/join/${id}.${tok}.${fp}`);
    const l = buildJoinLink(APP, { id, token: tok, fp, direct: true });
    expect(l.endsWith('.d')).toBe(true);
    expect(parseJoinHash(new URL(l).hash)).toEqual({ id, token: tok, fp, direct: true });
    expect(parseJoinHash(`#/join/${id}.${tok}.${fp}`)).toEqual({ id, token: tok, fp });
    expect(parseJoinHash(`#/join/${id}.${tok}.${fp}.x`)).toBeNull();
  });
  it('lobby links are distinct from join links and parseScan tells them apart', () => {
    const l = buildLobbyLink(APP, { id, token: tok, fp, direct: true });
    expect(parseLobbyHash(new URL(l).hash)?.direct).toBe(true);
    expect(parseJoinHash(new URL(l).hash)).toBeNull();
    expect(parseScan(l, APP).kind).toBe('lobby');
    expect(parseScan(buildJoinLink(APP, { id, token: tok, fp }), APP).kind).toBe('join');
    expect(() => parseScan('https://evil.test/FlashDrop/#/lobby/x', APP)).toThrow(LinkError);
    expect(() => parseScan('not a url', APP)).toThrow(LinkError);
  });
});

describe('local codes', () => {
  const sdp = 'v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\na=fingerprint:sha-256 AA:BB\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=candidate:1 1 udp 2113937151 abc.local 5000 typ host\r\na=candidate:2 1 udp 41885439 203.0.113.1 3478 typ relay raddr 0.0.0.0 rport 0\r\n';
  it('round-trips and removes relay candidates from what it reads', async () => {
    const code = await encodeCode('offer', sdp);
    expect(code.startsWith('FDL1.')).toBe(true);
    const back = await decodeCode(code, 'offer');
    expect(back).toContain('typ host');
    expect(back).not.toContain('typ relay');
    expect(stripRelayCandidates(sdp)).not.toContain('relay');
  });
  it('refuses the wrong kind, garbage, tampering and other content', async () => {
    const code = await encodeCode('offer', sdp);
    await expect(decodeCode(code, 'answer')).rejects.toBeInstanceOf(CodeError);
    await expect(decodeCode('hello', 'offer')).rejects.toBeInstanceOf(CodeError);
    await expect(decodeCode(code.slice(0, -6) + 'AAAAAA', 'offer')).rejects.toBeInstanceOf(CodeError);
    await expect(decodeCode('FDL1.' + 'A'.repeat(20000), 'offer')).rejects.toBeInstanceOf(CodeError);
    const noFp = await encodeCode('offer', 'v=0\r\nm=application 9 UDP/DTLS/SCTP x\r\n');
    await expect(decodeCode(noFp, 'offer')).rejects.toBeInstanceOf(CodeError);
  });
  it('tolerates whitespace from copy and paste', async () => {
    const code = await encodeCode('answer', sdp);
    expect(await decodeCode(`  ${code.slice(0, 20)}\n${code.slice(20)}  `, 'answer')).toContain('typ host');
  });
});

describe('history export', () => {
  const e: HistoryEntry = { id: '1', at: Date.UTC(2026, 11, 6), direction: 'sent', status: 'completed', peer: '=HYPERLINK("x")', files: [{ name: 'a,b.txt', size: 3 }], total: 3, durationMs: 1000, avgRate: 3 };
  it('CSV escapes cells and neutralises spreadsheet formulas', () => {
    const csv = historyToCsv([e]);
    expect(csv.split('\r\n')[0]).toContain('avg_bytes_per_sec');
    expect(csv).toContain("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csv).toContain('2026-12-06T00:00:00.000Z');
  });
  it('JSON carries entries and a note, and no file contents', () => {
    const j = JSON.parse(historyToJson([e]));
    expect(j.entries[0].total).toBe(3);
    expect(j.app).toBe('FlashDrop');
  });
});

describe('hash verifier', () => {
  it('hashes in slices and compares tolerant of formatting', async () => {
    const f = makeFile('a.txt', new TextEncoder().encode('abc'));
    const h = await hashBlob(f);
    expect(h).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    expect(sameHash(h, ` ${h.toUpperCase()} `)).toBe(true);
    expect(sameHash(h, h.slice(0, 63) + '0')).toBe(false);
    expect(sameHash(h, 'abc')).toBe(false);
  });
  it('can be cancelled', async () => {
    await expect(hashBlob(makeFile('b', new Uint8Array(10)), undefined, { aborted: true })).rejects.toThrow('cancelled');
  });
});

describe('selection and prefs', () => {
  it('drops duplicates by path, size and modified time', () => {
    const a = { file: makeFile('a.txt', new Uint8Array(3)), path: ['a.txt'] };
    const dup = { file: a.file, path: ['a.txt'] };
    const other = { file: makeFile('a.txt', new Uint8Array(4)), path: ['a.txt'] };
    const r = mergeSelection([a], [dup, other, other]);
    expect(r.skipped).toBe(2);
    expect(r.merged).toHaveLength(2);
  });
  it('names pasted images safely', () => {
    expect(pastedName('image/png', 'image.png', new Date(2026, 0, 2, 3, 4, 5))).toBe('pasted-20260102-030405.png');
    expect(pastedName('image/jpeg', '', new Date(2026, 0, 2, 3, 4, 5))).toMatch(/\.jpg$/);
    expect(pastedName('text/plain', 'notes.txt')).toBe('notes.txt');
  });
  it('normalises stored preferences', () => {
    expect(normalizePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(normalizePrefs({ mode: 'bogus' as never, rateLimitMBps: -5, multi: 'x' as never }).mode).toBe('online');
    expect(normalizePrefs({ rateLimitMBps: 5e9 }).rateLimitMBps).toBe(100000);
    expect(normalizePrefs({ mode: 'global', multi: true }).multi).toBe(true);
  });
});
void analyzeStats;
