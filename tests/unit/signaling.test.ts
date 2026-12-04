import { describe, expect, it } from 'vitest';
import { CODE_PREFIX, CODE_TTL_MS, decodeSignal, encodeSignal, fingerprints, slimSdp, verificationCode } from '../../src/core/signaling';

const sdp = (fp: string) =>
  ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', `a=fingerprint:sha-256 ${fp}`, 'a=extmap:1 urn:ietf:params:rtp-hdrext:foo', 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0', 'a=candidate:1 1 udp 2113937151 192.168.1.5 50000 typ host', ''].join('\r\n');
const FP_A = 'AA:BB:CC:DD';
const FP_B = '11:22:33:44';

describe('signaling codes', () => {
  it('round-trips an offer', async () => {
    const code = await encodeSignal({ k: 'offer', sdp: sdp(FP_A), c: 1000, n: 'Laptop' });
    expect(code.startsWith(CODE_PREFIX)).toBe(true);
    const p = await decodeSignal(code, 'offer', 1000);
    expect(p.n).toBe('Laptop');
    expect(p.sdp).toContain('m=application');
    expect(fingerprints(p.sdp)).toEqual([FP_A]);
  });
  it('drops SDP lines FlashDrop does not need', () => expect(slimSdp(sdp(FP_A))).not.toContain('extmap'));
  it('tolerates whitespace/newlines added by chat apps', async () => {
    const code = await encodeSignal({ k: 'offer', sdp: sdp(FP_A), c: 5, n: 'x' });
    const wrapped = code.replace(/(.{40})/g, '$1\n  ');
    expect((await decodeSignal(wrapped, 'offer', 5)).k).toBe('offer');
  });
  it('rejects expired codes', async () => {
    const code = await encodeSignal({ k: 'offer', sdp: sdp(FP_A), c: 0, n: 'x' });
    await expect(decodeSignal(code, 'offer', CODE_TTL_MS + 1)).rejects.toThrow(/expired/);
  });
  it('rejects codes dated far in the future', async () => {
    const code = await encodeSignal({ k: 'offer', sdp: sdp(FP_A), c: 10 * 60_000, n: 'x' });
    await expect(decodeSignal(code, 'offer', 0)).rejects.toThrow(/future/);
  });
  it('rejects the wrong kind with a helpful message', async () => {
    const code = await encodeSignal({ k: 'answer', sdp: sdp(FP_A), c: 1, n: 'x' });
    await expect(decodeSignal(code, 'offer', 1)).rejects.toThrow(/reply QR code/);
  });
  it('rejects junk, truncated and tampered input without crashing', async () => {
    await expect(decodeSignal('hello', undefined, 0)).rejects.toThrow(/not a FlashDrop/);
    const code = await encodeSignal({ k: 'offer', sdp: sdp(FP_A), c: 1, n: 'x' });
    await expect(decodeSignal(code.slice(0, code.length - 15), 'offer', 1)).rejects.toThrow();
    await expect(decodeSignal(CODE_PREFIX + '!!!!', 'offer', 1)).rejects.toThrow();
    await expect(decodeSignal(CODE_PREFIX + 'A'.repeat(30_000), 'offer', 1)).rejects.toThrow(/too long/);
  });
  it('rejects a decompression bomb', async () => {
    const stream = new CompressionStream('deflate-raw');
    const w = stream.writable.getWriter();
    void w.write(new Uint8Array(5_000_000));
    void w.close();
    const parts: Uint8Array[] = [];
    const r = stream.readable.getReader();
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      parts.push(value);
    }
    const buf = Buffer.concat(parts).toString('base64url');
    await expect(decodeSignal(CODE_PREFIX + buf, 'offer', 0)).rejects.toThrow();
  });
  it('rejects valid JSON that is not a session description', async () => {
    const code = await encodeSignal({ k: 'offer', sdp: 'v=0\r\nm=audio 9 RTP/AVP 0\r\n', c: 1, n: 'x' });
    await expect(decodeSignal(code, 'offer', 1)).rejects.toThrow(/data connection/);
  });
  it('strips control characters from the device name', async () => {
    const code = await encodeSignal({ k: 'offer', sdp: sdp(FP_A), c: 1, n: 'Evil\u0007\nName' });
    expect((await decodeSignal(code, 'offer', 1)).n).toBe('EvilName');
  });
});

describe('verificationCode', () => {
  it('is identical on both devices and changes if a fingerprint changes', async () => {
    const a = sdp(FP_A);
    const b = sdp(FP_B);
    const x = await verificationCode(a, b);
    expect(x).toMatch(/^\d{3} \d{3}$/);
    expect(await verificationCode(b, a)).toBe(x);
    expect(await verificationCode(a, sdp('99:99:99:99'))).not.toBe(x);
  });
});
