import { h, icon, clear, toast } from './dom';
import { startScanner, type Scanner } from './qr';
import { addDropped, addFiles, codePanel, fileRow, selection, selectionTotal, transferView, wire, type Screen } from './components';
import { acceptIncoming, acceptTransfer, beginJoin, beginSend, declineIncoming, declineTransfer, endSession, peerLabel, sendMore, state, updateSettings } from '../app/session';
import type { ReceiverPairing, SenderPairing } from '../core/pairing';
import { parseJoinLink } from '../core/signal-link';
import { createDirectorySink, createFileSink, MemorySink, supportsDirectoryPicker, supportsSaveFilePicker, type Sink } from '../core/sink';
import { formatBytes, formatDuration, formatSpeed } from '../core/format';
import { clearHistory, deleteHistoryEntry, loadHistory } from '../core/store';
import { isPotentiallyExecutable } from '../core/sanitize';

export const APP_VERSION = __APP_VERSION__;
const go = (path: string) => (location.hash = `#${path}`);
const page = (title: string, lede: string | null, ...body: (Node | null)[]) => {
  const head = h('div', { class: 'page-head' }, h('h1', { tabindex: -1, id: 'page-title' }, title), lede ? h('p', null, lede) : null);
  return h('div', null, head, h('div', { class: 'stack-lg' }, ...body));
};
const memLimit = () => {
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 2;
  return Math.min(1024, Math.max(128, gb * 256)) * 1024 * 1024;
};

/* ------------------------------------------------------------------ home */
export function homeScreen(deferredInstall: () => (() => Promise<void>) | null): Screen {
  const resume = h('div', { class: 'notice', hidden: true });
  const offline = h('p', { class: 'muted small' });
  const install = h('button', { class: 'btn', hidden: true }, 'Install FlashDrop');
  install.onclick = () => void deferredInstall()?.();
  const el = h('div', null,
    h('div', { class: 'hero' },
      h('h1', { id: 'page-title', tabindex: -1 }, 'Send files straight to another device.'),
      h('p', { class: 'lede' }, 'Nothing is uploaded and there is no account. Your files travel from one device to the other.')),
    resume,
    h('div', { class: 'choices' },
      h('a', { class: 'choice send', href: '#/send' }, icon('send', 28), h('strong', null, 'Send'), h('span', null, 'Pick files or a folder, then show a QR code to the other device.')),
      h('a', { class: 'choice', href: '#/receive' }, icon('receive', 28), h('strong', null, 'Receive'), h('span', null, 'Scan the sender’s QR code, then approve what arrives.'))),
    h('div', { class: 'facts' },
      h('div', { class: 'fact' }, h('h3', null, 'Direct, not uploaded'), h('p', null, 'Files go device to device over an encrypted WebRTC connection. FlashDrop has no server that can see them.')),
      h('div', { class: 'fact' }, h('h3', null, 'You approve everything'), h('p', null, 'Nothing is saved until you accept, and every file is checked against a SHA-256 fingerprint.')),
      h('div', { class: 'fact' }, h('h3', null, 'Works across networks'), h('p', null, 'The two devices do not need the same Wi-Fi. A small service passes connection details only, and files still go device to device.'))),
    h('div', { class: 'row' }, install, offline));
  const update = () => {
    const s = state.session;
    resume.hidden = !s;
    clear(resume);
    if (s) resume.append(icon('link'), h('span', null, `A ${s.role === 'send' ? 'sending' : 'receiving'} session is open. `, h('a', { href: s.role === 'send' ? '#/send' : '#/receive' }, 'Continue')));
    offline.textContent = navigator.serviceWorker?.controller ? 'Ready to open offline on this device.' : 'Offline copy is still being prepared on this device.';
    install.hidden = !deferredInstall();
  };
  return { el, update };
}

