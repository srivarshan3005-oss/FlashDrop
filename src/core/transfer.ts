import { sha256 } from '@noble/hashes/sha2.js';
import { DEFAULT_CHUNK, MAX_TEXT_CHARS, parseMsg, PROTOCOL_VERSION, ProtocolError, type Channel, type FileMeta, type Msg } from './protocol';
import type { FileWriter, Sink } from './sink';
import { SpeedMeter, toHex } from './format';
import { ChunkTuner, RateLimiter, Samples } from './tuner';

export type TransferState =
  | 'awaiting-approval'
  | 'transferring'
  | 'paused'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'failed';

export interface FileProgress {
  meta: FileMeta;
  bytes: number;
  status: 'queued' | 'active' | 'verifying' | 'done' | 'failed';
  error?: string;
  /** SHA-256 (hex) of the file as computed by this device, set once the file was fully read/received */
  sha256?: string;
}

export interface Progress {
  state: TransferState;
  bytes: number;
  total: number;
  /** measured bytes per second over the last few seconds */
  rate: number;
  files: FileProgress[];
  error?: string;
  /** true if the peer asked us to pause, as opposed to the local user */
  pausedByPeer: boolean;
  /** highest measured rate so far, bytes per second */
  peak: number;
  /** recent rate samples (about every 500 ms) for the speed graph */
  samples: number[];
  /** last measured data-channel round trip, ms */
  rtt: number | null;
  /** chunk size currently in use (sender), bytes */
  chunk: number;
}

export interface SenderOptions {
  chunk?: number;
  highWater?: number;
  /** bytes per second; 0 or undefined = unlimited */
  rateLimit?: number;
  /** read the next slice while the previous one drains (default true) */
  readAhead?: boolean;
  /** let the tuner pick chunk and buffer size from measured throughput */
  adaptive?: boolean;
  /** the data channel's negotiated maximum message size; chunks never exceed it */
  maxMessageSize?: number;
}

export interface SendItem {
  file: Blob & { name?: string; type: string; size: number };
  path: string[];
}

/** Bytes buffered inside the channel before the sender waits. */
export const HIGH_WATER = 1024 * 1024;
const RECEIVER_QUEUE_PAUSE = 8 * 1024 * 1024;
const RECEIVER_QUEUE_RESUME = 2 * 1024 * 1024;
const STALL_MS = 30_000;

const newId = () => toHex(crypto.getRandomValues(new Uint8Array(8)));

abstract class Base {
  protected speed = new SpeedMeter();
  protected files: FileProgress[] = [];
  protected state: TransferState;
  protected total = 0;
  protected bytes = 0;
  protected error?: string;
  protected pausedByPeer = false;
  protected samples = new Samples(120);
  protected peak = 0;
  protected lastSample = 0;
  protected chunkNow = 0;
  private pingN = 0;
  private textIn = 0;
  rtt: number | null = null;
  onProgress: ((p: Progress) => void) | null = null;
  /** A short text message arrived from the other device (limited to 50 per connection). */
  onText: ((text: string) => void) | null = null;
  /** The other device announced its name (used where there is no signaling service to carry it). */
  onHello: ((name: string) => void) | null = null;

