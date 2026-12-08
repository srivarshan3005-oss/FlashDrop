import { Receiver, Sender, type Progress } from './transfer';
import type { Sink, FileWriter } from './sink';
import type { Channel } from './protocol';
import type { FileMeta } from './protocol';

/**
 * Loopback benchmark: two RTCPeerConnections in the SAME page, real SCTP DataChannel, the real transfer engine
 * (chunking, backpressure, SHA-256). It measures this device's engine and browser stack. It is NOT a network
 * benchmark and says nothing about speed between two devices.
 */
export interface BenchResult {
  label: 'loopback (same device)';
  bytes: number;
  elapsedMs: number;
  avgBytesPerSec: number;
  peakBytesPerSec: number;
  verified: boolean;
  chunk: number;
  heapMB: number | null;
}

class NullSink implements Sink {
  readonly kind = 'memory' as const;
  readonly maxBytes = Infinity;
  async openFile(_meta: FileMeta): Promise<FileWriter> {
    void _meta;
    return { write: async () => {}, close: async () => 'bench', abort: async () => {} };
  }
}

/** A blob-like source that produces zero-filled slices lazily, so large sizes need no memory. */
export function syntheticBlob(size: number): Blob {
  return { size, type: 'application/octet-stream', slice: (a = 0, b = size) => ({ arrayBuffer: async () => new ArrayBuffer(Math.max(0, Math.min(b, size) - a)) }) } as unknown as Blob;
}

export async function runLoopbackBenchmark(opts: { sizeBytes: number; chunk?: number; adaptive?: boolean; onProgress?: (p: Progress) => void; rtc?: typeof RTCPeerConnection }): Promise<BenchResult> {
  const RTC = opts.rtc ?? RTCPeerConnection;
  const a = new RTC({ iceServers: [] });
  const b = new RTC({ iceServers: [] });
  a.onicecandidate = (e) => { if (e.candidate) void b.addIceCandidate(e.candidate); };
  b.onicecandidate = (e) => { if (e.candidate) void a.addIceCandidate(e.candidate); };
  const dcA = a.createDataChannel('bench', { ordered: true });
  dcA.binaryType = 'arraybuffer';
  const dcB = await new Promise<RTCDataChannel>((res) => { b.ondatachannel = (e) => { e.channel.binaryType = 'arraybuffer'; res(e.channel); }; void (async () => {
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription!);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription!);
  })(); });
  if (dcA.readyState !== 'open') await new Promise<void>((r) => { dcA.onopen = () => r(); });
  const chunk = opts.chunk ?? 64 * 1024;
  const sender = new Sender(dcA as unknown as Channel, [{ file: syntheticBlob(opts.sizeBytes) as Blob & { name?: string; type: string; size: number }, path: ['benchmark.bin'] }], { chunk, adaptive: opts.adaptive ?? false, maxMessageSize: (a as unknown as { sctp?: { maxMessageSize?: number } }).sctp?.maxMessageSize });
  const receiver = new Receiver(dcB as unknown as Channel);
  receiver.onOffer = () => receiver.accept(new NullSink());
  sender.onProgress = (p) => opts.onProgress?.(p);
  const t0 = performance.now();
  const end = await sender.start();
  const elapsedMs = performance.now() - t0;
  const snap = sender.snapshot();
  const heap = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize;
  dcA.close(); dcB.close(); a.close(); b.close();
  return {
    label: 'loopback (same device)', bytes: opts.sizeBytes, elapsedMs, avgBytesPerSec: opts.sizeBytes / (elapsedMs / 1000), peakBytesPerSec: snap.peak,
    verified: end === 'completed' && snap.files.every((f) => f.status === 'done'), chunk: snap.chunk, heapMB: heap ? Math.round(heap / 1048576) : null,
  };
}
