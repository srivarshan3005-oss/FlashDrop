/**
 * REAL WebRTC test (not mocked): two RTCPeerConnections from `werift` (a TypeScript WebRTC stack with
 * real ICE, DTLS and SCTP) connect over loopback using FlashDrop's own Peer + connection codes, then
 * transfer files through the actual Sender/Receiver. This is NOT a browser test.
 */
import { RTCPeerConnection as WeriftPC } from 'werift';
import { describe, expect, it } from 'vitest';
import { Peer } from '../../src/core/rtc';
import type { Channel } from '../../src/core/protocol';
import { Receiver, Sender } from '../../src/core/transfer';
import { blobBytes, makeFile, memSink, randomBytes, until } from './helpers';

const rtc = WeriftPC as unknown as typeof RTCPeerConnection;
const mk = (name: string) => new Peer({ deviceName: name, useStun: false, rtc, iceServers: [], connectTimeoutMs: 15_000 });

async function connect() {
  const sender = mk('Sender');
  const receiver = mk('Receiver');
  const chS = new Promise<Channel>((r) => (sender.onChannel = r));
  const chR = new Promise<Channel>((r) => (receiver.onChannel = r));
  const offerCode = await sender.createOffer();
  const { answer } = await receiver.acceptOffer(offerCode);
  await sender.applyAnswer(answer);
  const [a, b] = await Promise.all([chS, chR]);
  return { sender, receiver, a, b };
}

describe('real WebRTC over loopback (werift)', () => {
  it('pairs via QR offer/answer payloads, shows matching verification codes, and transfers files with verified integrity', async () => {
    const { sender, receiver, a, b } = await connect();
    expect(sender.verification).toMatch(/^\d{3} \d{3}$/);
    expect(sender.verification).toBe(receiver.verification);
    expect(sender.peerName).toBe('Receiver');
    expect(receiver.peerName).toBe('Sender');

    const files = [randomBytes(5 * 1024 * 1024 + 123), randomBytes(1), new Uint8Array(0)];
    const tx = new Sender(a, files.map((d, i) => ({ file: makeFile(`f${i}.bin`, d), path: i === 0 ? ['dir', 'f0.bin'] : [`f${i}.bin`] })), 16 * 1024);
    const rx = new Receiver(b);
    const { sink, received } = memSink();
    const done = tx.start();
    await until(() => rx.offer !== null, 10_000);
    rx.accept(sink);
    expect(await done).toBe('completed');
    await until(() => received.length === 3, 20_000);
    for (let i = 0; i < 3; i++) {
      expect(Buffer.from(await blobBytes(received[i].blob)).equals(Buffer.from(files[i]))).toBe(true);
    }
    sender.close();
    receiver.close();
  }, 60_000);

  it('receiver rejection works end to end', async () => {
    const { sender, receiver, a, b } = await connect();
    const tx = new Sender(a, [{ file: makeFile('a.txt', randomBytes(100)), path: ['a.txt'] }]);
    const rx = new Receiver(b);
    const done = tx.start();
    await until(() => rx.offer !== null, 10_000);
    rx.reject();
    expect(await done).toBe('rejected');
    sender.close();
    receiver.close();
  }, 30_000);

  it('closing one side fails the other side’s transfer', async () => {
    const { sender, receiver, a, b } = await connect();
    const tx = new Sender(a, [{ file: makeFile('big.bin', randomBytes(8 * 1024 * 1024)), path: ['big.bin'] }], 16 * 1024);
    const rx = new Receiver(b);
    const done = tx.start();
    await until(() => rx.offer !== null, 10_000);
    rx.accept(memSink().sink);
    await until(() => rx.snapshot().bytes > 100_000, 10_000);
    receiver.close();
    expect(await done).toBe('failed');
    sender.close();
  }, 30_000);

  it('rejects an invalid or wrong-direction code before touching WebRTC', async () => {
    const p = mk('x');
    await expect(p.acceptOffer('not a code')).rejects.toThrow(/not a FlashDrop/);
    const s = mk('y');
    const offer = await s.createOffer();
    await expect(s.applyAnswer(offer)).rejects.toThrow(/sender QR code/);
    s.close();
    p.close();
  }, 20_000);
});