  constructor(protected ch: Channel, initial: TransferState) {
    this.state = initial;
  }
  snapshot(): Progress {
    return {
      state: this.state, bytes: this.bytes, total: this.total, rate: this.state === 'transferring' ? this.speed.rate() : 0, files: this.files, error: this.error, pausedByPeer: this.pausedByPeer,
      peak: this.peak, samples: [...this.samples.values], rtt: this.rtt, chunk: this.chunkNow,
    };
  }
  protected sample() {
    const now = performance.now();
    const r = this.speed.rate();
    if (r > this.peak) this.peak = r;
    if (now - this.lastSample >= 500) {
      this.lastSample = now;
      this.samples.push(r);
    }
  }
  /** Measure the data-channel round trip. The answer arrives in `rtt` and through onProgress. */
  pingPeer() {
    this.sendMsg({ t: 'ping', n: ++this.pingN, ts: performance.now() });
  }
  /** Send a short text message (links, snippets) over the direct channel. Returns false when it was not sent. */
  sendText(text: string): boolean {
    if (!text || text.length > MAX_TEXT_CHARS || this.ch.readyState !== 'open') return false;
    this.sendMsg({ t: 'text', id: newId(), text });
    return true;
  }
  sendHello(name: string) {
    this.sendMsg({ t: 'hello', v: PROTOCOL_VERSION, name });
  }
  /** Handles messages that do not depend on transfer state. Returns true when handled. */
  protected common(m: Msg): boolean {
    switch (m.t) {
      case 'hello':
        this.onHello?.(m.name);
        return false; // the receiver still checks the version
      case 'ping':
        this.sendMsg({ t: 'pong', n: m.n, ts: m.ts });
        return true;
      case 'pong':
        this.rtt = Math.max(0, Math.round(performance.now() - m.ts));
        this.emit();
        return true;
      case 'text':
        if (++this.textIn <= 50) this.onText?.(m.text);
        return true;
      default:
        return false;
    }
  }
  protected emit() {
    this.onProgress?.(this.snapshot());
  }
  protected isFinal() {
    return ['completed', 'rejected', 'cancelled', 'failed'].includes(this.state);
  }
  protected setState(s: TransferState, error?: string) {
    if (this.isFinal()) return;
    this.state = s;
    if (error) this.error = error;
    this.emit();
  }
  protected sendMsg(m: Msg) {
    if (this.ch.readyState === 'open') this.ch.send(JSON.stringify(m));
  }
}

/* ------------------------------------------------------------------ sender */

export class Sender extends Base {
  private cancelled = false;
  private localPaused = false;
  private wake: (() => void) | null = null;
  private results = new Map<number, { ok: boolean; reason?: string }>();
  private finished: (() => void) | null = null;
  private sent = 0;
  readonly id = newId();
  private chunk: number;
  private highWater: number;
  private cap = Infinity;
  private limiter: RateLimiter | null = null;
  private tuner: ChunkTuner | null = null;
  private readAhead: boolean;
  private lastTick = 0;
  private maxMsg = Infinity;

  constructor(ch: Channel, private items: SendItem[], o: number | SenderOptions = DEFAULT_CHUNK) {
    super(ch, 'awaiting-approval');
    const opt: SenderOptions = typeof o === 'number' ? { chunk: o } : o;
    if (opt.maxMessageSize && opt.maxMessageSize > 0) this.maxMsg = Math.max(1024, opt.maxMessageSize);
    this.chunk = Math.min(opt.chunk ?? DEFAULT_CHUNK, this.maxMsg);
    this.highWater = opt.highWater ?? HIGH_WATER;
    this.readAhead = opt.readAhead !== false;
    if (opt.rateLimit && opt.rateLimit > 0) this.limiter = new RateLimiter(opt.rateLimit);
    else if (opt.adaptive) {
      this.tuner = new ChunkTuner(this.chunk);
      if (Number.isFinite(this.maxMsg)) this.tuner.setCeiling(this.maxMsg);
    }
    this.chunkNow = this.chunk;
    this.files = items.map((it, i) => ({
      meta: { id: i, name: it.path[it.path.length - 1], path: it.path, size: it.file.size, type: it.file.type || 'application/octet-stream' },
      bytes: 0,
      status: 'queued' as const,
    }));
    this.total = items.reduce((a, b) => a + b.file.size, 0);
    ch.onmessage = (ev) => this.onMessage(ev.data);
    ch.onclose = () => this.onClosed();
    this.ch.bufferedAmountLowThreshold = this.highWater / 2;
    this.ch.onbufferedamountlow = () => this.poke();
  }