/* ------------------------------------------------------------------ send */
const SENDER_BUSY = ['creating', 'waiting', 'joined', 'accepted', 'connecting'];
export function sendScreen(): Screen {
  const list = h('ul', { class: 'files' });
  const total = h('p', { class: 'muted' });
  const empty = h('div', { class: 'drop', id: 'dropzone' });
  const pick = h('input', { type: 'file', multiple: true, class: 'sr-only', tabindex: -1, 'aria-hidden': 'true' });
  const pickDir = h('input', { type: 'file', multiple: true, class: 'sr-only', tabindex: -1, 'aria-hidden': 'true', webkitdirectory: true });
  pick.onchange = () => { addFiles(Array.from(pick.files ?? [])); pick.value = ''; };
  pickDir.onchange = () => { addFiles(Array.from(pickDir.files ?? []), true); pickDir.value = ''; };
  const addBtn = h('button', { class: 'btn primary', onclick: () => pick.click() }, icon('plus'), 'Choose files');
  const dirBtn = h('button', { class: 'btn', onclick: () => pickDir.click() }, icon('folder'), 'Choose a folder');
  empty.append(icon('send', 32), h('strong', null, 'Drop files or folders here'), h('span', { class: 'muted' }, 'or'), h('div', { class: 'row' }, addBtn, dirBtn), pick, pickDir);
  ['dragenter', 'dragover'].forEach((ev) => empty.addEventListener(ev, (e) => { e.preventDefault(); empty.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => empty.addEventListener(ev, (e) => { e.preventDefault(); empty.classList.remove('over'); }));
  empty.addEventListener('drop', (e) => { if ((e as DragEvent).dataTransfer) void addDropped((e as DragEvent).dataTransfer!); });

  const makeBtn = h('button', { class: 'btn primary', id: 'make-qr' }, 'Create QR code');
  const clearBtn = h('button', { class: 'btn ghost', onclick: () => { selection.items.length = 0; update(); } }, 'Clear list');
  const filesSection = h('div', { class: 'stack' }, empty, list, total, h('div', { class: 'row' }, makeBtn, clearBtn));

  const code = codePanel();
  const restartBtn = h('button', { class: 'btn ghost', id: 'restart', onclick: () => { endSession(); update(); } }, 'Start over');
  const connStatus = h('p', { class: 'label', role: 'status', id: 'send-status' });
  const w = wire();
  const qrStep = h('div', { class: 'stack', id: 'qr-step' }, h('h3', null, 'Let the receiver scan this QR code'), h('p', { class: 'muted' }, 'On the other device, open FlashDrop, tap Receive, and scan this code once. That is the only scan needed. The receiver then approves the files and everything else happens automatically.'), code.el);
  const conn = h('div', { class: 'panel stack' }, h('div', { class: 'row spread' }, h('h2', null, 'Connect'), restartBtn), w.el, connStatus, qrStep);
  const tv = transferView();
  const xfer = h('div', { class: 'panel stack' }, h('h2', null, 'Transfer'), tv.el);

  makeBtn.onclick = () => {
    if (!selection.items.length) return;
    const s = state.session;
    if (s?.role === 'send' && s.pairing.phase === 'connected') {
      sendMore(selection.items.slice());
      selection.items.length = 0;
      return;
    }
    beginSend(selection.items.slice());
    update();
  };
  const timer = setInterval(() => update(), 1000);
  function update() {
    clear(list);
    selection.items.forEach((it, i) => list.append(fileRow(it.path.join('/'), it.file.size, it.file.type, h('button', { class: 'btn small ghost icon-btn', 'aria-label': `Remove ${it.path.join('/')}`, onclick: () => { selection.items.splice(i, 1); update(); } }, icon('x', 18)))));
    list.hidden = !selection.items.length;
    total.hidden = !selection.items.length;
    clearBtn.hidden = !selection.items.length;
    total.textContent = `${selection.items.length} item${selection.items.length === 1 ? '' : 's'}, ${formatBytes(selectionTotal())}`;
    const s = state.session?.role === 'send' ? state.session : null;
    const sp = s?.pairing as SenderPairing | undefined;
    const phase = sp?.phase;
    const connected = phase === 'connected';
    makeBtn.textContent = connected ? 'Send to this device' : 'Create QR code';
    makeBtn.disabled = !selection.items.length || (!!phase && SENDER_BUSY.includes(phase));
    conn.hidden = !s;
    xfer.hidden = !s || !s.progress;
    if (s && sp) {
      qrStep.hidden = !(phase === 'creating' || phase === 'waiting');
      void code.set(phase === 'waiting' ? sp.link : '', sp.remainingMs());
      const name = sp.peerName || 'the receiver';
      const via = connected && sp.connectionPath === 'relay' ? ' through a relay server (still end-to-end encrypted)' : '';
      const txt =
        phase === 'creating' ? 'Creating a secure connection…' :
        phase === 'waiting' ? 'Waiting for the receiver to scan this QR code.' :
        phase === 'joined' ? 'The receiver scanned the code. Waiting for them to accept…' :
        phase === 'accepted' || phase === 'connecting' ? `${name} accepted. Connecting…` :
        phase === 'connected' ? `Connected to ${name}${via}.` :
        phase === 'rejected' || phase === 'failed' ? sp.error : 'Disconnected.';
      const bad = phase === 'failed' || phase === 'rejected';
      connStatus.textContent = txt;
      connStatus.className = bad ? 'notice bad' : 'label';
      w.set(bad ? 'bad' : connected ? 'linked' : 'idle', 0, name, txt);
      restartBtn.textContent = connected ? 'Disconnect' : bad ? 'Try again' : 'Cancel';
    }
    tv.update(s);
  }
  const el = page('Send files', 'Choose what to send, then show one QR code. Nothing leaves your device until the receiver accepts.', filesSection, conn, xfer);
  update();
  return { el, update, destroy: () => { clearInterval(timer); tv.destroy(); } };
}

/* --------------------------------------------------------------- receive */
export function receiveScreen(): Screen {
  const err = h('div', { class: 'notice bad', role: 'alert', hidden: true, id: 'recv-error' });
  const scanBtn = h('a', { class: 'btn primary', href: '#/scan', id: 'scan-btn' }, icon('scan'), 'Scan sender QR');
  const step1 = h('div', { class: 'panel stack' }, h('h2', null, 'Scan the sender’s QR code'), h('p', { class: 'muted' }, 'On the sender’s device, open Send, choose files and show the QR code. Scan it once with this device’s camera. You will then see what is being sent and can accept or reject it.'), err, scanBtn);

  const joining = h('div', { class: 'panel stack', hidden: true, id: 'recv-joining' }, h('h2', null, 'Checking the transfer…'), h('p', { class: 'muted' }, 'Getting the details from the sender.'));

  // Approval screen (shown before anything is transferred)
  const reqFrom = h('p', { class: 'label', id: 'review-from' });
  const reqList = h('ul', { class: 'files', id: 'review-files' });
  const reqMore = h('p', { class: 'muted small', hidden: true });
  const reqWarn = h('div', { class: 'notice warn', hidden: true });
  const reqStore = h('p', { class: 'muted small' });
  const reqExpiry = h('p', { class: 'muted small', id: 'review-expiry' });
  const acceptBtn = h('button', { class: 'btn primary', id: 'accept-btn' }, icon('check'), 'Accept');
  const rejectBtn = h('button', { class: 'btn danger', id: 'reject-btn', onclick: () => declineTransfer() }, icon('x'), 'Reject');
  const review = h('div', { class: 'panel stack', hidden: true, id: 'recv-review' }, h('h2', null, 'Incoming files'), reqFrom, reqWarn, reqList, reqMore, reqStore, reqExpiry, h('div', { class: 'row' }, acceptBtn, rejectBtn));

  acceptBtn.onclick = async () => {
    const s = state.session;
    const rp = s?.role === 'receive' ? (s.pairing as ReceiverPairing) : null;
    const man = rp?.manifest;
    if (!s || !man || rp?.phase !== 'review') return;
    let sink: Sink;
    const memSink = () => new MemorySink(memLimit(), (f) => { s.saved = [...s.saved, f]; update(); });
    try {
      if (man.count === 1 && supportsSaveFilePicker()) sink = await createFileSink(man.files[0].path[man.files[0].path.length - 1]);
      else if (man.count > 1 && supportsDirectoryPicker()) sink = await createDirectorySink();
      else sink = memSink();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') { toast('Choose a save location to accept, or reject.', 'info'); return; }
      sink = memSink();
    }
    acceptTransfer(sink);
    update();
  };

  // Later transfers on an already-open connection still ask first
  const reqList2 = h('ul', { class: 'files' });
  const reqFrom2 = h('p', { class: 'label' });
  const reqWarn2 = h('div', { class: 'notice warn', hidden: true });
  const reqStore2 = h('p', { class: 'muted small' });
  const acceptBtn2 = h('button', { class: 'btn primary' }, icon('check'), 'Accept and choose where to save');
  const declineBtn2 = h('button', { class: 'btn danger', onclick: () => declineIncoming() }, icon('x'), 'Decline');
  const request = h('div', { class: 'panel stack', hidden: true }, h('h2', null, 'More files incoming'), reqFrom2, reqWarn2, reqList2, reqStore2, h('div', { class: 'row' }, acceptBtn2, declineBtn2));
  acceptBtn2.onclick = async () => {
    const s = state.session;
    const o = s?.incoming;
    if (!s || !o) return;
    let sink: Sink;
    try {
      if (o.files.length === 1 && supportsSaveFilePicker()) sink = await createFileSink(o.files[0].name);
      else if (o.files.length > 1 && supportsDirectoryPicker()) sink = await createDirectorySink();
      else sink = new MemorySink(memLimit(), (f) => { s.saved = [...s.saved, f]; update(); });
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') { toast('Choose a save location to accept, or decline.', 'info'); return; }
      sink = new MemorySink(memLimit(), (f) => { s.saved = [...s.saved, f]; update(); });
    }
    acceptIncoming(sink);
  };

  const w = wire();
  const status = h('p', { class: 'label', role: 'status', id: 'recv-status' });
  const connecting = h('div', { class: 'panel stack', hidden: true }, h('div', { class: 'row spread' }, h('h2', null, 'Connecting'), h('button', { class: 'btn ghost', onclick: () => { endSession(); update(); } }, 'Cancel')), w.el, status);
  const tv = transferView();
  const xfer = h('div', { class: 'panel stack' }, h('h2', null, 'Transfer'), tv.el);

  const timer = setInterval(() => update(), 1000);
  function update() {
    if (state.pendingJoin) {
      const j = state.pendingJoin;
      state.pendingJoin = null;
      beginJoin(j);
    }
    const s = state.session?.role === 'receive' ? state.session : null;
    const rp = s?.pairing as ReceiverPairing | undefined;
    const phase = rp?.phase;
    const ended = !s || phase === 'failed' || phase === 'declined' || phase === 'closed';
    step1.hidden = !ended;
    err.hidden = !(s && (phase === 'failed' || phase === 'declined'));
    err.textContent = phase === 'declined' ? 'You rejected the transfer. Nothing was received.' : (rp?.error ?? '');
    joining.hidden = phase !== 'joining';
    review.hidden = phase !== 'review';
    const connected = phase === 'connected';
    connecting.hidden = !(phase === 'accepted' || phase === 'connecting');
    const approvalPending = !!s?.incoming && s.progress?.state === 'awaiting-approval' && !s.approval;
    request.hidden = !(connected && approvalPending);
    xfer.hidden = !(connected && s?.progress && s.incoming && s.progress.state !== 'awaiting-approval');

    const man = rp?.manifest;
    if (rp && man && phase === 'review') {
      reqFrom.textContent = `${man.senderName} wants to send you ${man.count} item${man.count === 1 ? '' : 's'} (${formatBytes(man.total)}).`;
      clear(reqList);
      man.files.forEach((f) => reqList.append(fileRow(f.path.join('/'), f.size, f.type)));
      reqMore.hidden = !man.truncated;
      reqMore.textContent = man.truncated ? `…and ${man.count - man.files.length} more item${man.count - man.files.length === 1 ? '' : 's'} not listed here.` : '';
      const exe = man.files.filter((f) => isPotentiallyExecutable(f.path[f.path.length - 1])).length;
      reqWarn.hidden = !exe;
      reqWarn.textContent = exe ? `${exe} item${exe === 1 ? ' is a' : 's are'} program file${exe === 1 ? '' : 's'}. FlashDrop never opens received files. Only open them if you trust the sender.` : '';
      const direct = man.count === 1 ? supportsSaveFilePicker() : supportsDirectoryPicker();
      const tooBig = !direct && man.total > memLimit();
      reqStore.textContent = direct ? 'You will choose where to save. Files stream to disk.' : `This browser holds files in memory (up to ${formatBytes(memLimit())}), then you save them.`;
      acceptBtn.disabled = tooBig;
      if (tooBig) { reqWarn.hidden = false; reqWarn.textContent = `This transfer is bigger than this browser can hold (${formatBytes(memLimit())}). Use Chrome or Edge on a computer to receive it straight to disk, or ask the sender to send fewer files at a time.`; }
      const left = rp.remainingMs();
      reqExpiry.textContent = left > 0 ? `This request expires in ${formatDuration(left / 1000)}. Nothing is transferred until you accept.` : 'This request has expired.';
    }
    if (s && rp && (phase === 'accepted' || phase === 'connecting')) {
      const txt = `Connecting to ${rp.senderName || 'the sender'}…`;
      status.textContent = txt;
      w.set('idle', 0, rp.senderName, txt);
    }
    const o = s?.incoming;
    if (s && o && approvalPending) {
      reqFrom2.textContent = `${peerLabel(s)} wants to send ${o.files.length} item${o.files.length === 1 ? '' : 's'} (${formatBytes(o.total)}).`;
      clear(reqList2);
      o.files.slice(0, 200).forEach((f) => reqList2.append(fileRow(f.path.join('/'), f.size, f.type)));
      const exe = o.files.filter((f) => isPotentiallyExecutable(f.name)).length;
      reqWarn2.hidden = !exe;
      reqWarn2.textContent = exe ? `${exe} program file${exe === 1 ? '' : 's'}. Only open them if you trust the sender.` : '';
      const direct = o.files.length === 1 ? supportsSaveFilePicker() : supportsDirectoryPicker();
      const tooBig = !direct && o.total > memLimit();
      reqStore2.textContent = direct ? 'You will choose where to save.' : `This browser holds files in memory (up to ${formatBytes(memLimit())}).`;
      acceptBtn2.disabled = tooBig;
    }
    tv.update(s);
  }
  const el = page('Receive files', 'Scan the sender’s QR code once, check what is being sent, and press Accept.', step1, joining, review, connecting, request, xfer);
  update();
  return { el, update, destroy: () => { clearInterval(timer); tv.destroy(); } };
}

/* ------------------------------------------------------------------ pair */
export function pairScreen(): Screen {
  const status = h('div', { class: 'panel stack' });
  const net = h('p', { class: 'muted' });
  const update = () => {
    clear(status);
    const s = state.session;
    const ph = s?.pairing.phase;
    const name = s ? peerLabel(s) : '';
    status.append(h('h2', null, 'Current connection'));
    status.append(s ? h('p', null, `${s.role === 'send' ? 'Sending' : 'Receiving'}: ${ph === 'connected' ? `connected to ${name}` : ph === 'failed' ? `failed. ${s.pairing.error}` : 'waiting to connect'}.`) : h('p', { class: 'muted' }, 'No connection yet. Start with Send or Receive.'));
    if (s) status.append(h('div', { class: 'row' }, h('a', { class: 'btn', href: s.role === 'send' ? '#/send' : '#/receive' }, 'Open'), h('button', { class: 'btn danger', onclick: () => endSession() }, 'Disconnect')));
    net.textContent = state.settings.useStun ? 'Public STUN servers are on, so devices on different networks can usually find each other. The STUN provider sees your IP address, never your files.' : 'Public STUN is off: both devices must be on the same Wi-Fi or local network.';
  };
  const el = page('How pairing works', 'One QR code, scanned once. No codes to type and no second scan.',
    h('ol', { class: 'steps' },
      h('li', null, h('div', null, h('h3', null, 'Sender shows one QR code'), h('p', { class: 'muted' }, 'On Send, choose files and press Create QR code.'))),
      h('li', null, h('div', null, h('h3', null, 'Receiver scans it once'), h('p', { class: 'muted' }, 'On Receive, scan that code. The receiver sees the file names and sizes. Nothing is transferred yet.'))),
      h('li', null, h('div', null, h('h3', null, 'Receiver presses Accept'), h('p', { class: 'muted' }, 'The devices then finish connecting by themselves, through a small connection service that only passes connection details. It never sees your files.'))),
      h('li', null, h('div', null, h('h3', null, 'Files go device to device'), h('p', { class: 'muted' }, 'Each file is checked against a SHA-256 fingerprint. The QR code is valid for a few minutes and works once.')))),
    h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/send' }, icon('send'), 'Send'), h('a', { class: 'btn', href: '#/receive' }, icon('receive'), 'Receive')),
    status, net);
  update();
  return { el, update };
}

/* ------------------------------------------------------------------ scan */
export function scanScreen(): Screen {
  const video = h('video', { muted: true, playsinline: true, 'aria-label': 'Camera preview' });
  const msg = h('p', { class: 'label', role: 'status', id: 'scan-status' }, 'Starting the camera…');
  const bad = h('div', { class: 'notice bad', role: 'alert', hidden: true, id: 'scan-error' });
  let sc: Scanner | null = null;
  let done = false;
  void startScanner(video, (text) => {
    if (done) return;
    try {
      const join = parseJoinLink(text); // validates origin, format and every field of the QR code
      done = true;
      state.pendingJoin = join;
      go('/receive');
    } catch (e) {
      bad.hidden = false;
      bad.textContent = e instanceof Error ? e.message : 'That is not a FlashDrop QR code.';
    }
  }, (m) => { bad.hidden = false; bad.textContent = m; msg.textContent = 'Camera unavailable.'; }).then((s) => { sc = s; if (!bad.hidden) return; msg.textContent = 'Point the camera at the sender’s QR code.'; });
  const el = page('Scan QR code', null, h('div', { class: 'stack' }, h('div', { class: 'scanner' }, video), msg, bad, h('a', { class: 'btn', href: '#/receive' }, 'Back')));
  return { el, destroy: () => sc?.stop() };
}

/* -------------------------------------------------------------- transfer */
export function transferScreen(): Screen {
  const tv = transferView();
  const emptyEl = h('div', { class: 'panel stack' }, h('h2', null, 'No active transfer'), h('p', { class: 'muted' }, 'Start by sending or receiving files.'), h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/send' }, 'Send'), h('a', { class: 'btn', href: '#/receive' }, 'Receive'), h('a', { class: 'btn ghost', href: '#/history' }, 'History')));
  const retry = h('div', { class: 'notice warn', hidden: true });
  const wrap = h('div', { class: 'panel stack' }, retry, tv.el);
  const update = () => {
    const s = state.session;
    emptyEl.hidden = !!s?.progress;
    wrap.hidden = !s?.progress;
    const p = s?.progress;
    retry.hidden = !(p && s?.role === 'send' && (p.state === 'failed' || p.state === 'cancelled'));
    clear(retry);
    if (!retry.hidden) retry.append(icon('info'), h('span', null, 'Partial transfers cannot resume. To retry, ', h('a', { href: '#/send' }, 'create a new connection'), ' and send again.'));
    tv.update(s);
  };
  const el = page('Active transfer', null, emptyEl, wrap);
  update();
  return { el, update, destroy: () => tv.destroy() };
}

/* --------------------------------------------------------------- history */
const statusBadge = (s: string) => h('span', { class: `badge ${s === 'completed' ? 'ok' : s === 'failed' ? 'bad' : 'warn'}` }, s);
export function historyScreen(): Screen {
  const list = h('ul', { class: 'files' });
  const empty = h('div', { class: 'panel stack' }, h('h2', null, 'Nothing here yet'), h('p', { class: 'muted' }, 'Finished transfers appear here. Only names, sizes and times are kept, never file contents.'));
  const clearBtn = h('button', { class: 'btn danger', onclick: () => { clearHistory(); render(); toast('History deleted.'); } }, icon('trash'), 'Delete all history');
  const note = h('p', { class: 'muted small' });
  function render() {
    const items = loadHistory(state.settings.historyDays);
    clear(list);
    for (const e of items) {
      list.append(h('li', null, icon(e.direction === 'sent' ? 'send' : 'receive', 20),
        h('div', { class: 'name' }, h('a', { href: `#/history/${e.id}` }, e.files.length === 1 ? e.files[0].name : `${e.files.length} items`), h('div', { class: 'muted small' }, `${e.direction === 'sent' ? 'To' : 'From'} ${e.peer} · ${new Date(e.at).toLocaleString()} · ${formatBytes(e.total)}`)),
        statusBadge(e.status),
        h('button', { class: 'btn small ghost icon-btn', 'aria-label': 'Delete this entry', onclick: () => { deleteHistoryEntry(e.id, state.settings.historyDays); render(); } }, icon('trash', 18))));
    }
    list.hidden = !items.length;
    empty.hidden = !!items.length;
    clearBtn.hidden = !items.length;
    note.textContent = state.settings.historyDays === 0 ? 'History is turned off in Settings.' : `Entries are kept on this device for ${state.settings.historyDays} day${state.settings.historyDays === 1 ? '' : 's'}. Change this in Settings.`;
  }
  const el = page('History', null, empty, list, h('div', { class: 'row' }, clearBtn), note);
  render();
  return { el };
}

export function historyDetailScreen(id: string): Screen {
  const e = loadHistory(state.settings.historyDays).find((x) => x.id === id);
  if (!e) return { el: page('Not found', 'That history entry no longer exists.', h('a', { class: 'btn', href: '#/history' }, 'Back to history')) };
  const rows: [string, string][] = [
    ['Direction', e.direction === 'sent' ? 'Sent' : 'Received'], ['Device', e.peer], ['When', new Date(e.at).toLocaleString()], ['Total size', formatBytes(e.total)],
    ...(e.durationMs ? ([['Duration', formatDuration(e.durationMs / 1000)]] as [string, string][]) : []),
    ...(e.avgRate ? ([['Average speed (measured)', formatSpeed(e.avgRate)]] as [string, string][]) : []),
    ...(e.error ? ([['Reason', e.error]] as [string, string][]) : []),
  ];
  const el = page('Transfer details', null,
    h('div', { class: 'panel stack' }, h('div', { class: 'row' }, statusBadge(e.status)), h('table', { class: 'cap' }, ...rows.map(([k, v]) => h('tr', null, h('th', { scope: 'row' }, k), h('td', null, v))))),
    h('ul', { class: 'files' }, ...e.files.map((f) => fileRow(f.name, f.size, ''))),
    h('div', { class: 'row' },
      e.direction === 'sent' && e.status !== 'completed' ? h('a', { class: 'btn primary', href: '#/send' }, 'Retry: choose files again') : null,
      h('button', { class: 'btn danger', onclick: () => { deleteHistoryEntry(e.id, state.settings.historyDays); go('/history'); } }, icon('trash'), 'Delete entry'),
      h('a', { class: 'btn', href: '#/history' }, 'Back')),
    h('p', { class: 'muted small' }, 'FlashDrop does not keep file contents, so a retry means picking the files again and making a new connection.'));
  return { el };
}

/* -------------------------------------------------------------- settings */
export function settingsScreen(): Screen {
  const s = state.settings;
  const name = h('input', { type: 'text', id: 'set-name', value: s.deviceName, maxlength: 40 });
  name.onchange = () => updateSettings({ deviceName: name.value.trim().slice(0, 40) || s.deviceName });
  const theme = h('select', { id: 'set-theme' }, ...(['system', 'light', 'dark'] as const).map((t) => h('option', { value: t }, t === 'system' ? 'Match my device' : t[0].toUpperCase() + t.slice(1))));
  theme.value = s.theme;
  theme.onchange = () => updateSettings({ theme: theme.value as 'system' | 'light' | 'dark' });
  const stun = h('input', { type: 'checkbox', id: 'set-stun', checked: s.useStun });
  stun.onchange = () => updateSettings({ useStun: stun.checked });
  const chunk = h('select', { id: 'set-chunk' }, ...[16, 32, 64, 128, 256].map((k) => h('option', { value: String(k) }, `${k} KiB`)));
  chunk.value = String(s.chunkKiB);
  chunk.onchange = () => updateSettings({ chunkKiB: Number(chunk.value) });
  const ret = h('select', { id: 'set-ret' }, ...([[0, 'Do not keep history'], [1, '1 day'], [7, '7 days'], [30, '30 days'], [365, '1 year']] as [number, string][]).map(([v, l]) => h('option', { value: String(v) }, l)));
  ret.value = String(s.historyDays);
  ret.onchange = () => updateSettings({ historyDays: Number(ret.value) });
  const field = (id: string, label: string, ctl: Node, help: string) => h('div', { class: 'field' }, h('label', { for: id }, label), ctl, h('p', { class: 'muted small' }, help));
  const el = page('Settings', 'Saved on this device only.',
    h('div', { class: 'panel stack' },
      field('set-name', 'Device name', name, 'Shown to the other person when you connect.'),
      field('set-theme', 'Theme', theme, 'Your choice is remembered on this device.'),
      h('div', { class: 'switch' }, stun, h('div', null, h('label', { for: 'set-stun', class: 'label' }, 'Use public STUN servers'), h('p', { class: 'muted small' }, 'Helps devices on different networks find each other. It contacts Google and Cloudflare STUN servers, which see your IP address but never your files. On by default for easier pairing. Turn it off only if you need local-only privacy.'))),
      field('set-chunk', 'Chunk size', chunk, 'Smaller chunks use less memory; larger chunks can be faster on good connections. 64 KiB suits most cases.'),
      field('set-ret', 'Keep history for', ret, 'Only file names, sizes and times are stored.')),
    h('div', { class: 'row' }, h('button', { class: 'btn danger', onclick: () => { clearHistory(); toast('History deleted.'); } }, icon('trash'), 'Delete history now')));
  return { el };
}

/* ---------------------------------------------------- static information */
export function privacyScreen(): Screen {
  const p = (t: string) => h('p', null, t);
  return { el: page('Privacy', 'What FlashDrop does and does not do with your data.',
    h('div', { class: 'panel stack' },
      h('h2', null, 'Your files'), p('Files go directly from one device to the other. They are never uploaded to FlashDrop or any cloud storage, and no server holds a copy.'),
      h('h2', null, 'What is stored on your device'), p('A device name, your settings, and optionally a history of file names, sizes and times. File contents are never stored by FlashDrop. You can delete history at any time.'),
      h('h2', null, 'Network contact'), p('The app loads from GitHub Pages. To connect two devices it contacts FlashDrop’s connection service (a Cloudflare Worker), which relays only the file names and sizes you are asked to approve, plus connection details such as network addresses. It sees your IP address like any web service, keeps nothing after the session ends, and never receives file contents. If public STUN is enabled in Settings, your browser also contacts Google and Cloudflare STUN servers to learn its public address. If the operator has enabled a relay (TURN) and a direct route is blocked, encrypted traffic passes through Cloudflare’s relay, which cannot read it and does not store it.'),
      h('h2', null, 'No tracking'), p('No accounts, advertising, analytics or telemetry. Nothing is sent to AI services.'),
      h('h2', null, 'Security model'), p('The connection is encrypted by WebRTC (DTLS). The QR code carries a one-time secret and the sender’s encryption fingerprint, so the receiver only connects to the device that showed the code, even if the connection service were tampered with. A QR code works once and expires after a few minutes. Nothing is transferred until the receiver accepts, and a SHA-256 check detects corruption. FlashDrop has not been independently audited and does not add its own encryption on top of WebRTC.'))) };
}

export function helpScreen(): Screen {
  const q = (t: string, a: string) => h('details', { class: 'faq' }, h('summary', null, t), h('p', null, a));
  return { el: page('Help', 'Common problems and what to try.',
    h('div', null,
      q('The devices will not connect', 'FlashDrop first tries a direct connection. Some networks block that (many mobile carriers, schools and offices). If the operator has set up a relay it is used automatically; otherwise you will see a message that the networks cannot reach each other. In that case put both devices on the same Wi-Fi and try again.'),
      q('My QR code expired or will not scan', 'QR codes work for a few minutes and only once. Choose Start over to create a fresh one. Raise screen brightness, enlarge the QR, and hold the camera steady.'),
      q('Is it safe to scan with my normal camera app?', 'Yes. The QR code is a link to this app. Your phone opens FlashDrop, which shows the files and waits for you to accept.'),
      q('The camera does not start', 'Allow camera access for this site in your browser settings. Scanning needs a working camera and a secure (https) page.'),
      q('Large files fail on my phone', 'Safari and most mobile browsers cannot stream to disk, so the received file is held in memory. FlashDrop refuses transfers larger than that limit. Receive big files with Chrome or Edge on a computer.'),
      q('Can I resume after a dropped connection?', 'No. A partial transfer cannot resume. Create a new QR code and resend the files.'),
      q('Does it work offline?', 'The app opens offline after the first visit, but connecting two devices needs the internet for a moment to pass connection details.'),
      q('Folders', 'Choosing or dropping a folder depends on the browser and was only tested in Chromium (Chrome, Edge). When receiving, Chrome and Edge on computers recreate the folders; other browsers save files flat with the folder name in the file name.'))) };
}

export function aboutScreen(): Screen {
  const caps: [string, boolean, string][] = [
    ['Direct connections (WebRTC)', typeof RTCPeerConnection !== 'undefined', 'Required'],
    ['Save to disk while receiving', supportsSaveFilePicker(), 'Chrome and Edge on computers. Otherwise files are held in memory.'],
    ['Save into a chosen folder', supportsDirectoryPicker(), 'Chrome and Edge on computers.'],
    ['QR scanning with the camera', !!navigator.mediaDevices?.getUserMedia, 'Needs camera permission and https.'],
    ['Offline app', 'serviceWorker' in navigator, 'Needs a browser with service workers.'],
    ['Installable', window.matchMedia('(display-mode: standalone)').matches || 'BeforeInstallPromptEvent' in window, 'Chrome and Edge show Install; on iPhone use Share, then Add to Home Screen.'],
  ];
  return { el: page('About FlashDrop', `Version ${APP_VERSION}. MIT licensed.`,
    h('div', { class: 'panel stack' }, h('p', null, 'FlashDrop is an open-source web app that sends files directly between two devices using WebRTC. It is a progressive web app, not a native app.'),
      h('p', null, h('a', { href: 'https://github.com/srivarshan3005-oss/FlashDrop', rel: 'noopener noreferrer' }, 'Source code on GitHub'))),
    h('div', { class: 'panel stack' }, h('h2', null, 'What this browser supports'),
      h('table', { class: 'cap' }, h('thead', null, h('tr', null, h('th', null, 'Feature'), h('th', null, 'Here'), h('th', null, 'Notes'))), h('tbody', null, ...caps.map(([n, ok, note]) => h('tr', null, h('td', null, n), h('td', null, ok ? 'Yes' : 'No'), h('td', { class: 'muted' }, note))))))) };
}
