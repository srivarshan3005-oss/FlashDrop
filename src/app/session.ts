import type { Channel, FileMeta } from '../core/protocol';
import { clearJournal, saveJournal } from '../core/send-journal';
import { Receiver, Sender, type IncomingOffer, type Progress, type SendItem, type SenderOptions } from '../core/transfer';
import type { ReceivedFile, ResumeCandidate, Sink } from '../core/sink';
import { addHistory, loadSettings, saveSettings, type HistoryEntry, type Settings } from '../core/store';
import { signalingConfig } from '../core/config';
import { matchesApproved, ReceiverPairing, SenderPairing, type PairingLike, type ReceiverManifest } from '../core/pairing';
import { SignalError, WsSignaling } from '../core/signaling';
import { appBaseUrl, type JoinInfo } from '../core/signal-link';
import { LobbyApi, SlotSignaling } from '../core/lobby';
import { LocalReceiver, LocalSender } from '../core/local';
import { loadPrefs, savePrefs, type Prefs, type TransferMode } from '../core/prefs';
import { SenderHub } from './hub';

export type Role = 'send' | 'receive';

export interface Session {
  /** true while stored data for an incoming transfer is being verified */
  preparing?: boolean;
  role: Role;
  /** the one-scan pairing: sender creates the QR, receiver joins it */
  mode: TransferMode;
  pairing: PairingLike;
  channel: Channel | null;
  items: SendItem[];
  sender: Sender | null;
  receiver: Receiver | null;
  incoming: IncomingOffer | null;
  /** receiver: what the user approved on the Accept screen, consumed by the first data-channel announcement */
  approval: { manifest: ReceiverManifest; sink: Sink } | null;
  progress: Progress | null;
  startedAt: number;
  saved: ReceivedFile[];
  savedNames: string[];
  recorded: boolean;
  /** batches waiting to be sent over this connection, one after another */
  queue: SendItem[][];
  /** short text messages exchanged over the direct channel */
  messages: { from: 'me' | 'peer'; text: string; at: number }[];
  /** name the other device announced over the channel (local mode has no signaling to carry it) */
  peerName: string;
}

export const peerLabel = (s: Session): string => {
  const p = s.pairing as { peerName?: string; senderName?: string };
  return (s.role === 'send' ? p.peerName : p.senderName) || s.peerName || 'the other device';
};

type Listener = () => void;
const listeners = new Set<Listener>();
export const subscribe = (fn: Listener) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};
let scheduled = false;
export function notify() {
  if (scheduled) return;
  scheduled = true;
  const run = () => {
    if (!scheduled) return;
    scheduled = false;
    listeners.forEach((l) => l());
  };
  requestAnimationFrame(run);
  setTimeout(run, 120); // rAF does not fire in background windows; keep state and UI current

}

export interface LobbyWait {
  /** Set when the join came from a six-digit code: the key check the receiver should compare with the sender's screen. */
  phase: 'claiming' | 'waiting' | 'rejected' | 'failed';
  error: string;
  cancel: boolean;
}

export const state: {
  settings: Settings;
  prefs: Prefs;
  session: Session | null;
  hub: SenderHub | null;
  lobbyWait: LobbyWait | null;
  pendingJoin: JoinInfo | null;
  pendingLobby: JoinInfo | null;
  lastItems: { name: string; size: number }[];
  lastSend: { items: SendItem[]; mode: TransferMode; multi: boolean } | null;
} = {
  settings: loadSettings(),
  prefs: loadPrefs(),
  session: null,
  hub: null,
  lobbyWait: null,
  pendingJoin: null,
  pendingLobby: null,
  lastItems: [],
  lastSend: null,
};

export function updatePrefs(patch: Partial<Prefs>) {
  state.prefs = { ...state.prefs, ...patch };
  savePrefs(state.prefs);
  const s = state.session?.sender;
  if (s && 'rateLimitMBps' in patch) s.setRateLimit(state.prefs.rateLimitMBps * 1_000_000);
  notify();
}

/** Transfer-engine options from the user's preferences. */
export function senderOptions(peer?: { maxMessageSize: number } | null): SenderOptions {
  const p = state.prefs;
  return { ...(peer ? { maxMessageSize: peer.maxMessageSize } : {}), chunk: state.settings.chunkKiB * 1024, adaptive: p.adaptive, readAhead: p.readAhead, rateLimit: p.rateLimitMBps > 0 ? p.rateLimitMBps * 1_000_000 : 0 };
}