  private applyHighWater(v: number) {
    this.highWater = Math.max(64 * 1024, Math.min(v, this.cap));
    this.ch.bufferedAmountLowThreshold = this.highWater / 2;
    this.poke();
  }
  /** Used by the multi-receiver hub: caps this sender's in-flight bytes so slow receivers cannot exhaust memory. */
  setHighWaterCap(cap: number) {
    this.cap = cap;
    this.applyHighWater(this.highWater);
  }
  /** Change (or remove, with 0) the bandwidth limit while sending. */
  setRateLimit(bytesPerSec: number) {
    if (bytesPerSec > 0) {
      if (this.limiter) this.limiter.setRate(bytesPerSec);
      else this.limiter = new RateLimiter(bytesPerSec);
      this.tuner = null;
    } else this.limiter = null;
  }
  /** Send one message; if the channel refuses it as too large, remember the lower limit and send it in smaller pieces. */
  private sendBuf(buf: ArrayBuffer): void {
    try {
      this.ch.send(buf);
    } catch (e) {
      if (buf.byteLength <= 16 * 1024) throw e;
      const half = Math.max(16 * 1024, buf.byteLength >> 1);
      this.maxMsg = Math.min(this.maxMsg, half);
      this.chunk = Math.min(this.chunk, this.maxMsg);
      this.chunkNow = this.chunk;
      this.tuner?.setCeiling(this.maxMsg);
      for (let o = 0; o < buf.byteLength; o += half) this.sendBuf(buf.slice(o, Math.min(o + half, buf.byteLength)));
    }
  }
  get inFlightLimit() {
    return this.highWater;
  }

  /** Send the offer and wait for the receiver's decision. Resolves with the final state. */
  start(): Promise<TransferState> {
    const done = new Promise<TransferState>((res) => {
      this.finished = () => res(this.state);
    });
    this.sendMsg({ t: 'offer', id: this.id, chunk: this.chunk, files: this.files.map((f) => f.meta), total: this.total });
    this.emit();
    return done;
  }

  pause() {
    if (this.state !== 'transferring') return;
    this.localPaused = true;
    this.setState('paused');
  }
  resume() {
    if (this.state !== 'paused') return;
    this.localPaused = false;
    this.setState('transferring');
    this.poke();
  }
  cancel() {
    if (this.isFinal()) return;
    this.cancelled = true;
    this.sendMsg({ t: 'cancel' });
    this.finish('cancelled');
  }

  private poke() {
    const w = this.wake;
    this.wake = null;
    w?.();
  }
  private finish(s: TransferState, error?: string) {
    this.setState(s, error);
    this.poke();
    this.finished?.();
  }
  private onClosed() {
    if (!this.isFinal()) this.finish('failed', 'The connection closed before the transfer finished.');
  }

  private onMessage(data: unknown) {
    if (typeof data !== 'string') return;
    let m: Msg;
    try {
      m = parseMsg(data);
    } catch {
      return; // ignore garbage from the peer
    }
    if (this.common(m)) return;
    switch (m.t) {
      case 'accept':
        if (this.state === 'awaiting-approval') {
          this.setState('transferring');
          void this.run().catch((e) => {
            if (!this.isFinal()) {
              this.sendMsg({ t: 'cancel', reason: 'Sender error' });
              this.finish('failed', e instanceof Error ? e.message : 'Unexpected error while sending.');
            }
          });
        }
        break;
      case 'reject':
        if (this.state === 'awaiting-approval') this.finish('rejected', m.reason ?? 'The receiver declined the transfer.');
        break;
      case 'cancel':
        this.cancelled = true;
        this.finish('cancelled', m.reason ?? 'The receiver cancelled the transfer.');
        break;
      case 'pause':
        if (this.state === 'transferring') {
          this.pausedByPeer = true;
          this.setState('paused');
        }
        break;
      case 'resume':
        if (this.state === 'paused' && this.pausedByPeer) {
          this.pausedByPeer = false;
          if (!this.localPaused) this.setState('transferring');
          this.poke();
        }
        break;
      case 'file-result':
        this.results.set(m.id, { ok: m.ok, reason: m.reason });
        if (this.files[m.id]) {
          this.files[m.id].status = m.ok ? 'done' : 'failed';
          this.files[m.id].error = m.reason;
        }
        this.emit();
        this.checkAllResults();
        break;
    }
  }

