/**
 * Peer.gatheredSdp (Local mode): the first host candidate can arrive after the normal 4 s wait on a slow or busy
 * device, and some browsers never report ICE gathering as "complete". Uses a fake RTCPeerConnection and fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Peer } from '../../src/core/rtc';

const SDP_NO_CAND = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const SDP_CAND = SDP_NO_CAND + 'a=candidate:1 1 udp 2113937151 192.168.1.5 54321 typ host\r\n';

class FakePC {
  static last: FakePC;
  iceGatheringState: RTCIceGatheringState = 'gathering';
  localDescription: { sdp: string } = { sdp: SDP_NO_CAND };
  onconnectionstatechange: unknown; oniceconnectionstatechange: unknown; onicecandidate: unknown; ondatachannel: unknown;
  constructor() { FakePC.last = this; }
}
const peer = () => new Peer({ iceServers: [], directOnly: true, rtc: FakePC as unknown as typeof RTCPeerConnection, onSignal: () => {} });
const settle = async (p: Promise<string>, ms: number) => { let out: string | undefined; void p.then((v) => (out = v)); await vi.advanceTimersByTimeAsync(ms); return out; };

describe('Peer.gatheredSdp', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('returns at once when gathering is complete', async () => {
    const p = peer(); FakePC.last.iceGatheringState = 'complete'; FakePC.last.localDescription.sdp = SDP_CAND;
    expect(await settle(p.gatheredSdp(), 100)).toBe(SDP_CAND);
  });

  it('waits the normal 4 s, then returns the candidate it already has when gathering never completes', async () => {
    const p = peer(); FakePC.last.localDescription.sdp = SDP_CAND;
    const r = p.gatheredSdp();
    expect(await settle(r, 3900)).toBeUndefined();
    expect(await settle(r, 300)).toBe(SDP_CAND);
  });

  it('keeps waiting past 4 s when the first candidate is late, and returns it as soon as it appears', async () => {
    const p = peer(); const r = p.gatheredSdp();
    expect(await settle(r, 6000)).toBeUndefined();
    FakePC.last.localDescription.sdp = SDP_CAND;
    expect(await settle(r, 100)).toBe(SDP_CAND);
  });

  it('gives up at the hard cap with no candidate, so the caller can show its "no local network address" message', async () => {
    const p = peer(); const r = p.gatheredSdp();
    expect(await settle(r, 14_900)).toBeUndefined();
    expect(await settle(r, 300)).toBe(SDP_NO_CAND);
  });

  it('does not wait for the cap when gathering completed with no candidate', async () => {
    const p = peer(); const r = p.gatheredSdp();
    await vi.advanceTimersByTimeAsync(1000);
    FakePC.last.iceGatheringState = 'complete';
    expect(await settle(r, 100)).toBe(SDP_NO_CAND);
  });
});
