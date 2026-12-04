/**
 * Transfer-engine integration tests over a MOCKED in-memory channel (see helpers.ts).
 * They verify protocol logic, hashing, backpressure and failure handling.
 * Real WebRTC is covered separately in tests/unit/webrtc.real.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { HIGH_WATER, Receiver, Sender, type IncomingOffer } from '../../src/core/transfer';
import { blobBytes, makeFile, memSink, pair, randomBytes, until } from './helpers';

function setup(items: { name: string; data: Uint8Array; path?: string[] }[], chunk = 16 * 1024, maxTotal?: number) {
  const [a, b] = pair();
  const sender = new Sender(a, items.map((i) => ({ file: makeFile(i.name, i.data), path: i.path ?? [i.name] })), chunk);
  const receiver = new Receiver(b, { maxTotal });
  const offers: IncomingOffer[] = [];
  receiver.onOffer = (o) => offers.push(o);
  return { a, b, sender, receiver, offers };
}

describe('transfer over mocked channel', () => {
  it('moves one file with identical bytes and reports honest progress', async () => {
    const data = randomBytes(300_000);
    const { sender, receiver } = setup([{ name: 'photo.jpg', data }]);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    expect(receiver.offer!.files[0].name).toBe('photo.jpg');
    expect(receiver.snapshot().bytes).toBe(0);
    receiver.accept(sink);
    expect(await done).toBe('completed');
    await until(() => receiver.snapshot().state === 'completed');
    expect(received).toHaveLength(1);
    expect(Buffer.from(await blobBytes(received[0].blob)).equals(Buffer.from(data))).toBe(true);
    expect(receiver.snapshot().bytes).toBe(300_000);
    expect(sender.snapshot().bytes).toBe(300_000);
  });

  it('transfers several files including an empty file and a folder structure', async () => {
    const files = [
      { name: 'a.txt', data: randomBytes(1000) },
      { name: 'empty.bin', data: new Uint8Array(0) },
      { name: 'c.png', data: randomBytes(70_000), path: ['album', 'sub', 'c.png'] },
    ];
    const { sender, receiver } = setup(files);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    expect(await done).toBe('completed');
    await until(() => received.length === 3);
    expect(received.map((r) => r.size)).toEqual([1000, 0, 70_000]);
    expect(received[2].name).toBe('album_sub_c.png'); // memory fallback flattens folders
  });

  it('gives duplicate names unique saved names', async () => {
    const { sender, receiver } = setup([{ name: 'x.txt', data: randomBytes(10) }, { name: 'x.txt', data: randomBytes(11) }]);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    await done;
    await until(() => received.length === 2);
    expect(received.map((r) => r.name)).toEqual(['x.txt', 'x (1).txt']);
  });

  it('streams a 24 MB file with bounded sender buffering (backpressure)', async () => {
    const data = randomBytes(24 * 1024 * 1024);
    const { a, sender, receiver } = setup([{ name: 'big.bin', data }], 64 * 1024);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    expect(await done).toBe('completed');
    await until(() => received.length === 1, 20_000);
    expect(received[0].size).toBe(data.length);
    expect(Buffer.from(await blobBytes(received[0].blob)).equals(Buffer.from(data))).toBe(true);
    expect(a.maxBuffered).toBeLessThanOrEqual(HIGH_WATER + 64 * 1024 + 1024);
  }, 30_000);

  it('lets the receiver reject; nothing is saved', async () => {
    const { sender, receiver } = setup([{ name: 'a.txt', data: randomBytes(100) }]);
    const { received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.reject();
    expect(await done).toBe('rejected');
    expect(receiver.snapshot().state).toBe('rejected');
    expect(received).toHaveLength(0);
  });

  it('refuses an offer above the receiver’s size limit without prompting', async () => {
    const { sender, receiver, offers } = setup([{ name: 'a.bin', data: randomBytes(5000) }], 16 * 1024, 1000);
    expect(await sender.start()).toBe('rejected');
    expect(offers).toHaveLength(0);
    expect(receiver.snapshot().state).toBe('awaiting-approval');
  });

  it('refuses to accept when the sink cannot hold the transfer', async () => {
    const { sender, receiver } = setup([{ name: 'a.bin', data: randomBytes(5000) }]);
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(memSink(1000).sink);
    expect(await done).toBe('rejected');
  });

  it('sender cancel mid-transfer discards the partial file', async () => {
    const { sender, receiver } = setup([{ name: 'big.bin', data: randomBytes(4 * 1024 * 1024) }, { name: 'next.bin', data: randomBytes(10) }]);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    await until(() => receiver.snapshot().bytes > 100_000);
    sender.cancel();
    expect(await done).toBe('cancelled');
    await until(() => receiver.snapshot().state === 'cancelled');
    expect(received).toHaveLength(0);
  });

  it('receiver cancel stops the sender', async () => {
    const { sender, receiver } = setup([{ name: 'big.bin', data: randomBytes(4 * 1024 * 1024) }]);
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(memSink().sink);
    await until(() => receiver.snapshot().bytes > 50_000);
    receiver.cancel();
    expect(await done).toBe('cancelled');
  });

  it('detects corruption in transit, saves nothing, and fails both sides', async () => {
    const { a, sender, receiver } = setup([{ name: 'a.bin', data: randomBytes(200_000) }]);
    a.tamper = (buf, i) => {
      if (i === 3) {
        const c = new Uint8Array(buf.slice(0));
        c[10] ^= 0xff;
        return c.buffer;
      }
      return buf;
    };
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    expect(await done).toBe('failed');
    expect(receiver.snapshot().state).toBe('failed');
    expect(receiver.snapshot().error).toMatch(/integrity/i);
    expect(received).toHaveLength(0);
  });

  it('fails cleanly when the connection drops mid-transfer', async () => {
    const { a, sender, receiver } = setup([{ name: 'big.bin', data: randomBytes(4 * 1024 * 1024) }]);
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(memSink().sink);
    await until(() => receiver.snapshot().bytes > 50_000);
    a.close();
    expect(await done).toBe('failed');
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toMatch(/closed/);
  });

  it('pause stops data flow and resume continues to a correct result', async () => {
    const data = randomBytes(2 * 1024 * 1024);
    const { sender, receiver } = setup([{ name: 'a.bin', data }]);
    const { sink, received } = memSink();
    const done = sender.start();
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    await until(() => receiver.snapshot().bytes > 0);
    sender.pause();
    await new Promise((r) => setTimeout(r, 60));
    const at = receiver.snapshot().bytes;
    await new Promise((r) => setTimeout(r, 100));
    expect(receiver.snapshot().bytes).toBeLessThanOrEqual(at + 64 * 1024 * 20); // only already-queued chunks may land
    expect(sender.snapshot().state).toBe('paused');
    sender.resume();
    expect(await done).toBe('completed');
    await until(() => received.length === 1);
    expect(Buffer.from(await blobBytes(received[0].blob)).equals(Buffer.from(data))).toBe(true);
  });
});

describe('hostile peer behaviour (mocked channel)', () => {
  it('fails the session if binary data arrives before any approved offer, accepting zero bytes', async () => {
    const [a, b] = pair();
    const receiver = new Receiver(b);
    a.send(new ArrayBuffer(10));
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().bytes).toBe(0);
    expect(receiver.snapshot().error).toMatch(/before approval/);
  });

  it('fails when the sender sends more bytes than announced', async () => {
    const [a, b] = pair();
    const receiver = new Receiver(b);
    const { sink, received } = memSink();
    a.send(JSON.stringify({ t: 'offer', id: 'x', chunk: 16384, total: 10, files: [{ id: 0, name: 'a', size: 10, type: '' }] }));
    await until(() => receiver.offer !== null);
    receiver.accept(sink);
    a.send(JSON.stringify({ t: 'file-start', id: 0 }));
    a.send(new ArrayBuffer(11));
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toMatch(/more data/);
    expect(received).toHaveLength(0);
  });

  it('rejects a second offer while one is pending', async () => {
    const [a, b] = pair();
    const receiver = new Receiver(b);
    const offer = JSON.stringify({ t: 'offer', id: 'x', chunk: 16384, total: 1, files: [{ id: 0, name: 'a', size: 1, type: '' }] });
    const replies: string[] = [];
    a.onmessage = (e) => replies.push(String(e.data));
    a.send(offer);
    a.send(offer);
    await until(() => replies.length > 0);
    expect(JSON.parse(replies[0]).t).toBe('reject');
    expect(receiver.offer).not.toBeNull();
  });

  it('refuses to finish if files are missing', async () => {
    const [a, b] = pair();
    const receiver = new Receiver(b);
    a.send(JSON.stringify({ t: 'offer', id: 'x', chunk: 16384, total: 2, files: [{ id: 0, name: 'a', size: 1, type: '' }, { id: 1, name: 'b', size: 1, type: '' }] }));
    await until(() => receiver.offer !== null);
    receiver.accept(memSink().sink);
    a.send(JSON.stringify({ t: 'done' }));
    await until(() => receiver.snapshot().state === 'failed');
  });

  it('an idle receiver ignores a stray cancel and does not report failure when the peer closes', async () => {
    const [a, b] = pair();
    const receiver = new Receiver(b);
    let finals = 0;
    receiver.onFinal = () => finals++;
    a.send(JSON.stringify({ t: 'cancel' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(receiver.snapshot().state).toBe('awaiting-approval');
    a.close();
    await new Promise((r) => setTimeout(r, 20));
    expect(finals).toBe(0);
    expect(receiver.snapshot().state).toBe('awaiting-approval');
  });

  it('survives garbage control frames', async () => {
    const [a, b] = pair();
    const receiver = new Receiver(b);
    for (const junk of ['{', '[]', '{"t":"offer"}', '{"t":"file-end","id":-1}', '\u0000']) a.send(junk);
    await new Promise((r) => setTimeout(r, 30));
    expect(receiver.snapshot().state).toBe('awaiting-approval');
  });
});
