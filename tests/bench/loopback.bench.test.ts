/**
 * Loopback benchmark: the REAL transfer engine over a REAL (werift) WebRTC DataChannel pair inside one Node process.
 * Not a network benchmark, not a browser benchmark, not two devices. Run with: npm run bench
 */
import { RTCPeerConnection as WeriftPC } from 'werift';
import { describe, it } from 'vitest';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { cpus, totalmem, platform, release } from 'node:os';
import { Receiver, Sender } from '../../src/core/transfer';
import { syntheticBlob } from '../../src/core/bench';
import type { Channel } from '../../src/core/protocol';
import type { Sink, FileWriter } from '../../src/core/sink';

let committed = 0;
const sink: Sink = { kind: 'memory', maxBytes: Infinity, openFile: async (): Promise<FileWriter> => ({ write: async (c) => { committed += c.byteLength; }, close: async () => 'bench', abort: async () => {} }) } as unknown as Sink;

async function connectedPair() {
  const a = new WeriftPC({ iceServers: [] }) as unknown as RTCPeerConnection;
  const b = new WeriftPC({ iceServers: [] }) as unknown as RTCPeerConnection;
  a.onicecandidate = (e) => e.candidate && void b.addIceCandidate(e.candidate);
  b.onicecandidate = (e) => e.candidate && void a.addIceCandidate(e.candidate);
  const dcA = a.createDataChannel('x');
  dcA.binaryType = 'arraybuffer';
  const dcB = await new Promise<RTCDataChannel>((res) => {
    b.ondatachannel = (e) => { e.channel.binaryType = 'arraybuffer'; res(e.channel); };
    void (async () => { await a.setLocalDescription(await a.createOffer()); await b.setRemoteDescription(a.localDescription!); await b.setLocalDescription(await b.createAnswer()); await a.setRemoteDescription(b.localDescription!); })();
  });
  if (dcA.readyState !== 'open') await new Promise<void>((r) => { dcA.onopen = () => r(); });
  (globalThis as unknown as { __max?: number }).__max = (a as unknown as { sctp?: { maxMessageSize?: number } }).sctp?.maxMessageSize;
  return { dcA, dcB, close: () => { a.close(); b.close(); } };
}

const SIZES_MB = (process.env.BENCH_SIZES ?? '100,500,1024').split(',').map(Number);
const rows: Record<string, unknown>[] = [];

describe('loopback benchmark (werift in Node)', () => {
  for (const mb of SIZES_MB) {
    for (const adaptive of [false, true]) {
      it(`${mb} MB, adaptive=${adaptive}`, async () => {
        const { dcA, dcB, close } = await connectedPair();
        const size = mb * 1024 * 1024;
        const s = new Sender(dcA as unknown as Channel, [{ file: syntheticBlob(size) as never, path: ['b.bin'] }], { chunk: 64 * 1024, adaptive, maxMessageSize: (dcA as unknown as { _pc?: unknown } & Record<string, unknown>) && (globalThis as unknown as { __max?: number }).__max });
        const r = new Receiver(dcB as unknown as Channel);
        r.onOffer = () => r.accept(sink);
        committed = 0;
        global.gc?.();
        const cpu0 = process.cpuUsage();
        const t0 = performance.now();
        const end = await s.start();
        const ms = performance.now() - t0;
        const cpu = process.cpuUsage(cpu0);
        const snap = s.snapshot();
        rows.push({ sizeMB: mb, adaptive, result: end, verified: end === 'completed' && snap.files.every((f) => f.status === 'done') && committed === size, committedMB: +(committed / 1048576).toFixed(1), seconds: +(ms / 1000).toFixed(2), avgMBps: +(committed / 1048576 / (ms / 1000)).toFixed(1), peakMBps: +(snap.peak / 1048576).toFixed(1), finalChunkKiB: snap.chunk / 1024, cpuSecondsBothPeers: +((cpu.user + cpu.system) / 1e6).toFixed(2), rssMB: Math.round(process.memoryUsage().rss / 1048576), heapMB: Math.round(process.memoryUsage().heapUsed / 1048576) });
        close();
      }, 900_000);
    }
  }
  it('writes the report', () => {
    mkdirSync('docs/benchmarks', { recursive: true });
    const file = 'docs/benchmarks/loopback-werift.json';
    let prev: Record<string, unknown>[] = [];
    try { prev = (JSON.parse(readFileSync(file, 'utf8')) as { rows: Record<string, unknown>[] }).rows.filter((r) => !rows.some((n) => n.sizeMB === r.sizeMB && n.adaptive === r.adaptive)); } catch { /* first run */ }
    rows.unshift(...prev);
    rows.sort((x, y) => Number(x.sizeMB) - Number(y.sizeMB) || Number(x.adaptive) - Number(y.adaptive));
    writeFileSync(file, JSON.stringify({ kind: 'loopback (werift, one Node process, one machine)', notNetwork: true, env: { node: process.version, os: `${platform()} ${release()}`, cpu: cpus()[0]?.model, cores: cpus().length, ramGB: Math.round(totalmem() / 1073741824) }, receivers: 1, diskWrites: 'none (receiver discards bytes after SHA-256)', rows }, null, 2));
    console.table(rows);
  });
});
