import { clearJournal, saveJournal } from '../core/send-journal';
import { SenderPairing } from '../core/pairing';
import { buildLobbyLink, type JoinInfo } from '../core/signal-link';
import { pskToBase64Url, randomPsk } from '../core/secure-channel';
import { createSharedCertificate } from '../core/rtc';
import type { LobbyApi, LobbyChannel, LobbyClaim } from '../core/lobby';
import type { SessionTicket, SignalingApi } from '../core/signaling';
import { Sender, type Progress, type SendItem, type SenderOptions } from '../core/transfer';
import { fairHighWater, maxConcurrentReceivers, Samples } from '../core/tuner';

/**
 * Multi-receiver sender. One lobby QR; every receiver is approved individually and gets its own session, its own
 * WebRTC connection, its own Sender (own progress, speed, errors). A failed receiver never stops the others.
 *
 * Fairness and memory: at most `maxConcurrent` receivers are fed at once (the rest wait their turn), and the in-flight
 * byte budget is divided between the active ones, so a slow receiver can hold only its share of sender memory.
 */

export type SlotStatus = 'requested' | 'approving' | 'pairing' | 'connected' | 'waiting-slot' | 'starting' | 'transferring' | 'paused' | 'completed' | 'failed' | 'rejected' | 'cancelled' | 'removed';
const ACTIVE: SlotStatus[] = ['starting', 'transferring', 'paused'];
const FINAL: SlotStatus[] = ['completed', 'failed', 'rejected', 'cancelled', 'removed'];

export interface Slot {
  id: string;
  name: string;
  status: SlotStatus;
  error: string;
  pairing: SenderPairing | null;
  sender: Sender | null;
  progress: Progress | null;
  startedAt: number;
  finishedAt: number;
  /** true when this receiver has been far slower than the others for a while (information only) */
  slow: boolean;
}

export interface HubDeps {
  lobbyApi: Pick<LobbyApi, 'create' | 'openSender'> & Partial<Pick<LobbyApi, 'createCode'>>;
  slotApi: (ticket: SessionTicket) => SignalingApi;
  appBase: string;
  deviceName: string;
  useStun: boolean;
  direct: boolean;
  rtc?: typeof RTCPeerConnection;
  /** default: createSharedCertificate. Tests that cannot share certificates pass verifyFingerprint: false. */
  sharedCert?: () => Promise<{ certificate?: RTCCertificate; fingerprint: string } | null>;
  verifyFingerprint?: boolean;
  maxConcurrent?: number;
  budgetBytes?: number;
  senderOptions?: (peer: { maxMessageSize: number } | null) => SenderOptions;
  connectTimeoutMs?: number;
}

export interface HubStats {
  active: number;
  waiting: number;
  completed: number;
  failed: number;
  /** combined rate of all receivers, bytes per second */
  rate: number;
  peak: number;
  bytes: number;
  total: number;
  samples: number[];
}

const mono = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

export class SenderHub {
  phase: 'creating' | 'open' | 'failed' | 'closed' = 'creating';
  error = '';
  link = '';
  fingerprint = '';
  slots: Slot[] = [];
  maxReceivers = 8;
  readonly maxConcurrent: number;
  onChange: (() => void) | null = null;

  private lobby: LobbyChannel | null = null;
  private deadline = 0;
  private cert: RTCCertificate | undefined;
  private peak = 0;
  private agg = new Samples(120);
  private lastAgg = 0;
  private slowSince = new Map<string, number>();
  /** End-to-end key for this lobby; it travels only in the QR link's fragment. */
  private psk = randomPsk();

  constructor(private deps: HubDeps, readonly items: SendItem[]) {
    this.maxConcurrent = deps.maxConcurrent ?? maxConcurrentReceivers(typeof navigator !== 'undefined' ? navigator.hardwareConcurrency : undefined, typeof navigator !== 'undefined' ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined);
  }

  remainingMs() {
    return this.deadline ? Math.max(0, this.deadline - mono()) : 0;
  }
  private emit() {
    this.onChange?.();
  }

