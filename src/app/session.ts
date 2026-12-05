import type { Channel } from '../core/protocol';
import { Receiver, Sender, type IncomingOffer, type Progress, type SendItem } from '../core/transfer';
import type { ReceivedFile, Sink } from '../core/sink';
import { addHistory, loadSettings, saveSettings, type HistoryEntry, type Settings } from '../core/store';
import { signalingConfig } from '../core/config';
import { matchesApproved, ReceiverPairing, SenderPairing, type ReceiverManifest } from '../core/pairing';
import { WsSignaling } from '../core/signaling';
import { appBaseUrl, type JoinInfo } from '../core/signal-link';

export type Role = 'send' | 'receive';

export interface Session {
  role: Role;
  /** the one-scan pairing: sender creates the QR, receiver joins it */
  pairing: SenderPairing | ReceiverPairing;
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
}

export const peerLabel = (s: Session): string =>
  (s.role === 'send' ? (s.pairing as SenderPairing).peerName : (s.pairing as ReceiverPairing).senderName) || 'the other device';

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

export const state: { settings: Settings; session: Session | null; pendingJoin: JoinInfo | null; lastItems: { name: string; size: number }[] } = {
  settings: loadSettings(),
  session: null,
  pendingJoin: null,
  lastItems: [],
};

export function updateSettings(patch: Partial<Settings>) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  notify();
}

/** Test-only switch (e2e builds): force all traffic through the relay by adding ?relay=1 to the URL. */
const relayOnly = () => import.meta.env.MODE === 'e2e' && new URLSearchParams(location.search).get('relay') === '1';

function newSession(role: Role, pairing: SenderPairing | ReceiverPairing, items: SendItem[] = []): Session {
  return { role, pairing, channel: null, items, sender: null, receiver: null, incoming: null, approval: null, progress: null, startedAt: 0, saved: [], savedNames: [], recorded: false };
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
export function beginSend(items: SendItem[]): Session {
  endSession();
  const pairing = new SenderPairing({
    api: new WsSignaling(signalingConfig),
    appBase: appBaseUrl(),
    deviceName: state.settings.deviceName,
    files: items.map((i) => ({ path: i.path, size: i.file.size, type: i.file.type })),
    useStun: state.settings.useStun,
    relayOnly: relayOnly(),
  });
  const s = newSession('send', pairing, items);
  state.session = s;
  state.lastItems = items.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
  bindPairing(s);
  notify();
  void pairing.start();
  return s;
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

function startSending(s: Session) {
  if (!s.channel) return;
  const sender = new Sender(s.channel, s.items, state.settings.chunkKiB * 1024);
  s.sender = sender;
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
  });
  const s = newSession('receive', pairing);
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
        r.accept(ap.sink); // the user already approved exactly these files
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

export function acceptIncoming(sink: Sink) {
  const s = state.session;
  if (!s?.receiver || !s.incoming) return;
  s.receiver.onFileSaved = (_m, name) => {
    s.savedNames.push(name);
    notify();
  };
  s.startedAt = Date.now();
  s.receiver.accept(sink);
}

export function declineIncoming() {
  state.session?.receiver?.reject();
}

/* ----------------------------------------------------------------- history */

function record(s: Session, direction: 'sent' | 'received') {
  const p = s.progress;
  if (!p || s.recorded || !['completed', 'rejected', 'cancelled', 'failed'].includes(p.state)) return;
  if (!p.files.length) return;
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
    avgRate: p.state === 'completed' && dur > 0 ? Math.round((p.total / dur) * 1000) : undefined,
  };
  addHistory(entry, state.settings.historyDays);
}