  private checkAllResults() {
    if (this.state !== 'transferring' && this.state !== 'paused') return;
    if (this.results.size < this.files.length) return;
    const bad = [...this.results.values()].find((r) => !r.ok);
    if (bad) this.finish('failed', bad.reason ?? 'A file failed verification on the receiver.');
    else {
      this.bytes = this.total;
      this.finish('completed');
    }
  }

  private async waitWhilePaused() {
    while ((this.localPaused || this.pausedByPeer) && !this.cancelled && !this.isFinal()) {
      await new Promise<void>((r) => (this.wake = r));
    }
  }
  private async drain() {
    while (this.ch.bufferedAmount > this.highWater && !this.cancelled && !this.isFinal() && this.ch.readyState === 'open') {
      await new Promise<void>((r) => (this.wake = r));
    }
  }
  private delivered() {
    return Math.max(0, this.sent - this.ch.bufferedAmount);
  }

  private async run() {
    this.lastTick = performance.now();
    for (let i = 0; i < this.items.length; i++) {
      const { file } = this.items[i];
      const fp = this.files[i];
      fp.status = 'active';
      this.sendMsg({ t: 'file-start', id: i });
      const hash = sha256.create();
      let pos = 0;
      // Slices are read ahead (at most one in addition to the one being sent) so disk reads overlap network sends.
      const start = (): { len: number; data: Promise<ArrayBuffer> } | null => {
        if (pos >= file.size) return null;
        const len = Math.min(this.chunk, file.size - pos);
        const data = file.slice(pos, pos + len).arrayBuffer();
        pos += len;
        return { len, data };
      };
      let cur = start();
      while (cur) {
        const nxt = this.readAhead ? start() : null;
        await this.waitWhilePaused();
        await this.drain();
        if (this.cancelled || this.isFinal()) return;
        await this.limiter?.take(cur.len);
        const buf = await cur.data;
        hash.update(new Uint8Array(buf));
        this.sendBuf(buf);
        this.sent += buf.byteLength;
        fp.bytes += buf.byteLength;
        this.bytes = this.delivered();
        this.speed.add(this.bytes);
        this.sample();
        if (this.tuner) {
          const now = performance.now();
          const cfg = this.tuner.observe(buf.byteLength, now - this.lastTick);
          this.lastTick = now;
          if (cfg) {
            this.chunk = Math.min(cfg.chunk, this.maxMsg);
            this.chunkNow = this.chunk;
            this.applyHighWater(cfg.highWater);
          }
        }
        this.emit();
        cur = nxt ?? start();
      }
      fp.sha256 = toHex(hash.digest());
      fp.status = 'verifying';
      this.sendMsg({ t: 'file-end', id: i, sha256: fp.sha256 });
    }
    this.sendMsg({ t: 'done' });
    this.checkAllResults();
  }
}

/* ---------------------------------------------------------------- receiver */

export interface IncomingOffer {
  id: string;
  files: FileMeta[];
  total: number;
  chunk: number;
}

export class Receiver extends Base {
  onOffer: ((o: IncomingOffer) => void) | null = null;
  offer: IncomingOffer | null = null;
  private sink: Sink | null = null;
  private writer: FileWriter | null = null;
  private hash = sha256.create();
  private cur = -1;
  private curBytes = 0;
  private queue: Promise<void> = Promise.resolve();
  private queued = 0;
  private sentPause = false;
  private lastActivity = Date.now();
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private localPaused = false;
  /** Called when a file has been verified and saved. */
  onFileSaved: ((meta: FileMeta, savedName: string) => void) | null = null;
  /** Called when the whole transfer reaches a final state. */
  onFinal: ((p: Progress) => void) | null = null;

