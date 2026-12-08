import { describe, expect, it } from 'vitest';
import { Receiver, Sender } from '../../src/core/transfer';
import { blobBytes, makeFile, memSink, pair, randomBytes, until } from './helpers';
import type { MemChannel } from './helpers';

/** Channels that, like a real SCTP DataChannel, refuse messages above a negotiated maximum. */
function limited(ch: MemChannel, max: number) {
  const send = ch.send.bind(ch);
  ch.send = (d: string | ArrayBuffer) => {
    if (typeof d !== 'string' && d.byteLength > max) throw new Error(`max-message-size exceeded: ${d.byteLength} > ${max}`);
    send(d);
  };
}

describe('negotiated maximum message size', () => {
  const data = randomBytes(1_500_000);
  const run = async (opts: ConstructorParameters<typeof Sender>[2], max: number) => {
    const [a, b] = pair();
    limited(a, max);
    const { sink, received } = memSink();
    const s = new Sender(a, [{ file: makeFile('x.bin', data), path: ['x.bin'] }], opts);
    const r = new Receiver(b);
    r.onOffer = () => r.accept(sink);
    expect(await s.start()).toBe('completed');
    await until(() => received.length === 1);
    expect(await blobBytes(received[0].blob)).toEqual(data);
    return s;
  };
  it('never exceeds a known limit, even with a larger chunk setting and adaptive tuning', async () => {
    const s = await run({ chunk: 256 * 1024, adaptive: true, maxMessageSize: 64 * 1024 }, 64 * 1024);
    expect(s.snapshot().chunk).toBeLessThanOrEqual(64 * 1024);
  });
  it('recovers when the limit was unknown: splits the refused message and lowers the chunk size', async () => {
    const s = await run({ chunk: 256 * 1024, adaptive: true }, 64 * 1024);
    expect(s.snapshot().chunk).toBeLessThanOrEqual(64 * 1024);
  });
  it('recovers without adaptive tuning too', async () => {
    await run({ chunk: 128 * 1024 }, 32 * 1024);
  });
});
