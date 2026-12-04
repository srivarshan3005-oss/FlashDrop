import { h, icon, clear, toast } from './dom';
import { startScanner, type Scanner } from './qr';
import { addDropped, addFiles, codePanel, fileRow, selection, selectionTotal, transferView, wire, type Screen } from './components';
import { acceptIncoming, beginReceive, beginSend, declineIncoming, endSession, sendMore, state, submitReply, updateSettings } from '../app/session';
import { createDirectorySink, createFileSink, MemorySink, supportsDirectoryPicker, supportsSaveFilePicker, type Sink } from '../core/sink';
import { formatBytes, formatDuration, formatSpeed } from '../core/format';
import { clearHistory, deleteHistoryEntry, loadHistory } from '../core/store';
import { isPotentiallyExecutable } from '../core/sanitize';
import { SignalError } from '../core/signaling';

export const APP_VERSION = __APP_VERSION__;
const go = (path: string) => (location.hash = `#${path}`);
const page = (title: string, lede: string | null, ...body: (Node | null)[]) => {
  const head = h('div', { class: 'page-head' }, h('h1', { tabindex: -1, id: 'page-title' }, title), lede ? h('p', null, lede) : null);
  return h('div', null, head, h('div', { class: 'stack-lg' }, ...body));
};
const errText = (e: unknown) => (e instanceof SignalError || e instanceof Error ? e.message : 'Something went wrong.');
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
      h('a', { class: 'choice send', href: '#/send' }, icon('send', 28), h('strong', null, 'Send'), h('span', null, 'Pick files or a folder, then show a code to the other device.')),
      h('a', { class: 'choice', href: '#/receive' }, icon('receive', 28), h('strong', null, 'Receive'), h('span', null, 'Enter or scan the sender’s code, then approve what arrives.'))),
    h('div', { class: 'facts' },
      h('div', { class: 'fact' }, h('h3', null, 'Direct, not uploaded'), h('p', null, 'Files go device to device over an encrypted WebRTC connection. FlashDrop has no server that can see them.')),
      h('div', { class: 'fact' }, h('h3', null, 'You approve everything'), h('p', null, 'Nothing is saved until you accept, and every file is checked against a SHA-256 fingerprint.')),
      h('div', { class: 'fact' }, h('h3', null, 'Works on the same Wi-Fi'), h('p', null, 'Pairing is a code you copy or scan, so it needs no internet once the app has loaded. Across networks, see Help.'))),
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

  const makeBtn = h('button', { class: 'btn primary' }, 'Create connection');
  const clearBtn = h('button', { class: 'btn ghost', onclick: () => { selection.items.length = 0; update(); } }, 'Clear list');
  const filesSection = h('div', { class: 'stack' }, empty, list, total, h('div', { class: 'row' }, makeBtn, clearBtn));

  const code = codePanel();
  const reply = h('textarea', { 'aria-label': 'Reply code from the receiver', placeholder: 'Paste the receiver’s reply code here', spellcheck: false, autocapitalize: 'off' });
  const replyErr = h('div', { class: 'notice bad', role: 'alert', hidden: true });
  const connectBtn = h('button', { class: 'btn primary' }, icon('link'), 'Connect');
  const pasteBtn = h('button', { class: 'btn', onclick: async () => { try { reply.value = await navigator.clipboard.readText(); } catch { toast('Paste is blocked here. Press Ctrl+V or long-press in the box.', 'info'); } } }, 'Paste');
  const scanBtn = h('button', { class: 'btn', onclick: () => go('/scan/send') }, icon('scan'), 'Scan reply QR');
  const restartBtn = h('button', { class: 'btn ghost', onclick: () => { endSession(); update(); } }, 'Start over');
  const connStatus = h('p', { class: 'label', role: 'status' });
  const w = wire();
  const verifyBox = h('div', { class: 'panel', hidden: true }, h('p', { class: 'muted small' }, 'Verification code. Ask the receiver to confirm it matches on their screen.'), h('div', { class: 'verify', id: 'verify-send' }));
  const stepsEl = h('ol', { class: 'steps' },
    h('li', { id: 'step-show' }, h('div', { class: 'stack' }, h('h3', null, 'Show this code to the receiver'), h('p', { class: 'muted' }, 'They open Receive on their device and scan it or paste it.'), code.el)),
    h('li', { id: 'step-reply' }, h('div', { class: 'stack' }, h('h3', null, 'Enter the receiver’s reply'), h('p', { class: 'muted' }, 'Their device shows a reply code. Scan it or paste it here.'), reply, replyErr, h('div', { class: 'row' }, pasteBtn, scanBtn, connectBtn))));
  const conn = h('div', { class: 'panel stack' }, h('div', { class: 'row spread' }, h('h2', null, 'Connect'), restartBtn), w.el, connStatus, stepsEl);
  const tv = transferView();
  const xfer = h('div', { class: 'panel stack' }, h('h2', null, 'Transfer'), verifyBox, tv.el);

  makeBtn.onclick = async () => {
    if (!selection.items.length) return;
    const s = state.session;
    if (s?.role === 'send' && s.peerState === 'connected') {
      sendMore(selection.items.slice());
      selection.items.length = 0;
      return;
    }
    makeBtn.disabled = true;
    await beginSend(selection.items.slice());
    makeBtn.disabled = false;
  };
  connectBtn.onclick = async () => {
    replyErr.hidden = true;
    connectBtn.disabled = true;
    try {
      await submitReply(reply.value);
    } catch (e) {
      replyErr.hidden = false;
      replyErr.textContent = errText(e);
    }
    connectBtn.disabled = false;
  };

  const timer = setInterval(() => update(), 1000);
  function update() {
    const sc = state.scanned;
    if (sc && sc.target === 'send') { reply.value = sc.code; state.scanned = null; }
    clear(list);
    selection.items.forEach((it, i) => list.append(fileRow(it.path.join('/'), it.file.size, it.file.type, h('button', { class: 'btn small ghost icon-btn', 'aria-label': `Remove ${it.path.join('/')}`, onclick: () => { selection.items.splice(i, 1); update(); } }, icon('x', 18)))));
    list.hidden = !selection.items.length;
    total.hidden = !selection.items.length;
    clearBtn.hidden = !selection.items.length;
    total.textContent = `${selection.items.length} item${selection.items.length === 1 ? '' : 's'}, ${formatBytes(selectionTotal())}`;
    const s = state.session?.role === 'send' ? state.session : null;
    const connected = s?.peerState === 'connected';
    const waiting = s && !connected && s.peerState !== 'failed' && s.peerState !== 'closed';
    makeBtn.textContent = connected ? 'Send to this device' : 'Create connection';
    makeBtn.disabled = !selection.items.length || (!!waiting && !connected);
    conn.hidden = !s;
    xfer.hidden = !s || !s.progress;
    verifyBox.hidden = !connected;
    (verifyBox.querySelector('#verify-send') as HTMLElement).textContent = s?.peer.verification ?? '';
    if (s) {
      stepsEl.hidden = connected === true || s.peerState === 'failed';
      const left = s.codeCreatedAt + 600_000 - Date.now();
      (stepsEl.querySelector('#step-reply') as HTMLElement).classList.toggle('todo', !s.myCode);
      void code.set(s.myCode, s.codeCreatedAt);
      connectBtn.disabled = left <= 0 || s.peerState !== 'waiting-for-reply';
      const txt = s.peerState === 'failed' ? s.error : s.peerState === 'connecting' ? `Connecting to ${s.peer.peerName}…` : s.peerState === 'connected' ? `Connected to ${s.peer.peerName}` : s.peerState === 'gathering' || s.peerState === 'new' ? 'Preparing your code…' : 'Waiting for the receiver’s reply.';
      connStatus.textContent = txt;
      w.set(s.peerState === 'failed' ? 'bad' : s.peerState === 'connected' ? 'linked' : 'idle', 0, s.peer.peerName, txt);
      restartBtn.textContent = s.peerState === 'connected' ? 'Disconnect' : 'Start over';
      if (s.peerState === 'failed') connStatus.className = 'notice bad';
      else connStatus.className = 'label';
    }
    tv.update(s);
  }
  const el = page('Send files', 'Choose what to send, then pair with the other device. Nothing leaves your device until the receiver accepts.', filesSection, conn, xfer);
  update();
  return { el, update, destroy: () => { clearInterval(timer); tv.destroy(); } };
}