export function updateSettings(patch: Partial<Settings>) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  notify();
}

/** Test-only switch (e2e builds): force all traffic through the relay by adding ?relay=1 to the URL. */
const relayOnly = () => import.meta.env.MODE === 'e2e' && new URLSearchParams(location.search).get('relay') === '1';

function newSession(role: Role, pairing: PairingLike, items: SendItem[] = [], mode: TransferMode = 'online'): Session {
  return { role, mode, pairing, channel: null, items, sender: null, receiver: null, incoming: null, approval: null, progress: null, startedAt: 0, saved: [], savedNames: [], recorded: false, queue: [], messages: [], peerName: '' };
}

function bindPairing(s: Session) {
  s.pairing.onChange = () => {
    const p = s.progress;
    if (s.pairing.phase === 'failed' && p && !['completed', 'rejected', 'cancelled', 'failed'].includes(p.state)) {
      s.progress = { ...p, state: 'failed', error: s.pairing.error || 'The connection closed.' };
    }
    notify();
  };
  s.pairing.onConnected = (ch) => {
    s.channel = ch;
    if (s.role === 'receive') armReceiver(s);
    else if (s.items.length) startSending(s);
    notify();
  };
}

export function endSession() {
  endHub();
  cancelLobbyWait();
  const s = state.session;
  if (!s) return;
  s.sender?.cancel();
  s.receiver?.cancel();
  s.pairing.close();
  state.session = null;
  notify();
}

/* ------------------------------------------------------------------ sender */

/** Create the session and the single QR code. Returns immediately; progress is reported through the session. */
export function beginSend(items: SendItem[], mode: TransferMode = state.prefs.mode === 'local' ? 'online' : state.prefs.mode): Session {
  endSession();
  state.lastSend = { items, mode, multi: false };
  const pairing = new SenderPairing({
    api: new WsSignaling(signalingConfig),
    appBase: appBaseUrl(),
    deviceName: state.settings.deviceName,
    files: items.map((i) => ({ path: i.path, size: i.file.size, type: i.file.type })),
    useStun: state.settings.useStun,
    relayOnly: relayOnly(),
    directOnly: mode === 'global',
  });
  const s = newSession('send', pairing, items, mode);
  state.session = s;
  state.lastItems = items.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
  bindPairing(s);
  notify();
  void pairing.start();
  return s;
}

/** Local Transfer: no internet, no signaling. The sender shows a code and later pastes the receiver's reply code. */
export function beginLocalSend(items: SendItem[]): Session {
  endSession();
  state.lastSend = { items, mode: 'local', multi: false };
  const pairing = new LocalSender();
  const s = newSession('send', pairing, items, 'local');
  state.session = s;
  state.lastItems = items.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
  bindPairing(s);
  notify();
  void pairing.start();
  return s;
}

export function beginLocalReceive(): Session {
  endSession();
  const pairing = new LocalReceiver();
  const s = newSession('receive', pairing, [], 'local');
  state.session = s;
  bindPairing(s);
  notify();
  return s;
}

/** Re-run the last send with the same files and mode (a fresh connection). */
export function retryLast(): Session | null {
  const l = state.lastSend;
  if (!l) return null;
  if (l.multi) return (void beginLobbySend(l.items), null);
  return l.mode === 'local' ? beginLocalSend(l.items) : beginSend(l.items, l.mode);
}

/** Queue another batch behind the one in progress; it starts automatically when the current one finishes. */
export function queueBatch(items: SendItem[]) {
  const s = state.session;
  if (!s || s.role !== 'send' || !items.length) return;
  s.queue.push(items);
  notify();
}

/** Send a short message over the direct channel. */
export function sendTextMessage(text: string): boolean {
  const s = state.session;
  const t = s?.sender ?? s?.receiver;
  if (!s || !t || !text.trim()) return false;
  const ok = t.sendText(text.trim());
  if (ok) {
    s.messages.push({ from: 'me', text: text.trim(), at: Date.now() });
    notify();
  }
  return ok;
}

/** Ask the other device for a round-trip time measurement. */
export function pingPeer() {
  const s = state.session;
  (s?.sender ?? s?.receiver)?.pingPeer();
}

/** Send a new batch over an already-open connection. */
export function sendMore(items: SendItem[]) {
  const s = state.session;
  if (!s || s.role !== 'send' || !s.channel || s.pairing.phase !== 'connected') return;
  s.items = items;
  state.lastItems = items.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
  s.recorded = false;
  startSending(s);
}

