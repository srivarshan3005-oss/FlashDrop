/**
 * REAL WebRTC (werift) for the new modes: Local codes with no signaling at all, Global Direct pairing with the
 * direct-only policy, and the multi-receiver hub. werift is not a browser; signaling is the in-memory test double.
 */
import { RTCPeerConnection as WeriftPC } from 'werift';
import { describe, expect, it } from 'vitest';
import { MemoryHub } from './memory-signaling';
import { LocalReceiver, LocalSender } from '../../src/core/local';
import { ReceiverPairing, SenderPairing } from '../../src/core/pairing';
import { Peer } from '../../src/core/rtc';
import { parseJoinLink } from '../../src/core/signal-link';
import { Receiver, Sender } from '../../src/core/transfer';
import { SenderHub } from '../../src/app/hub';
import type { Channel } from '../../src/core/protocol';
import type { LobbyChannel, LobbyClaim } from '../../src/core/lobby';
import type { SessionTicket } from '../../src/core/signaling';
import { blobBytes, makeFile, memSink, randomBytes, until } from './helpers';

const rtc = WeriftPC as unknown as typeof RTCPeerConnection;
const APP = 'https://example.test/FlashDrop/';

async function xfer(a: Channel, b: Channel, data: Uint8Array) {
  const { sink, received } = memSink();
  const s = new Sender(a, [{ file: makeFile('x.bin', data), path: ['x.bin'] }], { chunk: 32 * 1024, adaptive: true });
  const r = new Receiver(b);
  r.onOffer = () => r.accept(sink);
  expect(await s.start()).toBe('completed');
  await until(() => received.length === 1, 5000);
  expect(await blobBytes(received[0].blob)).toEqual(data);
  return { s, r };
}

describe('Local mode: two codes, no signaling service', () => {
  it('pairs by codes, connects directly and transfers a verified file', async () => {
    const snd = new LocalSender({ rtc, connectTimeoutMs: 20_000 });
    await snd.start();
    expect(snd.phase).toBe('code');
    expect(snd.offerCode.startsWith('FDL1.')).toBe(true);
    const rcv = new LocalReceiver({ rtc, connectTimeoutMs: 20_000 });
    await rcv.start(snd.offerCode);
    expect(rcv.phase).toBe('answer');
    const chans: Channel[] = [];
    snd.onConnected = (c) => chans.push(c);
    rcv.onConnected = (c) => chans.push(c);
    await snd.applyAnswer(rcv.answerCode);
    await until(() => chans.length === 2, 20_000);
    expect(snd.phase).toBe('connected');
    expect(snd.connectionPath).toBe('direct');
    const data = randomBytes(1024 * 1024 + 5);
    const [a, b] = snd.channel && rcv.channel ? [snd.channel, rcv.channel] : [chans[0], chans[1]];
    await xfer(a, b, data);
    snd.close(); rcv.close();
  }, 60_000);

  it('a wrong-kind or damaged reply code is a recoverable message, not a crash', async () => {
    const snd = new LocalSender({ rtc });
    await snd.start();
    await snd.applyAnswer(snd.offerCode); // the offer pasted where the reply belongs
    expect(snd.phase).toBe('code');
    expect(snd.error).toMatch(/sender code|reply/i);
    snd.close();
  });
});

describe('Global Direct: direct-only policy', () => {
  it('pairs with a .d link, verifies a direct path and transfers; no TURN is requested', async () => {
    const hub = new MemoryHub();
    hub.turn = [{ urls: 'turn:turn.example:3478', username: 'u', credential: 'c' }]; // a relay IS available...
    const sender = new SenderPairing({ api: hub, appBase: APP, deviceName: 'Laptop', files: [{ path: ['x.bin'], size: 1000, type: '' }], useStun: false, directOnly: true, rtc, connectTimeoutMs: 20_000 });
    await sender.start();
    expect(/\.d\.k[\w-]{43}$/.test(sender.link)).toBe(true); // direct marker, then the end-to-end key
    const join = parseJoinLink(sender.link, APP);
    expect(join.direct).toBe(true);
    expect(join.psk).toMatch(/^[\w-]{43}$/);
    const receiver = new ReceiverPairing({ api: hub, join, deviceName: 'Phone', useStun: false, rtc, connectTimeoutMs: 20_000 });
    await receiver.start();
    await until(() => receiver.phase === 'review', 5000);
    const chans: Channel[] = [];
    sender.onConnected = (c) => chans.push(c);
    receiver.onConnected = (c) => chans.push(c);
    await receiver.accept();
    await until(() => chans.length === 2, 20_000);
    expect(hub.turnRequests).toBe(0); // ...and neither side even asked for it
    expect(sender.connectionPath).toBe('direct');
    expect(receiver.connectionPath).toBe('direct');
    await xfer(chans[0], chans[1], randomBytes(300_000));
    sender.close(); receiver.close();
  }, 60_000);

  it('drops remote relay candidates and counts them', async () => {
    const p = new Peer({ iceServers: [], directOnly: true, rtc, onSignal: () => {} });
    await p.addRemoteCandidate({ candidate: 'candidate:1 1 udp 41885439 203.0.113.1 3478 typ relay raddr 0.0.0.0 rport 0', sdpMid: '0', sdpMLineIndex: 0 });
    expect(p.blockedRelay).toBe(1);
    p.close();
  });

  it('never configures a TURN server even when handed one', async () => {
    let cfg: RTCConfiguration | undefined;
    class Spy extends (WeriftPC as unknown as { new (c: RTCConfiguration): object }) { constructor(c: RTCConfiguration) { super(c); cfg = c; } }
    const p = new Peer({ iceServers: [{ urls: 'stun:stun.example:3478' }, { urls: ['turn:t.example:3478'], username: 'u', credential: 'c' }], directOnly: true, rtc: Spy as unknown as typeof RTCPeerConnection, onSignal: () => {} });
    await p.prepareOffer();
    await p.startOffer([{ urls: 'turns:t.example:443', username: 'u', credential: 'c' }]);
    expect(JSON.stringify(cfg)).not.toMatch(/turn/);
    p.close();
  });
});