/* --------------------------------------------------------------- receive */
export function receiveScreen(): Screen {
  const input = h('textarea', { 'aria-label': 'Code from the sender', placeholder: 'Paste the sender’s code here', spellcheck: false, autocapitalize: 'off' });
  const err = h('div', { class: 'notice bad', role: 'alert', hidden: true });
  const go1 = h('button', { class: 'btn primary' }, icon('link'), 'Continue');
  const pasteBtn = h('button', { class: 'btn', onclick: async () => { try { input.value = await navigator.clipboard.readText(); } catch { toast('Paste is blocked here. Press Ctrl+V or long-press in the box.', 'info'); } } }, 'Paste');
  const scanBtn = h('button', { class: 'btn', onclick: () => go('/scan/receive') }, icon('scan'), 'Scan sender’s QR');
  const connect = async () => {
    err.hidden = true;
    go1.disabled = true;
    try { await beginReceive(input.value); } catch (e) { err.hidden = false; err.textContent = errText(e); }
    go1.disabled = false;
    update();
  };
  go1.onclick = connect;
  const step1 = h('div', { class: 'panel stack' }, h('h2', null, 'Enter the sender’s code'), h('p', { class: 'muted' }, 'The sender opens Send, chooses files, and shows a code or QR. Scan it or paste it here.'), input, err, h('div', { class: 'row' }, pasteBtn, scanBtn, go1));

  const code = codePanel();
  const w = wire();
  const status = h('p', { class: 'label', role: 'status' });
  const restartBtn = h('button', { class: 'btn ghost', onclick: () => { endSession(); update(); } }, 'Start over');
  const step2 = h('div', { class: 'panel stack' }, h('div', { class: 'row spread' }, h('h2', null, 'Give this reply to the sender'), restartBtn), w.el, status, h('p', { class: 'muted' }, 'Show this QR to the sender’s camera or send them the code. Keep this page open.'), code.el);

  const verify = h('div', { class: 'verify' });
  const reqFrom = h('p', { class: 'label' });
  const reqList = h('ul', { class: 'files' });
  const reqWarn = h('div', { class: 'notice warn', hidden: true });
  const reqStore = h('p', { class: 'muted small' });
  const acceptBtn = h('button', { class: 'btn primary' }, icon('check'), 'Accept and choose where to save');
  const declineBtn = h('button', { class: 'btn danger', onclick: () => declineIncoming() }, icon('x'), 'Decline');
  const request = h('div', { class: 'panel stack' }, h('h2', null, 'Incoming files'), reqFrom, reqWarn, reqList, reqStore,
    h('div', { class: 'panel flat' }, h('p', { class: 'muted small' }, 'Verification code. It should match the code on the sender’s screen. If it does not, decline.'), verify),
    h('div', { class: 'row' }, acceptBtn, declineBtn));
  acceptBtn.onclick = async () => {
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
  const tv = transferView();
  const xfer = h('div', { class: 'panel stack' }, h('h2', null, 'Transfer'), tv.el);
  const waiting = h('div', { class: 'panel stack' }, h('h2', null, 'Connected'), h('p', null, 'Waiting for the sender to choose files…'), h('div', { class: 'verify', id: 'verify-wait' }), h('p', { class: 'muted small' }, 'Verification code. Compare it with the sender’s screen.'));

  const timer = setInterval(() => update(), 1000);
  function update() {
    const sc = state.scanned;
    if (sc && sc.target === 'receive') { input.value = sc.code; state.scanned = null; void connect(); }
    const s = state.session?.role === 'receive' ? state.session : null;
    const connected = s?.peerState === 'connected';
    step1.hidden = !!s && s.peerState !== 'failed';
    step2.hidden = !s || connected === true;
    request.hidden = !(connected && s?.incoming && s.progress?.state === 'awaiting-approval');
    waiting.hidden = !(connected && !s?.incoming && (!s?.progress || s.progress.state === 'awaiting-approval'));
    xfer.hidden = !(connected && s?.progress && s.incoming && s.progress.state !== 'awaiting-approval');
    if (s) {
      void code.set(s.myCode, s.codeCreatedAt);
      const txt = s.peerState === 'failed' ? s.error : `Connecting to ${s.peer.peerName}. Waiting for the sender to enter your reply.`;
      status.textContent = txt;
      status.className = s.peerState === 'failed' ? 'notice bad' : 'label';
      w.set(s.peerState === 'failed' ? 'bad' : 'idle', 0, s.peer.peerName, txt);
      verify.textContent = s.peer.verification;
      (waiting.querySelector('#verify-wait') as HTMLElement).textContent = s.peer.verification;
      const o = s.incoming;
      if (o) {
        reqFrom.textContent = `${s.peer.peerName} wants to send ${o.files.length} item${o.files.length === 1 ? '' : 's'} (${formatBytes(o.total)}).`;
        clear(reqList);
        o.files.slice(0, 200).forEach((f) => reqList.append(fileRow(f.path.join('/'), f.size, f.type)));
        const exe = o.files.filter((f) => isPotentiallyExecutable(f.name)).length;
        reqWarn.hidden = !exe;
        reqWarn.textContent = exe ? `${exe} item${exe === 1 ? ' is a' : 's are'} program file${exe === 1 ? '' : 's'}. FlashDrop never opens received files. Only open them if you trust the sender.` : '';
        const direct = o.files.length === 1 ? supportsSaveFilePicker() : supportsDirectoryPicker();
        const tooBig = !direct && o.total > memLimit();
        reqStore.textContent = direct ? 'You will choose where to save. Files stream to disk.' : `This browser holds files in memory (up to ${formatBytes(memLimit())}), then you save them.`;
        acceptBtn.disabled = tooBig;
        if (tooBig) { reqWarn.hidden = false; reqWarn.textContent = `This transfer is bigger than this browser can hold (${formatBytes(memLimit())}). Use Chrome or Edge on a computer to receive it straight to disk, or ask the sender to send fewer files at a time.`; }
      }
    }
    tv.update(s);
  }
  const el = page('Receive files', 'Pair with the sender, check the verification code, and approve what arrives.', step1, step2, waiting, request, xfer);
  update();
  return { el, update, destroy: () => { clearInterval(timer); tv.destroy(); } };
}

/* ------------------------------------------------------------------ pair */
export function pairScreen(): Screen {
  const status = h('div', { class: 'panel stack' });
  const stun = h('p', { class: 'muted' });
  const update = () => {
    clear(status);
    const s = state.session;
    status.append(h('h2', null, 'Current connection'));
    status.append(s ? h('p', null, `${s.role === 'send' ? 'Sending' : 'Receiving'}: ${s.peerState === 'connected' ? `connected to ${s.peer.peerName}` : s.peerState === 'failed' ? `failed. ${s.error}` : 'waiting to connect'}.`) : h('p', { class: 'muted' }, 'No connection yet. Start with Send or Receive.'));
    if (s) status.append(h('div', { class: 'row' }, h('a', { class: 'btn', href: s.role === 'send' ? '#/send' : '#/receive' }, 'Open'), h('button', { class: 'btn danger', onclick: () => endSession() }, 'Disconnect')));
    stun.textContent = state.settings.useStun ? 'Public STUN servers are on: devices on different networks can often connect, and the STUN provider sees your IP address.' : 'Local-network mode: both devices should be on the same Wi-Fi, hotspot or LAN. No third party is contacted.';
  };
  const el = page('Pair devices', 'Two devices connect by exchanging two short codes. No server is involved.',
    h('ol', { class: 'steps' },
      h('li', null, h('div', null, h('h3', null, 'Sender picks files'), h('p', { class: 'muted' }, 'On Send, choose files and press Create connection. A QR code and a text code appear.'))),
      h('li', null, h('div', null, h('h3', null, 'Receiver enters the code'), h('p', { class: 'muted' }, 'On Receive, scan the QR or paste the text code. The receiver’s device makes a reply code.'))),
      h('li', null, h('div', null, h('h3', null, 'Sender enters the reply'), h('p', { class: 'muted' }, 'Scan or paste the reply on the sender’s device. The devices connect directly.'))),
      h('li', null, h('div', null, h('h3', null, 'Compare the verification code'), h('p', { class: 'muted' }, 'Both screens show the same six digits. If they differ, someone altered a code: decline and start again.'))),
      h('li', null, h('div', null, h('h3', null, 'Receiver approves'), h('p', { class: 'muted' }, 'Files are only saved after the receiver accepts. Codes expire after 10 minutes.')))),
    h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/send' }, icon('send'), 'Send'), h('a', { class: 'btn', href: '#/receive' }, icon('receive'), 'Receive')),
    status, stun);
  update();
  return { el, update };
}

/* ------------------------------------------------------------------ scan */
export function scanScreen(target: 'send' | 'receive'): Screen {
  const video = h('video', { muted: true, playsinline: true, 'aria-label': 'Camera preview' });
  const msg = h('p', { class: 'label', role: 'status' }, 'Starting the camera…');
  const bad = h('div', { class: 'notice bad', role: 'alert', hidden: true });
  let sc: Scanner | null = null;
  void startScanner(video, (text) => {
    if (!text.startsWith('FD1.')) { bad.hidden = false; bad.textContent = 'That QR code is not a FlashDrop code.'; return; }
    state.scanned = { target, code: text };
    go(`/${target}`);
  }, (m) => { bad.hidden = false; bad.textContent = m; msg.textContent = 'Camera unavailable.'; }).then((s) => { sc = s; if (!bad.hidden) return; msg.textContent = target === 'send' ? 'Point the camera at the receiver’s reply QR code.' : 'Point the camera at the sender’s QR code.'; });
  const el = page('Scan QR code', null, h('div', { class: 'stack' }, h('div', { class: 'scanner' }, video), msg, bad, h('a', { class: 'btn', href: `#/${target}` }, 'Back and paste instead')));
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
      h('div', { class: 'switch' }, stun, h('div', null, h('label', { for: 'set-stun', class: 'label' }, 'Use public STUN servers'), h('p', { class: 'muted small' }, 'Helps devices on different networks find each other. It contacts Google and Cloudflare STUN servers, which see your IP address but never your files. Off by default. Turn it on for both devices.'))),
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
      h('h2', null, 'Network contact'), p('The app loads from GitHub Pages. After that, pairing uses codes you pass yourself. If you enable public STUN in Settings, your browser contacts Google and Cloudflare STUN servers to learn its public address. They do not receive your files.'),
      h('h2', null, 'No tracking'), p('No accounts, advertising, analytics or telemetry. Nothing is sent to AI services.'),
      h('h2', null, 'Security model'), p('The connection is encrypted by WebRTC (DTLS). The pairing codes contain each device’s encryption fingerprint, and the verification code lets you confirm both sides saw the same ones. A hash check detects corruption in transit. FlashDrop has not been independently audited, and it does not add its own encryption layer on top of WebRTC.'))) };
}