  constructor(ch: Channel, private opts: { maxTotal?: number } = {}) {
    super(ch, 'awaiting-approval');
    ch.onmessage = (ev) => this.enqueue(ev.data);
    ch.onclose = () => this.onClosed();
  }

  /** Accept the pending offer. `sink` must already be chosen by the user (needed for file pickers). */
  accept(sink: Sink) {
    if (!this.offer || this.state !== 'awaiting-approval') return;
    if (this.offer.total > sink.maxBytes) {
      this.reject('Not enough room to hold this transfer in the browser.');
      return;
    }
    this.sink = sink;
    this.setState('transferring');
    this.lastActivity = Date.now();
    this.watchdog = setInterval(() => {
      if ((this.state === 'transferring') && Date.now() - this.lastActivity > STALL_MS) {
        this.fail('The connection stalled. No data arrived for 30 seconds.');
      }
    }, 5000);
    this.sendMsg({ t: 'accept' });
  }
  reject(reason?: string) {
    if (this.state !== 'awaiting-approval') return;
    this.sendMsg({ t: 'reject', reason });
    this.finalize('rejected', reason ?? 'You declined the transfer.');
  }
  cancel() {
    if (this.isFinal()) return;
    this.sendMsg({ t: 'cancel' });
    void this.discardCurrent();
    this.finalize('cancelled', 'You cancelled the transfer.');
  }
  pause() {
    if (this.state !== 'transferring') return;
    this.localPaused = true;
    this.sendMsg({ t: 'pause' });
    this.setState('paused');
  }
  resume() {
    if (this.state !== 'paused' || !this.localPaused) return;
    this.localPaused = false;
    this.sendMsg({ t: 'resume' });
    this.setState('transferring');
  }

  private finalize(s: TransferState, error?: string) {
    this.setState(s, error);
    if (this.watchdog) clearInterval(this.watchdog);
    this.watchdog = null;
    this.onFinal?.(this.snapshot());
  }
  private fail(reason: string) {
    if (this.isFinal()) return;
    this.sendMsg({ t: 'cancel', reason });
    void this.discardCurrent();
    this.finalize('failed', reason);
  }
  private onClosed() {
    // Before any offer there is nothing to fail; keep whatever result is already on screen.
    if (!this.offer) return;
    if (!this.isFinal()) {
      void this.discardCurrent();
      this.finalize('failed', 'The connection closed before the transfer finished.');
    }
  }
  private async discardCurrent() {
    const w = this.writer;
    this.writer = null;
    this.cur = -1;
    if (w) await w.abort().catch(() => {});
  }

  private enqueue(data: unknown) {
    const size = typeof data === 'string' ? 0 : (data as ArrayBuffer).byteLength ?? 0;
    this.queued += size;
    if (!this.sentPause && this.queued > RECEIVER_QUEUE_PAUSE && this.state === 'transferring' && !this.localPaused) {
      this.sentPause = true;
      this.sendMsg({ t: 'pause' });
    }
    this.queue = this.queue.then(() => this.handle(data)).catch((e) => this.fail(e instanceof Error ? e.message : 'Unexpected error'))
      .finally(() => {
        this.queued -= size;
        if (this.sentPause && this.queued < RECEIVER_QUEUE_RESUME) {
          this.sentPause = false;
          if (!this.localPaused) this.sendMsg({ t: 'resume' });
        }
      });
  }

