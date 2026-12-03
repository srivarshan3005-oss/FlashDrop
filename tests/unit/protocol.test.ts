import { describe, expect, it } from 'vitest';
import { parseMsg, ProtocolError } from '../../src/core/protocol';

const H = 'a'.repeat(64);
const offer = (o: Record<string, unknown> = {}) =>
  JSON.stringify({ t: 'offer', id: 'x', chunk: 65536, total: 30, files: [{ id: 0, name: 'a.txt', size: 10, type: 'text/plain' }, { id: 1, name: 'b', path: ['d', 'b'], size: 20, type: '' }], ...o });

describe('parseMsg', () => {
  it('accepts a valid offer and sanitises paths', () => {
    const m = parseMsg(offer());
    expect(m.t === 'offer' && m.files[1].path).toEqual(['d', 'b']);
  });
  it('sanitises hostile names inside an offer', () => {
    const m = parseMsg(offer({ total: 5, files: [{ id: 0, name: '../../evil.exe', size: 5, type: '' }] }));
    expect(m.t === 'offer' && m.files[0].path).toEqual(['evil.exe']);
  });
  it('rejects a total that does not equal the sum of files', () => expect(() => parseMsg(offer({ total: 31 }))).toThrow(ProtocolError));
  it('rejects out-of-range chunk sizes', () => {
    expect(() => parseMsg(offer({ chunk: 10 }))).toThrow(ProtocolError);
    expect(() => parseMsg(offer({ chunk: 99_999_999 }))).toThrow(ProtocolError);
  });
  it('rejects negative, fractional or huge sizes', () => {
    expect(() => parseMsg(offer({ total: -1, files: [{ id: 0, name: 'a', size: -1, type: '' }] }))).toThrow();
    expect(() => parseMsg(offer({ total: 1.5, files: [{ id: 0, name: 'a', size: 1.5, type: '' }] }))).toThrow();
    expect(() => parseMsg(offer({ total: 2 ** 60, files: [{ id: 0, name: 'a', size: 2 ** 60, type: '' }] }))).toThrow();
  });
  it('rejects non-sequential file ids and empty file lists', () => {
    expect(() => parseMsg(offer({ files: [{ id: 5, name: 'a', size: 30, type: '' }] }))).toThrow();
    expect(() => parseMsg(offer({ files: [], total: 0 }))).toThrow();
  });
  it('enforces a receiver size limit', () => expect(() => parseMsg(offer(), { maxTotal: 10 })).toThrow(/size limit/));
  it('rejects malformed JSON and unknown types', () => {
    expect(() => parseMsg('{')).toThrow(ProtocolError);
    expect(() => parseMsg('null')).toThrow(ProtocolError);
    expect(() => parseMsg('{"t":"rm -rf"}')).toThrow(ProtocolError);
  });
  it('validates file-end hashes', () => {
    expect(parseMsg(JSON.stringify({ t: 'file-end', id: 0, sha256: H })).t).toBe('file-end');
    expect(() => parseMsg(JSON.stringify({ t: 'file-end', id: 0, sha256: 'zz' }))).toThrow();
  });
  it('rejects oversized control messages', () => expect(() => parseMsg('x'.repeat(600_000))).toThrow(/too large/));
});