export function helpScreen(): Screen {
  const q = (t: string, a: string) => h('details', { class: 'faq' }, h('summary', null, t), h('p', null, a));
  return { el: page('Help', 'Common problems and what to try.',
    h('div', null,
      q('The devices will not connect', 'Put both devices on the same Wi-Fi or connect one to the other’s hotspot. If they are on different networks, turn on “Use public STUN servers” in Settings on both devices. Some networks (many mobile carriers, schools and offices) block direct connections, and without a relay server FlashDrop cannot get around that.'),
      q('My code says it expired or is damaged', 'Codes last 10 minutes and must be copied in full. Chat apps sometimes cut long text, so try the QR code instead, or start over on the sender’s device.'),
      q('The QR code will not scan', 'Enlarge the QR code, raise screen brightness, and hold the camera steady. You can always copy and paste the code instead.'),
      q('The camera does not start', 'Allow camera access for this site in your browser settings. Scanning needs a secure page (https) and a device camera.'),
      q('Large files fail on my phone', 'Safari and most mobile browsers cannot stream to disk, so the received file is held in memory. FlashDrop refuses transfers larger than that limit. Receive big files with Chrome or Edge on a computer.'),
      q('Can I resume after a dropped connection?', 'No. A partial transfer cannot resume. Pair again and resend the files.'),
      q('Does it work offline?', 'After the first visit the app opens without internet. Sending between two devices on the same Wi-Fi works without internet access, as long as STUN is off.'),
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