  private async handle(data: unknown) {
    if (this.isFinal()) return;
    this.lastActivity = Date.now();
    if (typeof data === 'string') return this.handleControl(data);
    if (!(data instanceof ArrayBuffer)) return;
    if (this.state !== 'transferring' && this.state !== 'paused') return this.fail('Unexpected data before approval.');
    if (this.cur < 0 || !this.writer || !this.offer) return this.fail('Unexpected data from the sender.');
    const meta = this.offer.files[this.cur];
    if (this.curBytes + data.byteLength > meta.size) return this.fail('The sender sent more data than it announced.');
    const chunk = new Uint8Array(data);
    this.hash.update(chunk);
    await this.writer.write(chunk);
    this.curBytes += chunk.byteLength;
    this.bytes += chunk.byteLength;
    this.files[this.cur].bytes = this.curBytes;
    this.speed.add(this.bytes);
    this.sample();
    this.emit();
  }

  private async handleControl(raw: string) {
    let m: Msg;
    try {
      m = parseMsg(raw, { maxTotal: this.opts.maxTotal });
    } catch (e) {
      if (m_isOffer(raw) && e instanceof ProtocolError) {
        this.sendMsg({ t: 'reject', reason: e.message });
        return;
      }
      return;
    }
    if (this.common(m)) return;
    switch (m.t) {
      case 'hello':
        if (m.v !== PROTOCOL_VERSION) this.fail('The other device runs an incompatible FlashDrop version.');
        return;
      case 'offer':
        if (this.offer) {
          this.sendMsg({ t: 'reject', reason: 'A transfer is already in progress.' });
          return;
        }
        this.offer = { id: m.id, files: m.files, total: m.total, chunk: m.chunk };
        this.files = m.files.map((meta) => ({ meta, bytes: 0, status: 'queued' as const }));
        this.total = m.total;
        this.emit();
        this.onOffer?.(this.offer);
        return;
      case 'cancel':
        if (!this.offer || this.isFinal()) return; // stray cancel while idle
        await this.discardCurrent();
        this.finalize('cancelled', m.reason ?? 'The sender cancelled the transfer.');
        return;
      case 'pause':
        if (this.state === 'transferring') {
          this.pausedByPeer = true;
          this.setState('paused');
        }
        return;
      case 'resume':
        if (this.state === 'paused' && this.pausedByPeer) {
          this.pausedByPeer = false;
          this.setState('transferring');
        }
        return;
      case 'file-start': {
        if (this.state !== 'transferring' && this.state !== 'paused') return this.fail('Sender started a file before approval.');
        if (!this.offer || !this.sink || m.id !== this.cur + 1 || m.id >= this.offer.files.length || this.writer) {
          return this.fail('Files arrived out of order.');
        }
        this.cur = m.id;
        this.curBytes = 0;
        this.hash = sha256.create();
        this.files[m.id].status = 'active';
        this.writer = await this.sink.openFile(this.offer.files[m.id]);
        this.emit();
        return;
      }
      case 'file-end': {
        if (!this.writer || m.id !== this.cur || !this.offer) return this.fail('Unexpected end of file.');
        const meta = this.offer.files[m.id];
        const fp = this.files[m.id];
        fp.status = 'verifying';
        this.emit();
        const actual = toHex(this.hash.digest());
        fp.sha256 = actual;
        const w = this.writer;
        this.writer = null;
        if (this.curBytes !== meta.size || actual !== m.sha256) {
          await w.abort();
          fp.status = 'failed';
          fp.error = this.curBytes !== meta.size ? 'File size did not match.' : 'File contents failed the integrity check.';
          this.sendMsg({ t: 'file-result', id: m.id, ok: false, reason: fp.error });
          this.fail(`${meta.name}: ${fp.error}`);
          return;
        }
        const saved = await w.close();
        fp.status = 'done';
        this.sendMsg({ t: 'file-result', id: m.id, ok: true });
        this.onFileSaved?.(meta, saved);
        this.emit();
        return;
      }
      case 'done':
        if (!this.offer || this.cur !== this.offer.files.length - 1 || this.files.some((f) => f.status !== 'done')) {
          return this.fail('The sender finished before all files arrived.');
        }
        this.finalize('completed');
        return;
    }
  }
}

function m_isOffer(raw: string): boolean {
  return raw.length < 600_000 && raw.includes('"offer"');
}