  async start(): Promise<void> {
    try {
      const shared = await (this.deps.sharedCert ?? (() => createSharedCertificate(this.deps.rtc)))();
      if (!shared) throw new Error('This browser cannot share one secure certificate between receivers, so multiple receivers are not available here. Use Chrome, Edge or Firefox, or send to one device at a time.');
      this.cert = shared.certificate;
      this.fingerprint = shared.fingerprint;
      const t = await this.deps.lobbyApi.create();
      this.maxReceivers = t.max;
      const ch = await this.deps.lobbyApi.openSender(t.id, t.senderToken);
      this.lobby = ch;
      this.deadline = mono() + ch.remainingMs;
      ch.onClaim = (c) => this.onClaim(c);
      ch.onGone = (id) => this.mark(id, 'removed', 'The receiver left before being approved.');
      ch.onSlot = (id, ticket) => this.onSlot(id, ticket);
      ch.onClose = (e) => {
        if (this.phase === 'open') {
          this.phase = 'closed';
          if (e) this.error = 'The join link stopped accepting new receivers. Receivers already connected keep going.';
          this.emit();
        }
      };
      const info: JoinInfo = { id: t.id, token: t.joinToken, fp: shared.fingerprint, psk: pskToBase64Url(this.psk), ...(this.deps.direct ? { direct: true } : {}) };
      this.link = buildLobbyLink(this.deps.appBase, info);
      this.phase = 'open';
      this.emit();
    } catch (e) {
      this.phase = 'failed';
      this.error = e instanceof Error ? e.message : 'Could not open the lobby.';
      this.emit();
    }
  }

  /* ------------------------------------------------------------ join requests */

  /** Six-digit-only pairing remains disabled until a vetted PAKE is integrated. */
  async pairingCode(): Promise<{ code: string; ttlMs: number; keyCheck: string }> {
    throw new Error('Six-digit pairing is disabled until audited PAKE authentication is available. Use the QR link instead.');
  }

  private slot(id: string) {
    return this.slots.find((s) => s.id === id);
  }
  private onClaim(c: LobbyClaim) {
    if (this.slot(c.claimId)) return;
    this.slots.push({ id: c.claimId, name: c.name, status: 'requested', error: '', pairing: null, sender: null, progress: null, startedAt: 0, finishedAt: 0, slow: false });
    this.emit();
  }
  private mark(id: string, status: SlotStatus, error = '') {
    const s = this.slot(id);
    if (!s || FINAL.includes(s.status)) return;
    s.status = status;
    if (error) s.error = error;
    if (FINAL.includes(status)) {
      s.finishedAt = Date.now();
      this.slowSince.delete(id);
    }
    this.rebalance();
    this.pump();
    this.emit();
  }

  approve(id: string) {
    const s = this.slot(id);
    if (!s || s.status !== 'requested') return;
    s.status = 'approving';
    this.lobby?.approve(id);
    this.emit();
  }
  reject(id: string) {
    const s = this.slot(id);
    if (!s || s.status !== 'requested') return;
    this.lobby?.reject(id);
    this.mark(id, 'rejected', 'You declined this device.');
  }

  private onSlot(id: string, ticket: SessionTicket) {
    const s = this.slot(id);
    if (!s || s.status !== 'approving') return;
    s.status = 'pairing';
    const pairing = new SenderPairing({
      api: this.deps.slotApi(ticket),
      appBase: this.deps.appBase,
      deviceName: this.deps.deviceName,
      files: this.items.map((i) => ({ path: i.path, size: i.file.size, type: i.file.type })),
      useStun: this.deps.useStun,
      directOnly: this.deps.direct,
      certificates: this.cert ? [this.cert] : undefined,
      e2ePsk: this.psk,
      rtc: this.deps.rtc,
      connectTimeoutMs: this.deps.connectTimeoutMs,
    });
    s.pairing = pairing;
    pairing.onChange = () => {
      const ph = pairing.phase;
      if (FINAL.includes(s.status)) return;
      if (ph === 'failed') this.mark(id, 'failed', pairing.error || 'The connection failed.');
      else if (ph === 'rejected') this.mark(id, 'rejected', pairing.error);
      else if (ph === 'closed') this.mark(id, 'removed');
      else {
        if (ph === 'waiting' && this.deps.verifyFingerprint !== false && pairing.link && !pairing.link.includes(`.${this.fingerprint}`)) {
          return this.mark(id, 'failed', 'This browser could not use the shared secure certificate for this receiver.');
        }
        if (s.status === 'pairing' && ph === 'connected') s.status = 'connected';
        this.emit();
      }
    };
    pairing.onConnected = (ch) => {
      if (FINAL.includes(s.status)) return;
      s.status = 'connected';
      s.sender = new Sender(ch, this.items, this.deps.senderOptions?.(pairing.peer) ?? (pairing.peer ? { maxMessageSize: pairing.peer.maxMessageSize } : {}));
      saveJournal(this.items);
      this.pump();
      this.emit();
    };
    void pairing.start();
    this.emit();
  }

  /* ------------------------------------------------------------ scheduling */