/* ---- multi-receiver hub with a fake lobby (the real lobby is covered by the Worker tests on workerd) ---- */
class FakeLobby {
  claims: LobbyClaim[] = [];
  chan = { onClaim: (_c: LobbyClaim) => {}, onGone: (_i: string) => {}, onClose: (_e: unknown) => {}, onSlot: (_i: string, _t: SessionTicket) => {}, remainingMs: 600_000, max: 8, approve: (id: string) => void this.approved(id), reject: () => {}, close: () => {} };
  joins = new Map<string, { id: string; token: string }>();
  constructor(private sig: MemoryHub) {}
  api = { create: async () => ({ id: 'L'.repeat(43), senderToken: 's'.repeat(22), joinToken: 'j'.repeat(22), ttlMs: 1, max: 8 }), openSender: async () => this.chan as unknown as LobbyChannel };
  request(id: string, name: string) { this.chan.onClaim({ claimId: id, name }); }
  private async approved(id: string) {
    const t = await this.sig.createSession();
    this.joins.set(id, { id: t.id, token: t.joinToken });
    this.chan.onSlot(id, { ...t, joinToken: 'A'.repeat(22) });
  }
}

describe('SenderHub: one lobby, several independent receivers', () => {
  it('approves individually, runs receivers concurrently with their own progress, isolates a failure, and respects the concurrency cap', async () => {
    const sig = new MemoryHub();
    const lobby = new FakeLobby(sig);
    const data = randomBytes(2 * 1024 * 1024);
    const hub = new SenderHub({
      lobbyApi: lobby.api, slotApi: (t) => ({ createSession: async () => t, open: (id, role, token) => sig.open(id, role, token) }), appBase: APP, deviceName: 'Laptop', useStun: false, direct: false, rtc, connectTimeoutMs: 20_000,
      sharedCert: async () => ({ fingerprint: 'F'.repeat(43) }), verifyFingerprint: false, maxConcurrent: 2, senderOptions: () => ({ chunk: 32 * 1024 }),
    }, [{ file: makeFile('d.bin', data), path: ['d.bin'] }]);
    await hub.start();
    expect(hub.phase).toBe('open');
    expect(hub.link).toMatch(/#\/lobby\//);

    for (const n of ['A', 'B', 'C']) lobby.request(`claim-${n}`, `Phone ${n}`);
    expect(hub.slots.map((s) => s.status)).toEqual(['requested', 'requested', 'requested']);
    hub.approve('claim-A'); hub.approve('claim-B'); hub.approve('claim-C');
    await until(() => hub.slots.every((s) => s.pairing?.link), 10_000);

    const outs = new Map<string, { sink: ReturnType<typeof memSink>; rp: ReceiverPairing }>();
    for (const s of hub.slots) {
      const j = lobby.joins.get(s.id)!;
      const pj = parseJoinLink(s.pairing!.link, APP); // fingerprint and the lobby's end-to-end key, as a QR scan delivers them
      const rp = new ReceiverPairing({ api: sig, join: { id: j.id, token: j.token, fp: pj.fp, psk: pj.psk }, deviceName: s.name, useStun: false, rtc, connectTimeoutMs: 20_000 });
      const sink = memSink();
      rp.onConnected = (ch) => { const r = new Receiver(ch); r.onOffer = () => r.accept(sink.sink); };
      await rp.start();
      outs.set(s.id, { sink, rp });
    }
    await until(() => [...outs.values()].every((o) => o.rp.phase === 'review'), 10_000);
    // receiver C will walk away: it never accepts
    await outs.get('claim-A')!.rp.accept();
    await outs.get('claim-B')!.rp.accept();
    await until(() => hub.slots.filter((s) => s.status === 'completed').length === 2, 40_000);
    for (const id of ['claim-A', 'claim-B']) {
      const got = outs.get(id)!.sink.received;
      expect(got).toHaveLength(1);
      expect(await blobBytes(got[0].blob)).toEqual(data);
    }
    expect(hub.stats().active).toBeLessThanOrEqual(2);
    // one receiver failing does not disturb the finished ones
    hub.remove('claim-C');
    expect(hub.slots.find((s) => s.id === 'claim-C')!.status).toBe('removed');
    expect(hub.slots.filter((s) => s.status === 'completed')).toHaveLength(2);
    const st = hub.tick();
    expect(st.completed).toBe(2);
    expect(st.total).toBeGreaterThanOrEqual(data.length * 2);
    hub.close();
  }, 90_000);

  it('refuses to open when the browser cannot share a certificate', async () => {
    const hub = new SenderHub({ lobbyApi: new FakeLobby(new MemoryHub()).api, slotApi: () => new MemoryHub(), appBase: APP, deviceName: 'x', useStun: false, direct: false, sharedCert: async () => null }, []);
    await hub.start();
    expect(hub.phase).toBe('failed');
    expect(hub.error).toMatch(/certificate/);
  });
});
