import { describe, expect, it } from 'vitest';
import { securityLabel } from '../../src/core/security-status';
import { LocalReceiver, encodeCode } from '../../src/core/local';

describe('security status and local keys', () => {
  it('claims encryption only after the handshake', () => {
    expect(securityLabel({ phase: 'connecting', encrypted: true })).not.toContain('End-to-end');
    expect(securityLabel({ phase: 'connected', encrypted: false })).toContain('not secure');
    expect(securityLabel({ phase: 'connected', encrypted: true })).toContain('End-to-end');
  });
  it('rejects a keyless local code', async () => {
    const r = new LocalReceiver();
    await r.start(await encodeCode('offer', 'v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\na=fingerprint:sha-256 AA:BB\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'));
    expect(r.error).toContain('no encryption key');
  });
});