  private activeCount() {
    return this.slots.filter((s) => ACTIVE.includes(s.status)).length;
  }

  /** Start connected receivers while there is capacity; the rest wait their turn in arrival order. */
  private pump() {
    for (const s of this.slots) {
      if (!s.sender || (s.status !== 'connected' && s.status !== 'waiting-slot')) continue;
      if (this.activeCount() >= this.maxConcurrent) {
        s.status = 'waiting-slot';
        continue;
      }
      this.begin(s);
    }
    this.rebalance();
  }

  private begin(s: Slot) {
    const sender = s.sender!;
    s.status = 'starting';
    s.startedAt = Date.now();
    s.progress = sender.snapshot();
    sender.onProgress = (p) => {
      s.progress = p;
      if (p.state === 'transferring' && s.status !== 'transferring') s.status = 'transferring';
      else if (p.state === 'paused') s.status = 'paused';
      this.emit();
    };
    void sender.start().then((end) => {
      s.progress = sender.snapshot();
      const map = { completed: 'completed', failed: 'failed', cancelled: 'cancelled', rejected: 'rejected' } as const;
      const next = (map as Record<string, SlotStatus>)[end] ?? 'failed';
      this.mark(s.id, next, s.progress.error ?? '');
      // Keep the journal while any receiver could still need these files again.
      if (next === 'completed' && this.slots.every((x) => ['completed', 'rejected', 'removed'].includes(x.status))) clearJournal();
      s.pairing?.releaseSignaling();
    });
  }

  private rebalance() {
    const act = this.slots.filter((s) => ACTIVE.includes(s.status) && s.sender);
    const cap = fairHighWater(this.deps.budgetBytes ?? 32 * 1024 * 1024, act.length);
    for (const s of act) s.sender!.setHighWaterCap(cap);
  }

  /* ------------------------------------------------------------ per-receiver control */

  pause(id: string) {
    this.slot(id)?.sender?.pause();
  }
  resume(id: string) {
    this.slot(id)?.sender?.resume();
  }
  /** Cancel one receiver. Everyone else is unaffected. */
  remove(id: string) {
    const s = this.slot(id);
    if (!s) return;
    if (s.status === 'requested') return this.reject(id);
    s.sender?.cancel();
    s.pairing?.close();
    this.mark(id, s.status === 'completed' ? 'completed' : 'removed', 'Removed by you.');
  }

  /* ------------------------------------------------------------ aggregate */

  /** Call about once per second (the UI tick). Updates the aggregate speed graph and slow-receiver flags. */
  tick(): HubStats {
    const st = this.stats();
    this.peak = Math.max(this.peak, st.rate);
    if (mono() - this.lastAgg >= 500) {
      this.lastAgg = mono();
      this.agg.push(st.rate);
    }
    const rates = this.slots.filter((s) => s.status === 'transferring').map((s) => s.progress?.rate ?? 0).sort((a, b) => a - b);
    const median = rates.length ? rates[Math.floor(rates.length / 2)] : 0;
    for (const s of this.slots) {
      const slow = s.status === 'transferring' && rates.length > 1 && (s.progress?.rate ?? 0) < median * 0.25;
      if (slow) {
        const since = this.slowSince.get(s.id) ?? mono();
        this.slowSince.set(s.id, since);
        s.slow = mono() - since > 10_000;
      } else {
        this.slowSince.delete(s.id);
        s.slow = false;
      }
    }
    return { ...st, peak: this.peak, samples: [...this.agg.values] };
  }

  stats(): HubStats {
    let rate = 0, bytes = 0, total = 0, completed = 0, failed = 0;
    for (const s of this.slots) {
      if (s.status === 'completed') completed++;
      if (s.status === 'failed') failed++;
      if (s.progress) {
        bytes += s.status === 'completed' ? s.progress.total : s.progress.bytes;
        total += s.progress.total;
        if (s.status === 'transferring') rate += s.progress.rate;
      }
    }
    return { active: this.activeCount(), waiting: this.slots.filter((s) => s.status === 'waiting-slot').length, completed, failed, rate, peak: this.peak, bytes, total, samples: [...this.agg.values] };
  }

  /** Close the lobby and cancel everything. */
  close() {
    this.phase = 'closed';
    this.lobby?.close();
    for (const s of this.slots) {
      s.sender?.cancel();
      s.pairing?.close();
    }
    this.emit();
  }
  /** Stop accepting new receivers but let current transfers finish. */
  closeLobby() {
    this.lobby?.close();
    if (this.phase === 'open') this.phase = 'closed';
    this.emit();
  }
}
