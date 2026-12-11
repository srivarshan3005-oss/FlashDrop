import { sha256 } from '@noble/hashes/sha2.js';
import { DEFAULT_CHUNK, MAX_RESUME_ENTRIES, MAX_TEXT_CHARS, parseMsg, PROTOCOL_VERSION, ProtocolError, type Channel, type FileMeta, type Msg, type ResumeOffer } from './protocol';
import type { FileWriter, ResumeCandidate, Sink } from './sink';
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
  /** bytes of this transfer that were already stored from an earlier session (counted in `bytes`, not in speed) */
  resumed?: number;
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
/** The receiver reports committed bytes at least this often. */
export const ACK_EVERY = 512 * 1024;
/**
 * Most bytes a sender keeps unacknowledged (sent but not yet committed to storage by the receiver). It stays below
 * RECEIVER_QUEUE_PAUSE so a current sender never trips the receiver's emergency pause (which causes stop-and-go).
 */
export const ACK_WINDOW = 6 * 1024 * 1024;
/** Progress callbacks on the data path are limited to this rate; state changes still emit immediately. */
const EMIT_MS = 100;
/** Stored data is verified in blocks of this size so memory stays bounded and the event loop keeps breathing. */
const VERIFY_BLOCK = 1024 * 1024;
const RECEIVER_QUEUE_PAUSE = 8 * 1024 * 1024;
const RECEIVER_QUEUE_RESUME = 2 * 1024 * 1024;
/** A peer that keeps sending long after being asked to pause is not honouring flow control; stop before memory runs out. */
export const RECEIVER_QUEUE_HARD = 32 * 1024 * 1024;
const STALL_MS = 30_000;

const newId = () => toHex(crypto.getRandomValues(new Uint8Array(8)));

