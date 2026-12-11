/**
 * End-to-end encryption through the REAL pairing path (werift WebRTC, in-memory signaling double).
 * The QR link carries the key; a device without it must not be able to read or downgrade a QR session.
 */
import { RTCPeerConnection as WeriftPC } from 'werift';
import { describe, expect, it } from 'vitest';
import { MemoryHub } from './memory-signaling';
import { ReceiverPairing, SenderPairing } from '../../src/core/pairing';
import { parseJoinLink, type JoinInfo } from '../../src/core/signal-link';
import { randomPsk, pskToBase64Url } from '../../src/core/secure-channel';
import { Receiver, Sender } from '../../src/core/transfer';
import type { Channel } from '../../src/core/protocol';
import { blobBytes, makeFile, memSink, randomBytes, until } from './helpers';

const rtc = WeriftPC as unknown as typeof RTCPeerConnection;
const APP = 'https://example.test/FlashDrop/';
const files = [{ path: ['f.bin'], size: 200_000, type: 'application/octet-stream' }];

async function start(opts: { mutate?: (j: JoinInfo) => JoinInfo } = {}) {
  const hub = new MemoryHub();
  const sender = new SenderPairing({ api: hub, appBase: APP, deviceName: 'Laptop', files, useStun: false, rtc, connectTimeoutMs: 15_000 });
  await sender.start();
  await until(() => sender.link !== '', 5000);
  const join = (opts.mutate ?? ((j) => j))(parseJoinLink(sender.link, APP));
  const receiver = new ReceiverPairing({ api: hub, join, deviceName: 'Phone', useStun: false, rtc, connectTimeoutMs: 15_000 });
  await receiver.start();
  await until(() => receiver.phase === 'review', 5000);
  return { sender, receiver };
}

async function transfer(sender: SenderPairing, receiver: ReceiverPairing, data: Uint8Array) {
  const chS = new Promise<Channel>((res) => (sender.onConnected = res));
  const chR = new Promise<Channel>((res) => (receiver.onConnected = res));
  await receiver.accept();
  const [a, b] = await Promise.all([chS, chR]);
  const tx = new Sender(a, [{ file: makeFile('f.bin', data), path: ['f.bin'] }], 16 * 1024);
  const rx = new Receiver(b);
  const { sink, received } = memSink();
  const done = tx.start();
  await until(() => rx.offer !== null, 10_000);
  rx.accept(sink);
  expect(await done).toBe('completed');
  await until(() => received.length === 1, 20_000);
  expect(Buffer.from(await blobBytes(received[0].blob)).equals(Buffer.from(data))).toBe(true);
}

describe('end-to-end encryption in real pairing', () => {
  it('QR session: both sides encrypted, file arrives intact', async () => {
    const { sender, receiver } = await start();
    await transfer(sender, receiver, randomBytes(200_000));
    expect(sender.encrypted).toBe(true);
    expect(receiver.encrypted).toBe(true);
    sender.close(); receiver.close();
  }, 60_000);

  it('a device without the QR key cannot join a QR session (no downgrade)', async () => {
    const { sender, receiver } = await start({ mutate: (j) => { const c = { ...j }; delete c.psk; return c; } });
    receiver.onConnected = (ch) => { new Receiver(ch); }; // a normal receiver starts talking in cleartext at once
    await receiver.accept();
    await until(() => sender.phase === 'failed', 25_000); // the silent keyless peer is dropped when the 15 s handshake window ends
    expect(sender.encrypted).toBe(false);
    sender.close(); receiver.close();
  }, 40_000);

  it('a device with the wrong key cannot join', async () => {
    const { sender, receiver } = await start({ mutate: (j) => ({ ...j, psk: pskToBase64Url(randomPsk()) }) });
    await receiver.accept();
    await until(() => sender.phase === 'failed' || receiver.phase === 'failed', 15_000);
    expect(sender.encrypted || receiver.encrypted).toBe(false);
    sender.close(); receiver.close();
  }, 30_000);

  it('fails closed for a keyless receiver', async () => {
    const { sender, receiver } = await start({ mutate: (j) => { const c = { ...j }; delete c.psk; return c; } });
    await new Promise((r) => setTimeout(r, 1500));
    receiver.accept();
    await new Promise((r) => setTimeout(r, 6000));
    expect(receiver.phase).toBe('failed');
    expect(sender.phase).not.toBe('connected');
    sender.close(); receiver.close();
  }, 30_000);
});
