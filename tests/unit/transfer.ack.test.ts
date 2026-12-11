/** Receiver-committed acknowledgements, the bounded window, throttled progress and storage failures (mocked channel). */
import { describe, expect, it } from 'vitest';
import { ACK_WINDOW, Receiver, Sender, describeStorageError } from '../../src/core/transfer';
import { parseMsg } from '../../src/core/protocol';
import type { FileMeta } from '../../src/core/protocol';
import type { FileWriter, Sink } from '../../src/core/sink';
import { blobBytes, makeFile, memSink, pair, randomBytes, until } from './helpers';

const CHUNK = 16 * 1024;

function setup(size: number, sink: Sink) {
  const [a, b] = pair();
  const data = randomBytes(size);
  const sender = new Sender(a, [{ file: makeFile('f.bin', data), path: ['f.bin'] }], CHUNK);
  const receiver = new Receiver(b);
  receiver.onOffer = () => receiver.accept(sink);
  return { a, b, sender, receiver, data };
}

/** A sink whose writes wait until released, to model a slow disk. */
function gatedSink() {
  let open = false;
  const waiters: (() => void)[] = [];
  let committed = 0;
  const sink: Sink = {
    kind: 'memory',
    maxBytes: Infinity,
    async openFile(_m: FileMeta): Promise<FileWriter> {
      void _m;
      return {
        write: async (c) => {
          if (!open) await new Promise<void>((r) => waiters.push(r));
          committed += c.byteLength;
        },
        close: async () => 'x',
        abort: async () => {},
      };
    },
  };
  return { sink, release: () => { open = true; waiters.splice(0).forEach((r) => r()); }, committed: () => committed };
}

describe('ack message', () => {
  it('parses a valid ack and rejects bad ones', () => {
    expect(parseMsg('{"t":"ack","bytes":1048576}')).toEqual({ t: 'ack', bytes: 1048576 });
    expect(() => parseMsg('{"t":"ack","bytes":-1}')).toThrow();
    expect(() => parseMsg('{"t":"ack","bytes":"9"}')).toThrow();
    expect(() => parseMsg('{"t":"ack"}')).toThrow();
  });
});

describe('receiver-committed progress', () => {
  it('sender progress never runs ahead of what the receiver committed', async () => {
    const { sink } = memSink();
    const { sender, receiver } = setup(3 * 1024 * 1024, sink);
    let worst = 0;
    sender.onProgress = (p) => { worst = Math.max(worst, p.bytes - receiver.snapshot().bytes); };
    const end = await sender.start();
    expect(end).toBe('completed');
    expect(worst).toBeLessThanOrEqual(0);
    expect(sender.snapshot().bytes).toBe(3 * 1024 * 1024);
  });

  it('the receiver reports the chunk size it is receiving', async () => {
    const { sink } = memSink();
    const { sender, receiver } = setup(200 * 1024, sink);
    await sender.start();
    expect(receiver.snapshot().chunk).toBe(CHUNK);
  });

  it('keeps the file bit-exact with acks enabled', async () => {
    const { sink, received } = memSink();
    const { sender, data } = setup(1_000_003, sink);
    expect(await sender.start()).toBe('completed');
    await until(() => received.length === 1);
    expect(Buffer.from(await blobBytes(received[0].blob)).equals(Buffer.from(data))).toBe(true);
  });
});

describe('bounded acknowledgement window', () => {
  it('stops sending when the receiver stops committing, then finishes when it resumes', async () => {
    const g = gatedSink();
    const { sender, receiver } = setup(24 * 1024 * 1024, g.sink);
    const done = sender.start();
    await until(() => receiver.snapshot().state === 'transferring');
    await new Promise((r) => setTimeout(r, 400)); // let the sender run into the window
    expect(g.committed()).toBe(0);
    expect(sender.unacked).toBeGreaterThan(0);
    expect(sender.unacked).toBeLessThanOrEqual(ACK_WINDOW + CHUNK);
    g.release();
    expect(await done).toBe('completed');
    expect(g.committed()).toBe(24 * 1024 * 1024);
  }, 30_000);

  it('still works with an old receiver that never sends acks', async () => {
    const [a, b] = pair();
    const data = randomBytes(500_000);
    const sender = new Sender(a, [{ file: makeFile('o.bin', data), path: ['o.bin'] }], CHUNK);
    const { sink, received } = memSink();
    const receiver = new Receiver(b);
    // emulate a receiver from before acks existed: its ack messages never reach the sender
    const origSend = b.send.bind(b);
    b.send = (d: string | ArrayBuffer) => { if (typeof d === 'string' && d.includes('"ack"')) return; origSend(d); };
    receiver.onOffer = () => receiver.accept(sink);
    expect(await sender.start()).toBe('completed');
    expect(received).toHaveLength(1);
    expect(sender.snapshot().bytes).toBe(500_000);
  });

  it('ignores an ack claiming more than was sent', async () => {
    const [a, b] = pair();
    const sender = new Sender(a, [{ file: makeFile('c.bin', randomBytes(100_000)), path: ['c.bin'] }], CHUNK);
    void sender.start();
    b.send(JSON.stringify({ t: 'ack', bytes: 999_999_999 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(sender.snapshot().bytes).toBe(0);
  });
});

describe('progress throttling', () => {
  it('does not call onProgress for every chunk', async () => {
    const { sink } = memSink();
    const size = 8 * 1024 * 1024;
    const { sender } = setup(size, sink);
    let calls = 0;
    sender.onProgress = () => calls++;
    await sender.start();
    expect(calls).toBeLessThan(size / CHUNK / 4);
  }, 30_000);
});

describe('storage failures', () => {
  it('maps a quota error to a clear message', () => {
    const e = new Error('x');
    e.name = 'QuotaExceededError';
    expect(describeStorageError(e)).toMatch(/free storage/i);
    expect(describeStorageError(new Error('disk gone'))).toContain('disk gone');
  });

  it('fails the transfer with that message when a write hits the quota', async () => {
    let n = 0;
    const sink: Sink = {
      kind: 'opfs',
      maxBytes: Infinity,
      async openFile() {
        return {
          write: async () => { if (++n > 3) { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; } },
          close: async () => 'x',
          abort: async () => {},
        };
      },
    };
    const { sender, receiver } = setup(1024 * 1024, sink);
    const end = await sender.start();
    expect(end).toBe('cancelled');
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toMatch(/free storage/i);
  });
});
