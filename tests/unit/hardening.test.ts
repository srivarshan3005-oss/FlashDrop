/**
 * Regression tests for defects found in the source review (hostile or buggy peers, failure paths, share races).
 * Mocked transport and fake browser objects: this proves the logic, not real WebRTC or real capture.
 */
import { describe, expect, it } from 'vitest';
import { RECEIVER_QUEUE_HARD, Receiver, Sender, describeStorageError } from '../../src/core/transfer';
import type { FileWriter, Sink } from '../../src/core/sink';
import { ScreenShare } from '../../src/core/screenshare';
import { sha256 } from '@noble/hashes/sha2.js';
import { toHex } from '../../src/core/format';
import { makeFile, memSink, pair, randomBytes, until } from './helpers';

const CHUNK = 16 * 1024;
const offerJson = (size: number) => JSON.stringify({ t: 'offer', id: 'abcd', chunk: CHUNK, total: size, files: [{ id: 0, name: 'f.bin', path: ['f.bin'], size, type: 'application/octet-stream' }] });

describe('sender: file-result messages', () => {
  function accepted(files = 2) {
    const [a, b] = pair();
    const items = Array.from({ length: files }, (_, i) => ({ file: makeFile(`f${i}.bin`, randomBytes(CHUNK * 2)), path: [`f${i}.bin`] }));
    const sender = new Sender(a, items, CHUNK);
    void sender.start();
    b.onmessage = () => {}; // swallow what the sender emits
    b.send(JSON.stringify({ t: 'accept' }));
    return { sender, b };
  }

  it('ignores results for file ids that are not in the offer (cannot complete early or grow state)', async () => {
    const { sender, b } = accepted(2);
    await until(() => sender.snapshot().state === 'transferring');
    for (let i = 0; i < 50; i++) b.send(JSON.stringify({ t: 'file-result', id: 1000 + i, ok: true }));
    await new Promise((r) => setTimeout(r, 150));
    expect(sender.snapshot().state).toBe('transferring');
    expect(sender.snapshot().files.every((f) => f.status !== 'done')).toBe(true);
  });

  it('still completes when the real results arrive', async () => {
    const { sender, b } = accepted(2);
    await until(() => sender.snapshot().state === 'transferring');
    b.send(JSON.stringify({ t: 'file-result', id: 0, ok: true }));
    b.send(JSON.stringify({ t: 'file-result', id: 1, ok: true }));
    await until(() => sender.snapshot().state === 'completed');
    expect(sender.snapshot().state).toBe('completed');
  });
});

describe('receiver: a peer that ignores flow control', () => {
  function ready() {
    const [a, b] = pair();
    void a;
    const { sink } = memSink();
    const receiver = new Receiver(b);
    receiver.onOffer = () => receiver.accept(sink);
    b.onmessage?.({ data: offerJson(1024) });
    return { receiver, b };
  }

  it('fails the transfer instead of queueing without limit (binary data)', async () => {
    const { receiver, b } = ready();
    await until(() => receiver.snapshot().state === 'transferring');
    const block = new ArrayBuffer(8 * 1024 * 1024);
    for (let i = 0; i < Math.ceil(RECEIVER_QUEUE_HARD / block.byteLength) + 2; i++) b.onmessage?.({ data: block });
    expect(receiver.snapshot().state).toBe('failed');
    expect(receiver.snapshot().error).toBe('The other device ignored the request to slow down.');
  });

  it('counts control messages too (a flood of large text frames is not free)', async () => {
    const { receiver, b } = ready();
    await until(() => receiver.snapshot().state === 'transferring');
    const text = JSON.stringify({ t: 'text', id: 'x', text: 'a'.repeat(19_000) });
    for (let i = 0; i < Math.ceil(RECEIVER_QUEUE_HARD / text.length) + 2; i++) b.onmessage?.({ data: text });
    expect(receiver.snapshot().state).toBe('failed');
    expect(receiver.snapshot().error).toBe('The other device ignored the request to slow down.');
  });

  it('does not trip for a normal transfer', async () => {
    const [a, b] = pair();
    const { sink, received } = memSink();
    const sender = new Sender(a, [{ file: makeFile('ok.bin', randomBytes(3 * 1024 * 1024)), path: ['ok.bin'] }], CHUNK);
    const receiver = new Receiver(b);
    receiver.onOffer = () => receiver.accept(sink);
    expect(await sender.start()).toBe('completed');
    expect(received).toHaveLength(1);
  });
});