abstract class Base {
  protected speed = new SpeedMeter();
  protected files: FileProgress[] = [];
  protected state: TransferState;
  protected total = 0;
  protected bytes = 0;
  protected resumed = 0;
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
      state: this.state, bytes: this.bytes, resumed: this.resumed, total: this.total, rate: this.state === 'transferring' ? this.speed.rate() : 0, files: this.files, error: this.error, pausedByPeer: this.pausedByPeer,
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
  private lastEmit = 0;
  protected emit() {
    this.lastEmit = performance.now();
    this.onProgress?.(this.snapshot());
  }
  /** Data-path progress: at most one callback per EMIT_MS, so large transfers do not spend CPU on UI updates. */
  protected emitSoon() {
    if (performance.now() - this.lastEmit >= EMIT_MS) this.emit();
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
  private acked = 0;
  private ackSeen = false;
  private curIdx = 0;
  private curBase = 0;
  private resumeOffer?: ResumeOffer[];
  private plan = new Map<number, { offset: number; hasher: ReturnType<typeof sha256.create> }>();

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
          this.resumeOffer = m.resume;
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
      case 'ack': {
        this.ackSeen = true;
        const b = Math.min(m.bytes, this.sent); // never trust more than was actually sent
        if (b > this.acked) {
          this.acked = b;
          this.refreshBytes();
          this.emitSoon();
          this.poke();
        }
        break;
      }
      case 'file-result':
        // A result for a file that is not in this offer is hostile or buggy: it must neither count toward completion
        // nor grow this map (ids are attacker-chosen integers).
        if (!this.files[m.id]) break;
        this.results.set(m.id, { ok: m.ok, reason: m.reason });
        this.files[m.id].status = m.ok ? 'done' : 'failed';
        this.files[m.id].error = m.reason;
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
  /** Wait while too many bytes are unacknowledged. Only active once the receiver has shown it sends acks. */
  private async awaitWindow() {
    while (this.ackSeen && this.sent - this.acked >= ACK_WINDOW && !this.cancelled && !this.isFinal() && this.ch.readyState === 'open') {
      await new Promise<void>((r) => (this.wake = r));
    }
  }
  /** Bytes the receiver has not yet acknowledged (0 means everything sent is committed). */
  get unacked() {
    return this.sent - this.acked;
  }
  private delivered() {
    return Math.max(0, this.sent - this.ch.bufferedAmount);
  }
  /** Progress is the receiver's committed bytes when it reports them; otherwise bytes that left the send buffer. */
  private refreshBytes() {
    this.bytes = this.ackSeen ? this.acked : this.delivered();
    const fp = this.files[this.curIdx];
    if (fp && this.ackSeen) fp.bytes = Math.max(0, Math.min(fp.meta.size, this.bytes - this.curBase));
    this.speed.add(this.bytes);
    this.sample();
  }

  /**
   * The receiver offered stored bytes. Hash the same range of our own file and keep only offsets whose SHA-256 matches, so
   * a corrupted, truncated or different stored copy is never continued. Always answers with a plan (possibly empty).
   */
  private async planResume() {
    const entries = this.resumeOffer;
    if (!entries?.length) return;
    const agreed: { id: number; offset: number }[] = [];
    const keepAlive = setInterval(() => this.sendMsg({ t: 'working' }), 2000);
    try {
      for (const e of entries) {
        const item = this.items[e.id];
        if (!item || e.offset <= 0 || e.offset > item.file.size) continue;
        const hasher = sha256.create();
        for (let pos = 0; pos < e.offset; pos += VERIFY_BLOCK) {
          if (this.cancelled || this.isFinal()) return;
          hasher.update(new Uint8Array(await item.file.slice(pos, Math.min(e.offset, pos + VERIFY_BLOCK)).arrayBuffer()));
        }
        if (toHex(hasher.clone().digest()) === e.sha256) {
          this.plan.set(e.id, { offset: e.offset, hasher });
          agreed.push({ id: e.id, offset: e.offset });
        }
      }
    } finally {
      clearInterval(keepAlive);
    }
    this.sendMsg({ t: 'resume-plan', files: agreed });
  }

  private async run() {
    this.lastTick = performance.now();
    try {
      await this.planResume();
    } catch {
      // A file we cannot read back to verify is simply sent from the start.
      this.plan.clear();
      if (this.resumeOffer?.length) this.sendMsg({ t: 'resume-plan', files: [] });
    }
    if (this.cancelled || this.isFinal()) return;
    for (let i = 0; i < this.items.length; i++) {
      const { file } = this.items[i];
      const fp = this.files[i];
      this.curIdx = i;
      this.curBase = this.sent;
      const resumed = this.plan.get(i);
      const skip = resumed?.offset ?? 0;
      if (skip) {
        // Already stored and verified on the receiver: counts as progress, never as speed.
        this.sent += skip;
        this.acked += skip;
        this.resumed += skip;
        this.speed.skip(skip);
        fp.bytes = skip;
      }
      fp.status = 'active';
      this.sendMsg({ t: 'file-start', id: i });
      const hash = resumed?.hasher ?? sha256.create();
      let pos = skip;
      // Slices are read ahead (at most one in addition to the one being sent) so disk reads overlap network sends.
      const start = (): { len: number; data: Promise<ArrayBuffer> } | null => {
        if (pos >= file.size) return null;
        const len = Math.min(this.chunk, file.size - pos);
        const data = file.slice(pos, pos + len).arrayBuffer();
        data.catch(() => {}); // the loop awaits it; this only prevents an unhandled rejection if we stop first
        pos += len;
        return { len, data };
      };
      let cur = start();
      while (cur) {
        const nxt = this.readAhead ? start() : null;
        await this.waitWhilePaused();
        await this.drain();
        await this.awaitWindow();
        if (this.cancelled || this.isFinal()) return;
        await this.limiter?.take(cur.len);
        const buf = await cur.data;
        hash.update(new Uint8Array(buf));
        this.sendBuf(buf);
        this.sent += buf.byteLength;
        if (!this.ackSeen) fp.bytes += buf.byteLength;
        this.refreshBytes();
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
        this.emitSoon();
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
  private lastAck = 0;
  private resumeCands = new Map<number, ResumeCandidate>();
  private plan = new Map<number, ResumeCandidate>();
  private awaitingPlan = false;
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
  accept(sink: Sink, resume: ResumeCandidate[] = []) {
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
    const offered = resume.filter((c) => this.offer!.files[c.id] && c.offset > 0 && c.offset <= this.offer!.files[c.id].size).slice(0, MAX_RESUME_ENTRIES);
    this.resumeCands = new Map(offered.map((c) => [c.id, c]));
    this.awaitingPlan = offered.length > 0;
    this.sendMsg(offered.length ? { t: 'accept', resume: offered.map((c) => ({ id: c.id, offset: c.offset, sha256: c.sha256 })) } : { t: 'accept' });
    this.sendMsg({ t: 'ack', bytes: 0 }); // tells the sender to use the acknowledgement window from the first byte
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
    void this.dropCandidates();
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
    void this.discardCurrent(true);
    this.finalize('failed', reason);
  }
  private onClosed() {
    // Before any offer there is nothing to fail; keep whatever result is already on screen.
    if (!this.offer) return;
    if (!this.isFinal()) {
      void this.discardCurrent(true);
      this.finalize('failed', 'The connection closed before the transfer finished.');
    }
  }
  private flushAck() {
    if (this.bytes === this.lastAck) return;
    this.lastAck = this.bytes;
    this.sendMsg({ t: 'ack', bytes: this.bytes });
  }
  /** `keep`: the transfer was interrupted, so store what has arrived for a later resume instead of deleting it. */
  private async discardCurrent(keep = false) {
    const w = this.writer;
    this.writer = null;
    this.cur = -1;
    if (w) await (keep && w.suspend ? w.suspend() : w.abort()).catch(() => {});
  }
  /** Delete stored copies that were offered for resuming but will not be used. */
  private async dropCandidates() {
    const ids = [...this.resumeCands.keys()].filter((id) => !this.plan.has(id));
    this.resumeCands.clear();
    this.awaitingPlan = false;
    for (const id of ids) await this.sink?.discardResume?.(id).catch(() => {});
  }
  /** The page is closing: keep what has arrived (best effort; the browser may stop the page before storage finishes). */
  suspendForUnload() {
    if (!this.isFinal()) void this.discardCurrent(true);
  }

  private enqueue(data: unknown) {
    const size = typeof data === 'string' ? data.length : (data as ArrayBuffer).byteLength ?? 0;
    this.queued += size;
    if (this.queued > RECEIVER_QUEUE_HARD && !this.isFinal()) {
      this.fail('The other device ignored the request to slow down.');
      this.queued -= size;
      return;
    }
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
    try {
      await this.writer.write(chunk);
    } catch (e) {
      return this.fail(describeStorageError(e));
    }
    if (this.curBytes + chunk.byteLength < meta.size) this.chunkNow = chunk.byteLength; // last full chunk size seen
    this.curBytes += chunk.byteLength;
    this.bytes += chunk.byteLength;
    this.files[this.cur].bytes = this.curBytes;
    this.speed.add(this.bytes);
    this.sample();
    if (this.bytes - this.lastAck >= ACK_EVERY) this.flushAck();
    this.emitSoon();
  }

  /** Opens the sink's writer; a storage failure becomes a readable failed transfer instead of a raw exception. */
  private async openWriter(id: number, resume?: { offset: number }): Promise<FileWriter | null> {
    try {
      return await this.sink!.openFile(this.offer!.files[id], resume);
    } catch (e) {
      this.fail(describeStorageError(e));
      return null;
    }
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
      case 'working':
        return; // keep-alive: receiving it already refreshed the stall timer
      case 'resume-plan': {
        if (!this.awaitingPlan || !this.sink) return;
        for (const f of m.files) {
          const c = this.resumeCands.get(f.id);
          if (!c || f.offset !== c.offset) return this.fail('The sender sent an invalid recovery plan.');
        }
        this.plan = new Map(m.files.map((f) => [f.id, this.resumeCands.get(f.id)!]));
        await this.dropCandidates();
        return;
      }
      case 'cancel':
        if (!this.offer || this.isFinal()) return; // stray cancel while idle
        await this.discardCurrent();
        await this.dropCandidates();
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
        if (this.awaitingPlan) await this.dropCandidates(); // an older sender ignores resume offers and starts files at once
        this.cur = m.id;
        this.curBytes = 0;
        this.hash = sha256.create();
        const cand = this.plan.get(m.id);
        this.files[m.id].status = 'active';
        if (cand) {
          this.hash = cand.hasher;
          this.curBytes = cand.offset;
          this.bytes += cand.offset;
          this.resumed += cand.offset;
          this.speed.skip(cand.offset);
          this.files[m.id].bytes = cand.offset;
          this.writer = await this.openWriter(m.id, { offset: cand.offset });
        } else {
          this.writer = await this.openWriter(m.id);
        }
        if (!this.writer) return;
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
        let saved: string;
        try {
          saved = await w.close();
        } catch (e) {
          fp.status = 'failed';
          fp.error = describeStorageError(e);
          this.sendMsg({ t: 'file-result', id: m.id, ok: false, reason: fp.error });
          this.fail(`${meta.name}: ${fp.error}`);
          return;
        }
        this.flushAck();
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

/** Turn a storage failure into a message the person can act on. */
export function describeStorageError(e: unknown): string {
  const name = e instanceof Error ? e.name : '';
  if (name === 'QuotaExceededError') return 'Not enough free storage on this device to save the file.';
  return `Could not save the file: ${e instanceof Error && e.message ? e.message : 'unknown storage error'}.`;
}

function m_isOffer(raw: string): boolean {
  return raw.length < 600_000 && raw.includes('"offer"');
}