function wireMessages(s: Session, t: Sender | Receiver) {
  t.onText = (text) => {
    s.messages.push({ from: 'peer', text, at: Date.now() });
    notify();
  };
  t.onHello = (name) => {
    s.peerName = name.slice(0, 60);
    notify();
  };
}

function startSending(s: Session) {
  if (!s.channel) return;
  const sender = new Sender(s.channel, s.items, senderOptions(s.pairing.peer));
  s.sender = sender;
  saveJournal(s.items);
  wireMessages(s, sender);
  if (s.mode === 'local') sender.sendHello(state.settings.deviceName);
  s.startedAt = Date.now();
  s.progress = sender.snapshot();
  sender.onProgress = (p) => {
    s.progress = p;
    notify();
  };
  void sender.start().then(() => {
    s.progress = sender.snapshot();
    record(s, 'sent');
    s.pairing.releaseSignaling();
    notify();
    // queued batches go out one after another over the same connection
    const next = s.queue.shift();
    if (next && sender.snapshot().state === 'completed' && s.channel?.readyState === 'open') {
      s.items = next;
      state.lastItems = next.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
      s.recorded = false;
      queueMicrotask(() => startSending(s));
    }
  });
}

/* ---------------------------------------------------------------- receiver */

/** The user scanned (or opened) a FlashDrop QR code. Join the session and fetch what is being offered. */
export function beginJoin(join: JoinInfo): Session {
  endSession();
  const pairing = new ReceiverPairing({
    api: new WsSignaling(signalingConfig),
    join,
    deviceName: state.settings.deviceName,
    useStun: state.settings.useStun,
    relayOnly: relayOnly(),
    directOnly: join.direct === true,
  });
  const s = newSession('receive', pairing, [], join.direct ? 'global' : 'online');
  state.session = s;
  bindPairing(s);
  notify();
  void pairing.start();
  return s;
}

/** The user pressed Accept. `sink` was chosen in the same click so browsers allow the save dialog. */
export function acceptTransfer(sink: Sink) {
  const s = state.session;
  if (!s || s.role !== 'receive') return;
  const rp = s.pairing as ReceiverPairing;
  if (!rp.manifest || rp.phase !== 'review') return;
  s.approval = { manifest: rp.manifest, sink };
  void rp.accept();
  notify();
}

export function declineTransfer() {
  const s = state.session;
  if (s?.role === 'receive') (s.pairing as ReceiverPairing).reject();
  notify();
}

function armReceiver(s: Session) {
  if (!s.channel) return;
  const r = new Receiver(s.channel);
  s.receiver = r;
  wireMessages(s, r);
  if (s.mode === 'local') r.sendHello(state.settings.deviceName);
  if (!s.progress) s.progress = r.snapshot();
  // A re-armed receiver keeps the previous result on screen until a new offer arrives.
  r.onOffer = (o) => {
    s.incoming = o;
    s.recorded = false;
    s.progress = r.snapshot();
    s.startedAt = Date.now();
    const ap = s.approval;
    if (ap) {
      s.approval = null; // an approval covers exactly one transfer
      if (matchesApproved(ap.manifest, o)) {
        r.onFileSaved = (_m, name) => {
          s.savedNames.push(name);
          notify();
        };
        void acceptWithResume(s, r, ap.sink, o.files); // the user already approved exactly these files
      } else r.reject('The files did not match what was approved.');
    }
    notify();
  };
  r.onProgress = (p) => {
    s.progress = p;
    notify();
  };
  r.onFinal = (p) => {
    s.progress = p;
    record(s, 'received');
    s.pairing.releaseSignaling();
    notify();
    // allow another transfer on the same open connection
    if (s.channel && s.channel.readyState === 'open') queueMicrotask(() => armReceiver(s));
  };
}

/** Offer any stored copy of these files to the sender (which verifies it) before accepting. */
async function acceptWithResume(s: Session, r: Receiver, sink: Sink, files: FileMeta[]) {
  let cands: ResumeCandidate[];
  s.preparing = true;
  notify();
  try {
    cands = (await sink.prepareResume?.(files)) ?? [];
  } catch {
    cands = []; // unreadable stored data: the transfer simply starts from the beginning
  }
  s.preparing = false;
  r.accept(sink, cands);
  notify();
}

/** The page is closing: let the receiving transfer keep what it has (best effort). */
export function suspendReceiving() {
  state.session?.receiver?.suspendForUnload();
}

