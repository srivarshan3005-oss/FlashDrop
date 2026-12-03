import type { Channel } from '../../src/core/protocol';
import { MemorySink, type ReceivedFile } from '../../src/core/sink';

/**
 * MOCKED TRANSPORT: an in-memory pair standing in for an RTCDataChannel.
 * It is ordered and reliable, delivers asynchronously, and models bufferedAmount
 * so backpressure logic is exercised. It is NOT evidence of real WebRTC behaviour.
 */
export class MemChannel implements Channel {
  readyState: Channel['readyState'] = 'open';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  onmessage: Channel['onmessage'] = null;
  onclose: Channel['onclose'] = null;
  onbufferedamountlow: Channel['onbufferedamountlow'] = null;
  peer!: MemChannel;
  maxBuffered = 0;
  /** optional tamper hook for binary frames */
  tamper?: (data: ArrayBuffer, index: number) => ArrayBuffer;
  private binIndex = 0;
  private pending: Promise<void> = Promise.resolve();

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== 'open') throw new Error('channel closed');
    const size = typeof data === 'string' ? data.length : data.byteLength;
    this.bufferedAmount += size;
    this.maxBuffered = Math.max(this.maxBuffered, this.bufferedAmount);
    let payload: string | ArrayBuffer = data;
    if (typeof data !== 'string' && this.tamper) payload = this.tamper(data, this.binIndex++);
    this.pending = this.pending.then(
      () =>
        new Promise<void>((resolve) => {
          setTimeout(() => {
            const wasAbove = this.bufferedAmount > this.bufferedAmountLowThreshold;
            this.bufferedAmount -= size;
            if (this.peer.readyState === 'open') this.peer.onmessage?.({ data: payload });
            if (wasAbove && this.bufferedAmount <= this.bufferedAmountLowThreshold) this.onbufferedamountlow?.();
            resolve();
          }, 0);
        }),
    );
  }
  close(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    setTimeout(() => {
      this.onclose?.();
      if (this.peer.readyState !== 'closed') {
        this.peer.readyState = 'closed';
        this.peer.onclose?.();
      }
    }, 0);
  }
}

export function pair(): [MemChannel, MemChannel] {
  const a = new MemChannel();
  const b = new MemChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

export function makeFile(name: string, bytes: Uint8Array, type = 'application/octet-stream'): File {
  return new File([bytes as unknown as BlobPart], name, { type });
}

export function randomBytes(n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(i + 65536, n)));
  return out;
}

export async function blobBytes(b: Blob): Promise<Uint8Array> {
  return new Uint8Array(await b.arrayBuffer());
}

export function memSink(max?: number) {
  const received: ReceivedFile[] = [];
  const sink = new MemorySink(max, (f) => received.push(f));
  return { sink, received };
}

export const until = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error('timeout waiting for condition');
    await new Promise((r) => setTimeout(r, 2));
  }
};
