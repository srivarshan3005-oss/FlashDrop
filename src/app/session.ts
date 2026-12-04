import { Peer, type PeerState } from '../core/rtc';
import type { Channel } from '../core/protocol';
import { Receiver, Sender, type IncomingOffer, type Progress, type SendItem } from '../core/transfer';
import type { ReceivedFile, Sink } from '../core/sink';
import { addHistory, loadSettings, saveSettings, type HistoryEntry, type Settings } from '../core/store';

export type Role = 'send' | 'receive';

export interface Session {
  role: Role;
  peer: Peer;
  peerState: PeerState;
  /** the code this device shows to the other person (offer for senders, reply for receivers) */
  myCode: string;
  codeCreatedAt: number;
  channel: Channel | null;
  items: SendItem[];
  sender: Sender | null;
  receiver: Receiver | null;
  incoming: IncomingOffer | null;
  progress: Progress | null;
  startedAt: number;
  saved: ReceivedFile[];
  savedNames: string[];
  recorded: boolean;
  error: string;
}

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

export const state: { settings: Settings; session: Session | null; scanned: { target: Role; code: string } | null; lastItems: { name: string; size: number }[] } = {
  settings: loadSettings(),
  session: null,
  scanned: null,
  lastItems: [],
};

export function updateSettings(patch: Partial<Settings>) {
  state.settings = { ...state.settings, ...patch };
  saveSettings(state.settings);
  notify();
}

function newPeer(): Peer {
  return new Peer({ deviceName: state.settings.deviceName, useStun: state.settings.useStun });
}

function bindPeer(s: Session) {
  s.peer.onState = (ps) => {
    s.peerState = ps;
    if (ps === 'failed') s.error = s.peer.failure;
    if (ps === 'failed' || ps === 'closed') {
      if (s.progress && !['completed', 'rejected', 'cancelled', 'failed'].includes(s.progress.state)) {
        s.progress = { ...s.progress, state: 'failed', error: s.peer.failure || 'The connection closed.' };
      }
    }
    notify();
  };
  s.peer.onChannel = (ch) => {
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
  s.peer.close();
  state.session = null;
  notify();
}

/* ------------------------------------------------------------------ sender */

export async function beginSend(items: SendItem[]): Promise<Session> {
  endSession();
  const peer = newPeer();
  const s: Session = { role: 'send', peer, peerState: 'new', myCode: '', codeCreatedAt: 0, channel: null, items, sender: null, receiver: null, incoming: null, progress: null, startedAt: 0, saved: [], savedNames: [], recorded: false, error: '' };
  state.session = s;
  state.lastItems = items.map((i) => ({ name: i.path.join('/'), size: i.file.size }));
  bindPeer(s);
  notify();
  try {
    s.myCode = await peer.createOffer();
    s.codeCreatedAt = Date.now();
  } catch (e) {
    s.peerState = 'failed';
    s.error = e instanceof Error ? e.message : 'Could not create a connection.';
  }
  notify();
  return s;
}

export async function submitReply(code: string): Promise<void> {
  const s = state.session;
  if (!s || s.role !== 'send') throw new Error('Start a connection first.');
  await s.peer.applyAnswer(code);
  notify();
}

/** Send a new batch over an already-open connection. */
export function sendMore(items: SendItem[]) {
  const s = state.session;
  if (!s || s.role !== 'send' || !s.channel || s.peerState !== 'connected') return;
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
    notify();
  });
}

/* ---------------------------------------------------------------- receiver */

export async function beginReceive(code: string): Promise<Session> {
  endSession();
  const peer = newPeer();
  const s: Session = { role: 'receive', peer, peerState: 'new', myCode: '', codeCreatedAt: 0, channel: null, items: [], sender: null, receiver: null, incoming: null, progress: null, startedAt: 0, saved: [], savedNames: [], recorded: false, error: '' };
  bindPeer(s);
  try {
    const { answer } = await peer.acceptOffer(code);
    s.myCode = answer;
    s.codeCreatedAt = Date.now();
    state.session = s;
    notify();
    return s;
  } catch (e) {
    peer.close();
    throw e;
  }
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
    notify();
  };
  r.onProgress = (p) => {
    s.progress = p;
    notify();
  };
  r.onFinal = (p) => {
    s.progress = p;
    record(s, 'received');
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
    peer: s.peer.peerName || 'Unknown device',
    files: p.files.map((f) => ({ name: f.meta.path.join('/'), size: f.meta.size })).slice(0, 200),
    total: p.total,
    error: p.error,
    durationMs: p.state === 'completed' ? dur : undefined,
    avgRate: p.state === 'completed' && dur > 0 ? Math.round((p.total / dur) * 1000) : undefined,
  };
  addHistory(entry, state.settings.historyDays);
}
