/**
 * REAL WebRTC (werift: real ICE, DTLS, SCTP) driven through FlashDrop's pairing logic.
 * Signaling is the in-memory TEST DOUBLE from memory-signaling.ts. This is not a browser and not the real Worker.
 */
import { RTCPeerConnection as WeriftPC } from 'werift';
import { describe, expect, it } from 'vitest';
import { MemoryHub } from './memory-signaling';
import { matchesApproved, ReceiverPairing, SenderPairing, type FileDescriptor } from '../../src/core/pairing';
import { parseJoinLink } from '../../src/core/signal-link';
import { Receiver, Sender } from '../../src/core/transfer';
import type { Channel } from '../../src/core/protocol';
import { blobBytes, makeFile, memSink, randomBytes, until } from './helpers';

const rtc = WeriftPC as unknown as typeof RTCPeerConnection;
const APP = 'https://example.test/FlashDrop/';

function setup(hub: MemoryHub, files: FileDescriptor[], extra: { relayOnly?: boolean } = {}) {
  const sender = new SenderPairing({ api: hub, appBase: APP, deviceName: 'Laptop', files, useStun: false, rtc, connectTimeoutMs: 15_000, ...extra });
  return sender;
}
async function receiverFor(hub: MemoryHub, sender: SenderPairing) {
  await until(() => sender.link !== '', 5000);
  const join = parseJoinLink(sender.link, APP); // exactly what the receiver's scanner does
  const r = new ReceiverPairing({ api: hub, join, deviceName: 'Phone', useStun: false, rtc, connectTimeoutMs: 15_000 });
  await r.start();
  return r;
}
const desc = (name: string, size: number): FileDescriptor => ({ path: [name], size, type: 'application/octet-stream' });