describe('receiver: storage failure while opening a file', () => {
  it('reports a readable message (full storage) and fails cleanly', async () => {
    const quota = Object.assign(new Error('raw browser text'), { name: 'QuotaExceededError' });
    const sink: Sink = { kind: 'memory', maxBytes: Infinity, openFile: async (): Promise<FileWriter> => { throw quota; } };
    const [a, b] = pair();
    const sender = new Sender(a, [{ file: makeFile('f.bin', randomBytes(CHUNK * 3)), path: ['f.bin'] }], CHUNK);
    const receiver = new Receiver(b);
    receiver.onOffer = () => receiver.accept(sink);
    void sender.start();
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toBe(describeStorageError(quota));
    expect(receiver.snapshot().error).not.toMatch(/raw browser text/);
    await until(() => ['failed', 'cancelled'].includes(sender.snapshot().state));
  });
});

describe('receiver: a sender that lies about the file', () => {
  const meta = (id: number, size: number) => ({ id, name: `f${id}.bin`, path: [`f${id}.bin`], size, type: 'application/octet-stream' });
  function rx(sizes: number[]) {
    const [, b] = pair();
    const { sink, received } = memSink();
    const receiver = new Receiver(b);
    receiver.onOffer = () => receiver.accept(sink);
    const send = (m: object | ArrayBuffer) => b.onmessage?.({ data: m instanceof ArrayBuffer ? m : JSON.stringify(m) });
    send({ t: 'offer', id: 'abcd', chunk: CHUNK, total: sizes.reduce((x, y) => x + y, 0), files: sizes.map((n, i) => meta(i, n)) });
    return { receiver, received, send };
  }

  it('rejects a truncated file even when the hash matches the bytes that were sent', async () => {
    const { receiver, received, send } = rx([100]);
    await until(() => receiver.snapshot().state === 'transferring');
    const partial = randomBytes(50);
    send({ t: 'file-start', id: 0 });
    send(partial.buffer.slice(partial.byteOffset, partial.byteOffset + 50) as ArrayBuffer);
    send({ t: 'file-end', id: 0, sha256: toHex(sha256(partial)) });
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().files[0].error).toBe('File size did not match.');
    expect(received).toHaveLength(0);
  });

  it('rejects a file-start that skips ahead', async () => {
    const { receiver, send } = rx([10, 10]);
    await until(() => receiver.snapshot().state === 'transferring');
    send({ t: 'file-start', id: 1 });
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toBe('Files arrived out of order.');
  });

  it('rejects a second file-start while a file is still open', async () => {
    const { receiver, send } = rx([10, 10]);
    await until(() => receiver.snapshot().state === 'transferring');
    send({ t: 'file-start', id: 0 });
    send({ t: 'file-start', id: 1 });
    await until(() => receiver.snapshot().state === 'failed');
    expect(receiver.snapshot().error).toBe('Files arrived out of order.');
  });
});

class FakeTrack {
  kind = 'video';
  stopped = false;
  contentHint = '';
  addEventListener() {}
  stop() { this.stopped = true; }
  getSettings() { return { displaySurface: 'monitor' }; }
}
class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks; }
}

describe('screen share: stop while the browser picker is open', () => {
  it('releases a capture that completes after stop() and never goes live', async () => {
    const track = new FakeTrack();
    let resolve!: (s: MediaStream) => void;
    const md = { getDisplayMedia: () => new Promise<MediaStream>((r) => { resolve = r; }) };
    const share = new ScreenShare(md);
    const started = share.start();
    expect(share.state).toBe('requesting');
    share.stop('The page was closed.');
    expect(share.state).toBe('stopped');
    resolve(new FakeStream([track]) as unknown as MediaStream);
    expect(await started).toBeNull();
    expect(track.stopped).toBe(true);
    expect(share.state).toBe('stopped');
    expect(share.stream).toBeNull();
  });

  it('a denial after stop() keeps the stopped state', async () => {
    let reject!: (e: unknown) => void;
    const md = { getDisplayMedia: () => new Promise<MediaStream>((_, r) => { reject = r; }) };
    const share = new ScreenShare(md);
    const started = share.start();
    share.stop();
    reject(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
    expect(await started).toBeNull();
    expect(share.state).toBe('stopped');
  });

  it('a normal start after an earlier stop still works', async () => {
    const t = new FakeTrack();
    const share = new ScreenShare({ getDisplayMedia: async () => new FakeStream([t]) as unknown as MediaStream });
    await share.start();
    share.stop();
    expect(t.stopped).toBe(true);
    const t2 = new FakeTrack();
    const share2 = new ScreenShare({ getDisplayMedia: async () => new FakeStream([t2]) as unknown as MediaStream });
    expect(await share2.start()).not.toBeNull();
    expect(share2.state).toBe('ready');
  });
});