export function acceptIncoming(sink: Sink) {
  const s = state.session;
  if (!s?.receiver || !s.incoming) return;
  s.receiver.onFileSaved = (_m, name) => {
    s.savedNames.push(name);
    notify();
  };
  s.startedAt = Date.now();
  void acceptWithResume(s, s.receiver, sink, s.incoming.files);
}

export function declineIncoming() {
  state.session?.receiver?.reject();
}

/* ----------------------------------------------------------------- history */

function record(s: Session, direction: 'sent' | 'received') {
  const p = s.progress;
  if (!p || s.recorded || !['completed', 'rejected', 'cancelled', 'failed'].includes(p.state)) return;
  if (!p.files.length) return;
  if (direction === 'sent' && p.state === 'completed') clearJournal();
  s.recorded = true;
  const dur = Date.now() - s.startedAt;
  const entry: HistoryEntry = {
    id: `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`,
    at: Date.now(),
    direction,
    status: p.state as HistoryEntry['status'],
    peer: peerLabel(s) === 'the other device' ? 'Unknown device' : peerLabel(s),
    files: p.files.map((f) => ({ name: f.meta.path.join('/'), size: f.meta.size })).slice(0, 200),
    total: p.total,
    error: p.error,
    durationMs: p.state === 'completed' ? dur : undefined,
    avgRate: p.state === 'completed' && dur > 0 ? Math.round((Math.max(0, p.total - (p.resumed ?? 0)) / dur) * 1000) : undefined,
  };
  addHistory(entry, state.settings.historyDays);
}

/* ------------------------------------------------------------ multi-receiver */

const lobbyApi = () => new LobbyApi(signalingConfig);

/** Six-digit joining stays fail-closed until an audited PAKE is integrated and protocol-bound. */
export async function joinWithPairingCode(_input: string): Promise<never> {
  throw new Error('Six-digit pairing is disabled until audited PAKE authentication is available. Scan the sender QR code instead.');
}

/** Sender: open a lobby (one QR, many receivers). */
export function beginLobbySend(items: SendItem[]): SenderHub {
  endSession();
  const direct = state.prefs.mode === 'global';
  state.lastSend = { items, mode: direct ? 'global' : 'online', multi: true };
  state.lastItems = items.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
  const hub = new SenderHub({
    lobbyApi: lobbyApi(),
    slotApi: (t) => new SlotSignaling(signalingConfig, t),
    appBase: appBaseUrl(),
    deviceName: state.settings.deviceName,
    useStun: state.settings.useStun,
    direct,
    senderOptions: (peer) => senderOptions(peer),
  }, items);
  hub.onChange = notify;
  state.hub = hub;
  notify();
  void hub.start();
  return hub;
}

export function endHub() {
  const h = state.hub;
  if (!h) return;
  state.hub = null;
  h.close();
  notify();
}

/** Receiver: the scanned QR was a lobby. Ask to join, wait for the sender's decision, then continue as a normal join. */
export function beginLobbyJoin(info: JoinInfo) {
  endSession();
  const wait: LobbyWait = { phase: 'claiming', error: '', cancel: false };
  state.lobbyWait = wait;
  notify();
  void (async () => {
    const api = lobbyApi();
    try {
      const claim = await api.claim(info.id, info.token, state.settings.deviceName);
      wait.phase = 'waiting';
      notify();
      for (let i = 0; i < 160 && !wait.cancel; i++) {
        const r = await api.poll(info.id, claim.claimId, claim.pollToken);
        if (wait.cancel) return;
        if (r.status === 'rejected') {
          wait.phase = 'rejected';
          wait.error = 'The sender declined this device.';
          return notify();
        }
        if (r.status === 'approved') {
          state.lobbyWait = null;
          return void beginJoin({ id: r.sessionId, token: r.joinToken, fp: info.fp, ...(info.direct ? { direct: true } : {}), ...(info.psk ? { psk: info.psk } : {}) });
        }
        await new Promise((res) => setTimeout(res, 1500));
      }
      if (!wait.cancel) {
        wait.phase = 'failed';
        wait.error = 'The sender did not respond in time. Ask them to approve this device and scan again.';
        notify();
      }
    } catch (e) {
      wait.phase = 'failed';
      wait.error = e instanceof SignalError || e instanceof Error ? e.message : 'Could not join.';
      notify();
    }
  })();
}

export function cancelLobbyWait() {
  if (state.lobbyWait) state.lobbyWait.cancel = true;
  state.lobbyWait = null;
}