describe('one-scan pairing with real WebRTC', () => {
  it('sender shows ONE link; receiver scans once, reviews, accepts; return signaling is automatic; files transfer verified', async () => {
    const hub = new MemoryHub();
    const datas = [randomBytes(3 * 1024 * 1024 + 7), randomBytes(1000)];
    const sender = setup(hub, datas.map((d, i) => desc(`f${i}.bin`, d.length)));
    await sender.start();
    expect(sender.phase).toBe('waiting');
    expect(sender.link).toMatch(/^https:\/\/example\.test\/FlashDrop\/#\/join\/[\w-]{43}\.[\w-]{22}\.[\w-]{43}\.k[\w-]{43}$/); // the key after .k is the end-to-end secret; it lives in the fragment and is never sent to a server

    const receiver = await receiverFor(hub, sender);
    await until(() => receiver.phase === 'review', 5000);
    expect(receiver.senderName).toBe('Laptop');
    expect(receiver.manifest!.files.map((f) => [f.path.join('/'), f.size])).toEqual([['f0.bin', datas[0].length], ['f1.bin', 1000]]);
    expect(receiver.manifest!.total).toBe(datas[0].length + 1000);

    // CONSENT: until Accept, the receiver has produced no accept, no answer and no ICE.
    await new Promise((r) => setTimeout(r, 300));
    expect(hub.log.filter((l) => l.from === 'receiver')).toEqual([]);
    expect(sender.phase).toBe('joined');
    expect(receiver.peer).toBeNull();

    const chS = new Promise<Channel>((res) => (sender.onConnected = res));
    const chR = new Promise<Channel>((res) => (receiver.onConnected = res));
    await receiver.accept(); // the ONLY user action on the receiver
    const [a, b] = await Promise.all([chS, chR]);

    const recv = hub.log.filter((l) => l.from === 'receiver').map((l) => l.msg.t);
    expect(recv.slice(0, 2)).toEqual(['accept', 'answer']);
    expect(recv).toContain('ice');
    expect(hub.log.filter((l) => l.from === 'sender').map((l) => l.msg.t).slice(0, 2)).toEqual(['manifest', 'offer']);
    expect(sender.peerName).toBe('Phone');
    expect(hub.turnRequests).toBe(0);

    const tx = new Sender(a, datas.map((d, i) => ({ file: makeFile(`f${i}.bin`, d), path: [`f${i}.bin`] })), 16 * 1024);
    const rx = new Receiver(b);
    const { sink, received } = memSink();
    const done = tx.start();
    await until(() => rx.offer !== null, 10_000);
    expect(matchesApproved(receiver.manifest!, rx.offer!)).toBe(true);
    rx.accept(sink);
    expect(await done).toBe('completed');
    await until(() => received.length === 2, 20_000);
    for (let i = 0; i < 2; i++) expect(Buffer.from(await blobBytes(received[i].blob)).equals(Buffer.from(datas[i]))).toBe(true);
    sender.close();
    receiver.close();
  }, 60_000);

  it('Reject cancels the session, notifies the sender and never creates an answer', async () => {
    const hub = new MemoryHub();
    const sender = setup(hub, [desc('a.txt', 10)]);
    await sender.start();
    const receiver = await receiverFor(hub, sender);
    await until(() => receiver.phase === 'review', 5000);
    receiver.reject('No thanks');
    expect(receiver.phase).toBe('declined');
    await until(() => sender.phase === 'rejected', 3000);
    expect(sender.error).toContain('declined');
    expect(hub.log.map((l) => l.msg.t)).not.toContain('answer');
    expect(receiver.peer).toBeNull();
    sender.close();
  });

  it('a signaling server that swaps the sender’s offer is detected by the QR fingerprint pin', async () => {
    const hub = new MemoryHub();
    // werift reuses one certificate per process, so forge a different fingerprint the way an attacker's own certificate would differ.
    const forged = Array.from({ length: 32 }, (_, i) => (i * 7 + 1).toString(16).padStart(2, '0').toUpperCase()).join(':');
    hub.tamper = (from, m) => (from === 'sender' && m.t === 'offer' ? { t: 'offer', sdp: m.sdp.replace(/a=fingerprint:sha-256 [0-9A-F:]+/gi, `a=fingerprint:sha-256 ${forged}`) } : m);
    const sender = setup(hub, [desc('a.txt', 10)]);
    await sender.start();
    const receiver = await receiverFor(hub, sender);
    await until(() => receiver.phase === 'failed', 5000);
    expect(receiver.error).toMatch(/did not match its QR code/);
    expect(hub.log.filter((l) => l.from === 'receiver' && l.msg.t === 'accept')).toEqual([]);
    sender.close();
  });

  it('a QR code can only be used once', async () => {
    const hub = new MemoryHub();
    const sender = setup(hub, [desc('a.txt', 10)]);
    await sender.start();
    await receiverFor(hub, sender);
    const join = parseJoinLink(sender.link, APP);
    const second = new ReceiverPairing({ api: hub, join, deviceName: 'Thief', useStun: false, rtc });
    await second.start();
    expect(second.phase).toBe('failed');
    expect(second.error).toMatch(/already been scanned/);
    sender.close();
  });

  it('an expired session fails safely with a clear message on both sides', async () => {
    const hub = new MemoryHub();
    const sender = setup(hub, [desc('a.txt', 10)]);
    await sender.start();
    const receiver = await receiverFor(hub, sender);
    await until(() => receiver.phase === 'review', 5000);
    hub.expire(sender.id);
    expect(sender.phase).toBe('failed');
    expect(sender.error).toMatch(/expired/);
    expect(receiver.phase).toBe('failed');
    await receiver.accept(); // accepting after expiry must not resurrect anything
    expect(receiver.phase).toBe('failed');
  });

  it('a sender that leaves before the receiver accepts is reported, not ignored', async () => {
    const hub = new MemoryHub();
    const sender = setup(hub, [desc('a.txt', 10)]);
    await sender.start();
    const receiver = await receiverFor(hub, sender);
    await until(() => receiver.phase === 'review', 5000);
    sender.cancel();
    await until(() => receiver.phase === 'failed', 3000);
    expect(receiver.error).toMatch(/cancelled/);
  });

  it('survives a signaling socket drop: answer sent while offline is replayed on reconnect', async () => {
    const hub = new MemoryHub();
    const sender = setup(hub, [desc('a.txt', 10)]);
    await sender.start();
    const receiver = await receiverFor(hub, sender);
    await until(() => receiver.phase === 'review', 5000);
    const chS = new Promise<Channel>((res) => (sender.onConnected = res));
    hub.drop(sender.id, 'receiver'); // receiver's signaling link dies right before it answers
    await receiver.accept();
    await new Promise((r) => setTimeout(r, 200));
    expect(sender.phase).toBe('joined'); // accept/answer were lost
    hub.resume(sender.id, 'receiver'); // reconnect -> replay
    await chS;
    expect(sender.phase).toBe('connected');
    sender.close();
    receiver.close();
  }, 30_000);

  it('requests relay credentials only after the receiver joined / accepted, and applies them', async () => {
    const hub = new MemoryHub();
    hub.turn = [{ urls: ['turn:turn.example.test:3478?transport=udp'], username: 'u', credential: 'c' }];
    const configs: RTCConfiguration[] = [];
    class SpyPC extends (WeriftPC as unknown as typeof RTCPeerConnection) {
      override setConfiguration(c?: RTCConfiguration) {
        configs.push(c ?? {});
        // werift cannot reach a TURN server here; do not apply it to the real connection
      }
    }
    const spy = SpyPC as unknown as typeof RTCPeerConnection;
    const sender = new SenderPairing({ api: hub, appBase: APP, deviceName: 'L', files: [desc('a', 1)], useStun: false, rtc: spy, connectTimeoutMs: 5000 });
    await sender.start();
    expect(hub.turnRequests).toBe(0); // nobody scanned yet: no credentials issued
    const r = new ReceiverPairing({ api: hub, join: parseJoinLink(sender.link, APP), deviceName: 'P', useStun: false, rtc: spy, connectTimeoutMs: 5000 });
    await r.start();
    await until(() => hub.turnRequests === 1, 3000); // sender asks when the receiver joins
    await until(() => r.phase === 'review', 5000);
    await r.accept();
    expect(hub.turnRequests).toBe(2);
    expect(configs.filter((c) => JSON.stringify(c).includes('turn.example.test')).length).toBe(2); // one per side
    sender.close();
    r.close();
  }, 20_000);
});

describe('approved manifest vs what the sender announces on the data channel', () => {
  const approved = { senderName: 's', count: 2, total: 30, truncated: false, files: [{ path: ['a.txt'], size: 10, type: '' }, { path: ['d', 'b.txt'], size: 20, type: '' }] };
  it('accepts an identical announcement', () => {
    expect(matchesApproved(approved, { total: 30, files: [{ path: ['a.txt'], size: 10 }, { path: ['d', 'b.txt'], size: 20 }] })).toBe(true);
  });
  it('rejects different counts, sizes, names or totals', () => {
    expect(matchesApproved(approved, { total: 30, files: [{ path: ['a.txt'], size: 10 }] })).toBe(false);
    expect(matchesApproved(approved, { total: 31, files: [{ path: ['a.txt'], size: 11 }, { path: ['d', 'b.txt'], size: 20 }] })).toBe(false);
    expect(matchesApproved(approved, { total: 30, files: [{ path: ['evil.exe'], size: 10 }, { path: ['d', 'b.txt'], size: 20 }] })).toBe(false);
  });
});
