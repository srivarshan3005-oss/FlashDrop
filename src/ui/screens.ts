import { clearJournal, loadJournal, mismatches } from '../core/send-journal';
import { securityLabel } from '../core/security-status';
import type { InstallController } from '../app/install';
import { h, icon, clear, toast } from './dom';
import { startScanner, type Scanner } from './qr';
import { addDropped, addFiles, addPasted, codePanel, fileRow, messagesPanel, previewButton, selection, selectionTotal, transferView, wire, type Screen } from './components';
import { acceptIncoming, acceptTransfer, beginJoin, beginLobbyJoin, beginLobbySend, beginLocalReceive, beginLocalSend, beginSend, cancelLobbyWait, declineIncoming, declineTransfer, endSession, peerLabel, pingPeer, queueBatch, retryLast, sendMore, state, updatePrefs } from '../app/session';
import type { ReceiverPairing, SenderPairing } from '../core/pairing';
import type { LocalReceiver, LocalSender } from '../core/local';
import { LinkError, parseScan } from '../core/signal-link';
import { createDirectorySink, createFallbackSink, createFileSink, supportsDirectoryPicker, supportsOpfs, supportsSaveFilePicker, type Sink } from '../core/sink';
import { formatBytes, formatDuration, formatSpeed } from '../core/format';
import { isPotentiallyExecutable } from '../core/sanitize';
import { storageHint } from '../core/storage';
import type { TransferMode } from '../core/prefs';
import { sparkline } from './graph';
import type { Slot } from '../app/hub';
import { forceStorage, recoveryOn, recoveryStore } from '../app/recovery';

export { aboutScreen, diagnosticsScreen, helpScreen, historyDetailScreen, historyScreen, privacyScreen, settingsScreen, themeScreen, toolsScreen } from './screens2';

const go = (path: string) => (location.hash = `#${path}`);
export const page = (title: string, lede: string | null, ...body: (Node | null)[]) => {
  const head = h('div', { class: 'page-head' }, h('h1', { tabindex: -1, id: 'page-title' }, title), lede ? h('p', null, lede) : null);
  return h('div', null, head, h('div', { class: 'stack-lg' }, ...body));
};
const memLimit = () => {
  const gb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 2;
  return Math.min(1024, Math.max(128, gb * 256)) * 1024 * 1024;
};

/** A local code scanned with the in-app camera, waiting to be used by the Send or Receive screen. */
export const localInbox: { code: string | null } = { code: null };

const MODES: { id: TransferMode; name: string; ic: string; blurb: string }[] = [
  { id: 'online', name: 'Online', ic: 'link', blurb: 'The classic one-scan flow. Tries a direct path first; uses an encrypted relay only if the service operator enabled one.' },
  { id: 'global', name: 'Global Direct', ic: 'globe', blurb: 'Across the internet, device to device. Strictly direct: no relay, no fallback. If your networks block a direct path, it tells you instead of detouring.' },
  { id: 'local', name: 'Local', ic: 'wifi', blurb: 'Same Wi-Fi or LAN, no internet and no service: you exchange two short codes. Does not work on guest networks that isolate devices.' },
];

/* ------------------------------------------------------------------ home */
export function homeScreen(installer: InstallController): Screen {
  const resume = h('div', { class: 'notice', hidden: true });
  const offline = h('p', { class: 'muted small' });
  const install = h('button', { class: 'btn', type: 'button', id: 'install-btn', hidden: true }, icon('receive', 16), 'Install FlashDrop');
  install.onclick = () => void installer.prompt();
  const installNote = h('p', { class: 'muted small', id: 'install-note', hidden: true });
  const orbit = h('div', { class: 'orbit', role: 'img', 'aria-label': 'Animation: a file travelling directly from one device to another' },
    h('div', { class: 'ring r1' }), h('div', { class: 'ring r2' }), h('div', { class: 'node-a' }, icon('send', 24)), h('div', { class: 'node-b' }, icon('receive', 24)),
    h('i', { class: 'packet' }), h('i', { class: 'packet' }), h('i', { class: 'packet' }), h('div', { class: 'caption' }, 'Device to device. Nothing is uploaded.'));
  const el = h('div', { class: 'stack-lg' },
    h('div', { class: 'hero' },
      h('div', null,
        h('span', { class: 'eyebrow' }, icon('shield', 16), 'Direct, verified, no account'),
        h('h1', { id: 'page-title', tabindex: -1 }, 'Send files ', h('span', { class: 'gradient-text' }, 'straight to another device.')),
        h('p', { class: 'lede' }, 'No upload, no account, no server that sees your files. Each file is checked with a SHA-256 fingerprint on arrival.')),
      orbit),
    resume,
    h('div', { class: 'choices' },
      h('a', { class: 'choice send', href: '#/send' }, icon('send', 28), h('strong', null, 'Send'), h('span', null, 'Pick files or a folder, then show one QR code.')),
      h('a', { class: 'choice', href: '#/receive' }, icon('receive', 28), h('strong', null, 'Receive'), h('span', null, 'Scan or enter a code, then approve what arrives.'))),
    h('div', { class: 'modecards' }, ...MODES.map((m) => h('a', { class: 'panel modecard', href: '#/send', onclick: () => updatePrefs({ mode: m.id }), style: undefined }, h('h3', null, icon(m.ic, 20), m.name), h('p', null, m.blurb)))),
    h('div', { class: 'facts' },
      h('div', { class: 'fact' }, h('h3', null, 'Direct, not uploaded'), h('p', null, 'Files go device to device over an encrypted WebRTC connection. FlashDrop has no server that can see them.')),
      h('div', { class: 'fact' }, h('h3', null, 'You approve everything'), h('p', null, 'Nothing is saved until you accept, and every file is checked against a SHA-256 fingerprint.')),
      h('div', { class: 'fact' }, h('h3', null, 'Honest about speed'), h('p', null, 'Speeds shown are measured on your devices. FlashDrop cannot go faster than your network and hardware allow.'))),
    h('div', { class: 'row' }, install, installNote, offline));
  const update = () => {
    const s = state.session;
    resume.hidden = !s && !state.hub;
    clear(resume);
    if (s || state.hub) resume.append(icon('link'), h('span', null, `A ${state.hub || s?.role === 'send' ? 'sending' : 'receiving'} session is open. `, h('a', { href: state.hub || s?.role === 'send' ? '#/send' : '#/receive' }, 'Continue')));
    offline.textContent = navigator.serviceWorker?.controller ? 'Ready to open offline on this device.' : 'Offline copy is still being prepared on this device.';
    const kind = installer.kind();
    install.hidden = kind !== 'prompt';
    installNote.hidden = kind === 'prompt' || kind === 'unavailable';
    installNote.textContent = kind === 'installed' ? 'FlashDrop is installed on this device.' : kind === 'ios-manual' ? 'To install on iPhone or iPad: tap Share, then Add to Home Screen.' : '';
  };
  return { el, update };
}

/* ------------------------------------------------------------------ send */
const SENDER_BUSY = ['creating', 'waiting', 'joined', 'accepted', 'connecting'];
const SLOT_TEXT: Record<Slot['status'], string> = {
  requested: 'Wants to join', approving: 'Approved, connecting…', pairing: 'Connecting…', connected: 'Connected', 'waiting-slot': 'Waiting for a free slot', starting: 'Starting…', transferring: 'Receiving',
  paused: 'Paused', completed: 'Delivered and verified', failed: 'Failed', rejected: 'Declined', cancelled: 'Cancelled', removed: 'Removed',
};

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
  empty.append(icon('send', 32), h('strong', null, 'Drop files or folders here, or paste them'), h('span', { class: 'muted' }, 'or'), h('div', { class: 'row' }, addBtn, dirBtn), pick, pickDir);
  ['dragenter', 'dragover'].forEach((ev) => empty.addEventListener(ev, (e) => { e.preventDefault(); empty.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => empty.addEventListener(ev, (e) => { e.preventDefault(); empty.classList.remove('over'); }));
  empty.addEventListener('drop', (e) => { if ((e as DragEvent).dataTransfer) void addDropped((e as DragEvent).dataTransfer!); });
  const onPaste = (e: ClipboardEvent) => {
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    const files = Array.from(e.clipboardData?.files ?? []);
    if (files.length) { e.preventDefault(); addPasted(files); toast(`Added ${files.length} pasted item${files.length === 1 ? '' : 's'}.`); }
  };
  document.addEventListener('paste', onPaste);

  // mode, options
  const modeNote = h('p', { class: 'muted small', id: 'mode-note' });
  const modeBtns = MODES.map((m) => h('button', { type: 'button', id: `mode-${m.id}`, 'aria-pressed': 'false', onclick: () => { updatePrefs({ mode: m.id }); update(); } }, m.name));
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Transfer mode' }, ...modeBtns);
  const multi = h('input', { type: 'checkbox', id: 'opt-multi' });
  multi.onchange = () => updatePrefs({ multi: multi.checked });
  const multiRow = h('div', { class: 'switch' }, multi, h('div', null, h('label', { for: 'opt-multi', class: 'label' }, 'Allow several receivers with one QR code'), h('p', { class: 'muted small' }, 'You approve each device that asks to join. Every receiver gets its own connection and progress.')));

  const makeBtn = h('button', { class: 'btn primary', id: 'make-qr' }, 'Create QR code');
  const queueBtn = h('button', { class: 'btn', id: 'queue-btn', hidden: true, onclick: () => { queueBatch(selection.items.slice()); selection.items.length = 0; toast('Added to the queue. It sends after the current transfer.'); update(); } }, 'Add to queue');
  const clearBtn = h('button', { class: 'btn ghost', onclick: () => { selection.items.length = 0; update(); } }, 'Clear list');
  const journalText = h('span', null);
  const journalNote = h('div', { class: 'notice', hidden: true, id: 'send-journal' }, journalText,
    h('button', { class: 'btn small', onclick: () => { clearJournal(); journalNote.hidden = true; } }, 'Dismiss'));
  const filesSection = h('div', { class: 'stack' }, journalNote, empty, list, total, h('div', { class: 'row' }, makeBtn, queueBtn, clearBtn));

  const code = codePanel('link');
  const restartBtn = h('button', { class: 'btn ghost', id: 'restart', onclick: () => { endSession(); update(); } }, 'Start over');
  const retryBtn = h('button', { class: 'btn primary', id: 'retry-btn', hidden: true, onclick: () => { retryLast(); update(); } }, icon('refresh', 18), 'Try again with the same files');
  const connStatus = h('p', { class: 'label', role: 'status', id: 'send-status' });
  const w = wire();
  const qrStep = h('div', { class: 'stack', id: 'qr-step' }, h('h3', null, 'Let the receiver scan this QR code'), h('p', { class: 'muted' }, 'On the other device, open FlashDrop, tap Receive, and scan this code once. The receiver then approves the files and everything else happens automatically.'), code.el);

  // local mode (two codes)
  const lcode = codePanel('local');
  let reply = null as unknown as HTMLTextAreaElement; // created when Local mode is used
  const replyHolder = h('div');
  const replyBtn = h('button', { class: 'btn primary', id: 'local-connect', onclick: () => { const ls = state.session?.pairing as LocalSender | undefined; if (ls && ls.applyAnswer && reply) void ls.applyAnswer(reply.value).then(update); } }, 'Connect');
  const replyScan = h('a', { class: 'btn', href: '#/scan' }, icon('scan'), 'Scan reply code');
  const localStep = h('div', { class: 'stack', id: 'local-step', hidden: true }, h('h3', null, '1. Show this code to the receiver'), h('p', { class: 'muted' }, 'On the receiving device choose Receive, then Local. Scan or paste this code there.'), lcode.el, h('h3', null, '2. Enter the reply code'), replyHolder, h('div', { class: 'row' }, replyBtn, replyScan));

  const conn = h('div', { class: 'panel stack' }, h('div', { class: 'row spread' }, h('h2', null, 'Connect'), restartBtn), w.el, connStatus, qrStep, localStep, retryBtn);
  const tv = transferView();
  const msgs = messagesPanel();
  const pingBtn = h('button', { class: 'btn small', onclick: () => pingPeer() }, icon('activity', 16), 'Measure latency');
  const queueNote = h('p', { class: 'muted small', hidden: true });
  const xfer = h('div', { class: 'panel stack' }, h('h2', null, 'Transfer'), tv.el, queueNote, h('div', { class: 'row' }, pingBtn), h('h3', null, 'Messages'), msgs.el);

  // multi-receiver dashboard
  const hubCode = codePanel('lobby');
  const hubStatus = h('p', { class: 'label', role: 'status', id: 'hub-status' });
  const hubStats = h('div', { class: 'stats' });
  const hubGraph = h('div');
  const hubSlots = h('div', { class: 'slots', id: 'hub-slots' });
  const hubClose = h('button', { class: 'btn', onclick: () => { state.hub?.closeLobby(); update(); } }, 'Stop accepting new devices');
  const hubEnd = h('button', { class: 'btn danger', onclick: () => { endSession(); update(); } }, icon('x'), 'End everything');
  const pairNote = h('p', { class: 'notice warn', id: 'pair-note' }, 'Six-digit pairing is disabled until an audited PAKE is integrated and verified. Use the QR code instead; it establishes the end-to-end encrypted session.');
  const pairBox = h('div', { class: 'stack', id: 'pair-box', hidden: true }, pairNote);
  const hubRetry = h('button', { class: 'btn primary', hidden: true, onclick: () => { retryLast(); update(); } }, icon('refresh', 18), 'Try again');
  const hubPanel = h('div', { class: 'panel stack', hidden: true, id: 'hub-panel' }, h('div', { class: 'row spread' }, h('h2', null, 'Several receivers'), h('div', { class: 'row' }, hubClose, hubEnd)), hubStatus, hubRetry, h('div', { id: 'hub-qr' }, hubCode.el), pairBox, hubStats, hubGraph, hubSlots);

  makeBtn.onclick = () => {
    if (!selection.items.length) return;
    const s = state.session;
    if (s?.role === 'send' && s.pairing.phase === 'connected') {
      sendMore(selection.items.slice());
      selection.items.length = 0;
      return update();
    }
    const items = selection.items.slice();
    if (state.prefs.mode === 'local') beginLocalSend(items);
    else if (state.prefs.multi) beginLobbySend(items);
    else beginSend(items, state.prefs.mode);
    update();
  };
  const timer = setInterval(() => update(), 1000);

  function slotRow(sl: Slot): HTMLElement {
    const p = sl.progress;
    const pct = p && p.total ? Math.round(((sl.status === 'completed' ? p.total : p.bytes) / p.total) * 100) : 0;
    const bad = sl.status === 'failed' || sl.status === 'rejected' || sl.status === 'removed' || sl.status === 'cancelled';
    const btns: Node[] = [];
    const id = sl.id;
    const hub = state.hub!;
    if (sl.status === 'requested') btns.push(h('button', { class: 'btn small primary', onclick: () => { hub.approve(id); update(); } }, icon('check', 16), 'Approve'), h('button', { class: 'btn small danger', onclick: () => { hub.reject(id); update(); } }, 'Decline'));
    else if (sl.status === 'transferring') btns.push(h('button', { class: 'btn small', onclick: () => { hub.pause(id); update(); } }, icon('pause', 16), 'Pause'));
    else if (sl.status === 'paused') btns.push(h('button', { class: 'btn small', onclick: () => { hub.resume(id); update(); } }, icon('play', 16), 'Resume'));
    if (!['requested', 'completed', 'failed', 'rejected', 'removed', 'cancelled'].includes(sl.status)) btns.push(h('button', { class: 'btn small danger', 'aria-label': `Remove ${sl.name}`, onclick: () => { hub.remove(id); update(); } }, icon('x', 16), 'Remove'));
    return h('div', { class: 'slot' },
      h('div', { class: 'row spread' }, h('strong', null, sl.name), h('span', { class: `badge ${sl.status === 'completed' ? 'ok' : bad ? 'bad' : ''}` }, SLOT_TEXT[sl.status]), ...(sl.slow ? [h('span', { class: 'badge warn' }, 'slow')] : [])),
      p ? h('div', { class: 'bar', role: 'progressbar', 'aria-label': `Progress for ${sl.name}`, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct }, (() => { const i = h('i'); i.style.width = `${pct}%`; return i; })()) : null,
      p ? h('div', { class: 'muted small' }, `${formatBytes(sl.status === 'completed' ? p.total : p.bytes)} of ${formatBytes(p.total)}${sl.status === 'transferring' && p.rate ? ` · ${formatSpeed(p.rate)}` : ''}${p.rtt !== null ? ` · ${p.rtt} ms` : ''}`) : null,
      sl.pairing ? h('div', { class: 'muted small' }, securityLabel(sl.pairing)) : null,
      sl.error && bad ? h('div', { class: 'notice bad', role: 'alert' }, sl.error) : null,
      btns.length ? h('div', { class: 'row' }, ...btns) : null);
  }

  function update() {
    clear(list);
    selection.items.forEach((it, i) => list.append(fileRow(it.path.join('/'), it.file.size, it.file.type, h('span', { class: 'row' }, previewButton(it.file, it.path[it.path.length - 1]), h('button', { class: 'btn small ghost icon-btn', 'aria-label': `Remove ${it.path.join('/')}`, onclick: () => { selection.items.splice(i, 1); update(); } }, icon('x', 18))))));
    list.hidden = !selection.items.length;
    total.hidden = !selection.items.length;
    clearBtn.hidden = !selection.items.length;
    total.textContent = `${selection.items.length} item${selection.items.length === 1 ? '' : 's'}, ${formatBytes(selectionTotal())}`;
    const mode = state.prefs.mode;
    modeBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(MODES[i].id === mode)));
    modeNote.textContent = MODES.find((m) => m.id === mode)!.blurb;
    multiRow.hidden = mode === 'local';
    multi.checked = state.prefs.multi && mode !== 'local';

    const hub = state.hub;
    const s = state.session?.role === 'send' ? state.session : null;
    const sp = s?.pairing as SenderPairing | undefined;
    const phase = sp?.phase;
    const connected = phase === 'connected';
    const busy = !!hub || (!!phase && SENDER_BUSY.includes(phase));
    makeBtn.textContent = connected ? 'Send to this device' : mode === 'local' ? 'Create local code' : state.prefs.multi ? 'Open lobby (one QR, many devices)' : 'Create QR code';
    makeBtn.disabled = !selection.items.length || busy;
    const j = busy || state.session ? [] : loadJournal();
    journalNote.hidden = !j.length;
    if (j.length) {
      const diff = mismatches(j, selection.items);
      journalText.textContent = diff.length
        ? `A send did not finish. To resume, select these again (missing or changed): ${diff.slice(0, 5).join(', ')} `
        : 'These match the unfinished send. Connect to the receiver again to resume. ';
    }
    const running = !!s?.progress && ['transferring', 'paused', 'awaiting-approval'].includes(s.progress.state);
    queueBtn.hidden = !(connected && running && selection.items.length);
    conn.hidden = !s;
    xfer.hidden = !s || !s.progress;
    queueNote.hidden = !s?.queue.length;
    queueNote.textContent = s?.queue.length ? `${s.queue.length} more batch${s.queue.length === 1 ? '' : 'es'} queued. They send one after another over this connection.` : '';

    if (s && sp) {
      const local = s.mode === 'local';
      const ls = s.pairing as unknown as LocalSender;
      qrStep.hidden = local || !(phase === 'creating' || phase === 'waiting');
      localStep.hidden = !local || !((phase as string) === 'code' || (phase as string) === 'creating' || (phase as string) === 'connecting');
      if (local) {
        if (!reply) { reply = h('textarea', { id: 'local-reply', placeholder: 'Paste the receiver’s reply code here (starts with FDL1.)', 'aria-label': 'Reply code from the receiver' }); replyHolder.append(reply); }
        void lcode.set(ls.offerCode, 0);
        if (localInbox.code && (phase as string) === 'code') { reply.value = localInbox.code; localInbox.code = null; void ls.applyAnswer(reply.value); }
        replyBtn.disabled = (phase as string) !== 'code';
      } else void code.set(phase === 'waiting' ? sp.link : '', sp.remainingMs());
      const name = peerLabel(s);
      const via = connected && sp.connectionPath === 'relay' ? ' through a relay server (still end-to-end encrypted)' : connected && sp.connectionPath === 'direct' ? ' over a verified direct connection' : '';
      const txt =
        phase === 'creating' ? (local ? 'Gathering local network addresses…' : 'Creating a secure connection…') :
        (phase as string) === 'code' ? 'Waiting for the receiver’s reply code.' :
        phase === 'waiting' ? 'Waiting for the receiver to scan this QR code.' :
        phase === 'joined' ? 'The receiver scanned the code. Waiting for them to accept…' :
        phase === 'accepted' || phase === 'connecting' ? `${name === 'the other device' ? 'The receiver' : name} accepted. Connecting…` :
        phase === 'connected' ? `Connected to ${name}${via}.` :
        phase === 'rejected' || phase === 'failed' ? sp.error : 'Disconnected.';
      const bad = phase === 'failed' || phase === 'rejected';
      connStatus.textContent = `${securityLabel(s.pairing)}. ` + txt + (!bad && local && ls.error ? ` ${ls.error}` : '');
      connStatus.className = bad ? 'notice bad' : 'label';
      w.set(bad ? 'bad' : connected ? 'linked' : 'idle', 0, name, txt);
      restartBtn.textContent = connected ? 'Disconnect' : bad ? 'Close' : 'Cancel';
      retryBtn.hidden = !bad;
      if (bad && s.mode === 'global') connStatus.textContent = `${sp.error} You can retry, or try Online mode.`;
    } else if (!hub) { retryBtn.hidden = true; qrStep.hidden = false; }

    hubPanel.hidden = !hub;
    if (hub) {
      const st = hub.tick();
      hubCode.set(hub.phase === 'open' ? hub.link : '', hub.remainingMs());
      hubStatus.className = hub.phase === 'failed' ? 'notice bad' : 'label';
      hubStatus.textContent = hub.phase === 'creating' ? 'Opening the lobby…' : hub.phase === 'failed' ? hub.error : hub.phase === 'open' ? `Lobby open. Up to ${hub.maxReceivers} devices; each one needs your approval. ${hub.maxConcurrent} are fed at the same time.` : hub.error || 'The lobby is closed to new devices.';
      hubRetry.hidden = hub.phase !== 'failed';
      hubClose.hidden = hub.phase !== 'open';
      pairBox.hidden = hub.phase !== 'open';
      clear(hubStats);
      const stat = (v: string, l: string) => h('div', { class: 'stat' }, h('b', null, v), h('span', null, l));
      hubStats.append(stat(`${st.active}`, 'Receiving now'), stat(`${st.waiting}`, 'Waiting for a slot'), stat(`${st.completed}`, 'Delivered'), stat(`${st.failed}`, 'Failed'), stat(st.rate ? formatSpeed(st.rate) : '–', 'Combined speed (measured)'), stat(st.peak ? formatSpeed(st.peak) : '–', 'Peak combined'));
      hubGraph.replaceChildren(sparkline(st.samples, 240, 48, 'Combined speed over time'));
      clear(hubSlots);
      if (!hub.slots.length) hubSlots.append(h('p', { class: 'muted' }, 'No devices yet. Ask receivers to scan the QR code.'));
      hub.slots.forEach((sl) => hubSlots.append(slotRow(sl)));
      qrStep.hidden = true;
    }
    tv.update(s);
    msgs.update(s);
  }
  const el = page('Send files', 'Choose what to send, then show one QR code. Nothing leaves your device until the receiver accepts.',
    h('div', { class: 'stack' }, seg, modeNote, multiRow), filesSection, conn, hubPanel, xfer);
  update();
  return { el, update, destroy: () => { clearInterval(timer); document.removeEventListener('paste', onPaste); tv.destroy(); } };
}

/* --------------------------------------------------------------- receive */
export function receiveScreen(): Screen {
  const err = h('div', { class: 'notice bad', role: 'alert', hidden: true, id: 'recv-error' });
  const scanBtn = h('a', { class: 'btn primary', href: '#/scan', id: 'scan-btn' }, icon('scan'), 'Scan sender QR');
  const codeIn = h('input', { type: 'text', id: 'code-input', placeholder: 'Paste the full QR pairing link here', 'aria-label': 'Pairing code', autocomplete: 'off' });
  const codeBtn = h('button', { class: 'btn', id: 'code-go', onclick: () => useCode(codeIn.value) }, 'Join');
  const pairHelp = h('p', { class: 'notice warn' }, 'Six-digit pairing is disabled until an audited PAKE is integrated and verified. Scan the QR code or paste the full pairing link instead.');
  const localBtn = h('button', { class: 'btn', id: 'local-start', onclick: () => { beginLocalReceive(); update(); } }, icon('wifi', 18), 'Local mode (no internet)');
  const step1 = h('div', { class: 'panel stack' }, h('h2', null, 'Scan the sender’s QR code'), h('p', { class: 'muted' }, 'On the sender’s device, open Send, choose files and show the QR code. Scan it once with this device, or paste the full QR pairing link. You will see what is being sent and can accept or reject it.'), err,
    h('div', { class: 'row' }, scanBtn), h('details', { class: 'faq' }, h('summary', null, 'Camera not working? Paste a QR pairing link or use Local mode'), h('div', { class: 'stack' }, h('div', { class: 'row' }, codeIn, codeBtn), pairHelp, h('p', { class: 'muted small' }, 'No internet? If both devices are on the same Wi-Fi, use Local mode and exchange two codes.'), localBtn)));
  function useCode(text: string) {
    try {
      const r = parseScan(text.trim());
      if (r.kind === 'lobby') state.pendingLobby = r.info; else state.pendingJoin = r.info;
      codeIn.value = '';
      update();
    } catch (e) {
      err.hidden = false;
      err.textContent = e instanceof LinkError ? e.message : 'That is not a FlashDrop pairing code.';
    }
  }

  // local mode
  let lin = null as unknown as HTMLTextAreaElement; // created when Local mode is chosen
  const lgo = h('button', { class: 'btn primary', id: 'local-answer', onclick: () => { const lr = state.session?.pairing as LocalReceiver | undefined; if (lr?.start && lin) void lr.start(lin.value).then(update); } }, 'Create reply code');
  const lscan = h('a', { class: 'btn', href: '#/scan' }, icon('scan'), 'Scan sender code');
  const lout = codePanel('local');
  const lstatus = h('p', { class: 'label', role: 'status' });
  const linHolder = h('div');
  const localPanel = h('div', { class: 'panel stack', hidden: true, id: 'recv-local' }, h('div', { class: 'row spread' }, h('h2', null, 'Local mode'), h('button', { class: 'btn ghost', onclick: () => { endSession(); update(); } }, 'Cancel')),
    h('h3', null, '1. Enter the sender’s code'), linHolder, h('div', { class: 'row' }, lgo, lscan), h('h3', null, '2. Show this reply code to the sender'), lout.el, lstatus);

  const lobbyPanel = h('div', { class: 'panel stack', hidden: true, id: 'recv-lobby' }, h('h2', null, 'Waiting for the sender'), h('p', { class: 'muted', id: 'lobby-status', role: 'status' }), h('div', { class: 'row' }, h('button', { class: 'btn', id: 'lobby-cancel', onclick: () => { cancelLobbyWait(); update(); } }, 'Cancel')));

  const joining = h('div', { class: 'panel stack', hidden: true, id: 'recv-joining' }, h('h2', null, 'Checking the transfer…'), h('p', { class: 'muted' }, 'Getting the details from the sender.'));
  const reqFrom = h('p', { class: 'label', id: 'review-from' });
  const reqList = h('ul', { class: 'files', id: 'review-files' });
  const reqMore = h('p', { class: 'muted small', hidden: true });
  const reqWarn = h('div', { class: 'notice warn', hidden: true });
  const reqStore = h('p', { class: 'muted small' });
  const reqExpiry = h('p', { class: 'muted small', id: 'review-expiry' });
  const reqMode = h('p', { class: 'muted small' });
  const acceptBtn = h('button', { class: 'btn primary', id: 'accept-btn' }, icon('check'), 'Accept');
  const rejectBtn = h('button', { class: 'btn danger', id: 'reject-btn', onclick: () => declineTransfer() }, icon('x'), 'Reject');
  const review = h('div', { class: 'panel stack', hidden: true, id: 'recv-review' }, h('h2', null, 'Incoming files'), reqFrom, reqMode, reqWarn, reqList, reqMore, reqStore, reqExpiry, h('div', { class: 'row' }, acceptBtn, rejectBtn));

  acceptBtn.onclick = async () => {
    const s = state.session;
    const rp = s?.role === 'receive' ? (s.pairing as ReceiverPairing) : null;
    const man = rp?.manifest;
    if (!s || !man || rp?.phase !== 'review') return;
    let sink: Sink;
    const memSink = () => createFallbackSink(memLimit(), (f) => { s.saved = [...s.saved, f]; update(); }, { store: recoveryOn(state.settings) ? recoveryStore() : null, peer: peerLabel(s) });
    const viaStorage = forceStorage(state.settings);
    try {
      if (viaStorage) sink = await memSink();
      else if (man.count === 1 && supportsSaveFilePicker()) sink = await createFileSink(man.files[0].path[man.files[0].path.length - 1]);
      else if (man.count > 1 && supportsDirectoryPicker()) sink = await createDirectorySink();
      else sink = await memSink();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') { toast('Choose a save location to accept, or reject.', 'info'); return; }
      sink = await memSink();
    }
    acceptTransfer(sink);
    update();
  };

  // further offers on an open connection (also every transfer in Local mode)
  const reqList2 = h('ul', { class: 'files' });
  const reqFrom2 = h('p', { class: 'label' });
  const reqWarn2 = h('div', { class: 'notice warn', hidden: true });
  const reqStore2 = h('p', { class: 'muted small' });
  const disk2 = h('p', { class: 'muted small' });
  const acceptBtn2 = h('button', { class: 'btn primary', id: 'accept-more' }, icon('check'), 'Accept and choose where to save');
  const declineBtn2 = h('button', { class: 'btn danger', onclick: () => declineIncoming() }, icon('x'), 'Decline');
  const request = h('div', { class: 'panel stack', hidden: true, id: 'recv-request' }, h('h2', null, 'Incoming files'), reqFrom2, reqWarn2, reqList2, reqStore2, disk2, h('div', { class: 'row' }, acceptBtn2, declineBtn2));
  acceptBtn2.onclick = async () => {
    const s = state.session;
    const o = s?.incoming;
    if (!s || !o) return;
    let sink: Sink;
    const fallback = () => createFallbackSink(memLimit(), (f) => { s.saved = [...s.saved, f]; update(); }, { store: recoveryOn(state.settings) ? recoveryStore() : null, peer: peerLabel(s) });
    try {
      if (forceStorage(state.settings)) sink = await fallback();
      else if (o.files.length === 1 && supportsSaveFilePicker()) sink = await createFileSink(o.files[0].name);
      else if (o.files.length > 1 && supportsDirectoryPicker()) sink = await createDirectorySink();
      else sink = await fallback();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') { toast('Choose a save location to accept, or decline.', 'info'); return; }
      sink = await fallback();
    }
    acceptIncoming(sink);
  };

  const w = wire();
  const status = h('p', { class: 'label', role: 'status', id: 'recv-status' });
  const connecting = h('div', { class: 'panel stack', hidden: true }, h('div', { class: 'row spread' }, h('h2', null, 'Connecting'), h('button', { class: 'btn ghost', onclick: () => { endSession(); update(); } }, 'Cancel')), w.el, status);
  const retry = h('button', { class: 'btn', id: 'recv-retry', hidden: true, onclick: () => { endSession(); update(); } }, 'Start over');
  const tv = transferView();
  const msgs = messagesPanel();
  const pingBtn = h('button', { class: 'btn small', onclick: () => pingPeer() }, icon('activity', 16), 'Measure latency');
  const xfer = h('div', { class: 'panel stack' }, h('h2', null, 'Transfer'), tv.el, h('div', { class: 'row' }, pingBtn), h('h3', null, 'Messages'), msgs.el);
  let diskKey = '';

  const timer = setInterval(() => update(), 1000);
  function update() {
    if (state.pendingLobby) { const j = state.pendingLobby; state.pendingLobby = null; beginLobbyJoin(j); }
    if (state.pendingJoin) { const j = state.pendingJoin; state.pendingJoin = null; beginJoin(j); }
    if (localInbox.code && !state.session) { beginLocalReceive(); }
    const s = state.session?.role === 'receive' ? state.session : null;
    const lw = state.lobbyWait;
    const local = s?.mode === 'local';
    const rp = s?.pairing as ReceiverPairing | undefined;
    const phase = s?.pairing.phase;
    const ended = !s || phase === 'failed' || phase === 'declined' || phase === 'closed';
    step1.hidden = !ended || (!!lw && lw.phase !== 'failed' && lw.phase !== 'rejected');
    err.hidden = !((s && (phase === 'failed' || phase === 'declined')) || (lw && (lw.phase === 'failed' || lw.phase === 'rejected')) || err.textContent);
    if (s && (phase === 'failed' || phase === 'declined')) err.textContent = phase === 'declined' ? 'You rejected the transfer. Nothing was received.' : s.pairing.error;
    else if (lw && (lw.phase === 'failed' || lw.phase === 'rejected')) err.textContent = lw.error;
    else if (!s && !lw && err.textContent && !err.dataset.keep) { /* keep a code error visible until the next action */ }
    lobbyPanel.hidden = !(lw && (lw.phase === 'claiming' || lw.phase === 'waiting'));
    (document.getElementById('lobby-status') ?? h('p')).textContent = lw?.phase === 'claiming' ? 'Asking to join…' : 'Waiting for the sender to approve this device. Keep this page open.';
    joining.hidden = phase !== 'joining';
    review.hidden = phase !== 'review';
    const connected = phase === 'connected';
    localPanel.hidden = !(local && ['idle', 'answer', 'connecting'].includes(phase ?? ''));
    connecting.hidden = !(!local && (phase === 'accepted' || phase === 'connecting'));
    const approvalPending = !!s?.incoming && s.progress?.state === 'awaiting-approval' && !s.approval;
    request.hidden = !(connected && approvalPending);
    xfer.hidden = !(connected && s?.progress && s.incoming && s.progress.state !== 'awaiting-approval');
    retry.hidden = !(s && (phase === 'failed'));

    if (local && s) {
      if (!lin) { lin = h('textarea', { id: 'local-offer', placeholder: 'Paste the sender’s code here (starts with FDL1.)', 'aria-label': 'Code from the sender' }); linHolder.append(lin); }
      const lr = s.pairing as unknown as LocalReceiver;
      if (localInbox.code && phase === 'idle') { lin.value = localInbox.code; localInbox.code = null; void lr.start(lin.value).then(update); }
      lgo.disabled = phase !== 'idle';
      void lout.set(lr.answerCode, 0);
      lstatus.textContent = phase === 'idle' ? (lr.error || 'Paste or scan the code the sender shows.') : phase === 'answer' ? 'Now show this reply code to the sender. They enter it and the devices connect.' : 'Connecting…';
    }

    const man = rp?.manifest;
    if (rp && man && phase === 'review') {
      reqFrom.textContent = `${man.senderName} wants to send you ${man.count} item${man.count === 1 ? '' : 's'} (${formatBytes(man.total)}).`;
      reqMode.textContent = s?.mode === 'global' ? 'Global Direct: this transfer only goes device to device, never through a relay.' : '';
      clear(reqList);
      man.files.forEach((f) => reqList.append(fileRow(f.path.join('/'), f.size, f.type)));
      reqMore.hidden = !man.truncated;
      reqMore.textContent = man.truncated ? `…and ${man.count - man.files.length} more item${man.count - man.files.length === 1 ? '' : 's'} not listed here.` : '';
      const exe = man.files.filter((f) => isPotentiallyExecutable(f.path[f.path.length - 1])).length;
      reqWarn.hidden = !exe;
      reqWarn.textContent = exe ? `${exe} item${exe === 1 ? ' is a' : 's are'} program file${exe === 1 ? '' : 's'}. FlashDrop never opens received files. Only open them if you trust the sender.` : '';
      const direct = !forceStorage(state.settings) && (man.count === 1 ? supportsSaveFilePicker() : supportsDirectoryPicker());
      const opfs = !direct && supportsOpfs();
      const tooBig = !direct && !opfs && man.total > memLimit();
      reqStore.textContent = direct ? 'You will choose where to save. Files stream to disk.' : opfs ? (recoveryOn(state.settings) ? 'Files are written to this browser’s private storage as they arrive, so an interrupted transfer can continue later. Then you save them. Free space is checked when you accept.' : 'Files are written to this browser’s private storage as they arrive, then you save them. Free space is checked when you accept.') : `This browser holds files in memory (up to ${formatBytes(memLimit())}), then you save them.`;
      acceptBtn.disabled = tooBig;
      if (tooBig) { reqWarn.hidden = false; reqWarn.textContent = `This transfer is bigger than this browser can hold (${formatBytes(memLimit())}). Use Chrome or Edge on a computer to receive it straight to disk, or ask the sender to send fewer files at a time.`; }
      const left = rp.remainingMs();
      reqExpiry.textContent = left > 0 ? `This request expires in ${formatDuration(left / 1000)}. Nothing is transferred until you accept.` : 'This request has expired.';
    }
    const o = s?.incoming;
    if (s && o && approvalPending) {
      reqFrom2.textContent = `${peerLabel(s)} wants to send ${o.files.length} item${o.files.length === 1 ? '' : 's'} (${formatBytes(o.total)}).`;
      clear(reqList2);
      o.files.slice(0, 200).forEach((f) => reqList2.append(fileRow(f.path.join('/'), f.size, f.type)));
      const exe = o.files.filter((f) => isPotentiallyExecutable(f.name)).length;
      reqWarn2.hidden = !exe;
      reqWarn2.textContent = exe ? `${exe} program file${exe === 1 ? '' : 's'}. Only open them if you trust the sender.` : '';
      const direct = !forceStorage(state.settings) && (o.files.length === 1 ? supportsSaveFilePicker() : supportsDirectoryPicker());
      const tooBig = !direct && o.total > memLimit();
      reqStore2.textContent = direct ? 'You will choose where to save.' : `This browser holds files in memory (up to ${formatBytes(memLimit())}).`;
      acceptBtn2.disabled = tooBig || !!s.preparing;
      if (s.preparing) reqStore2.textContent = 'Checking the part of this transfer that is already stored on this device… this can take a little while for large files.';
      if (diskKey !== o.id) { diskKey = o.id; void storageHint(o.total).then((hint) => { disk2.textContent = hint.available === null ? '' : `Browser storage estimate: about ${formatBytes(hint.available)} available${hint.enough === false ? ', which may not be enough for this transfer' : ''}. This is approximate; your real free disk space is what matters when saving to disk.`; }); }
    }
    if (s && rp && !local && (phase === 'accepted' || phase === 'connecting')) {
      const txt = `Connecting to ${rp.senderName || 'the sender'}…`;
      status.textContent = s ? `${securityLabel(s.pairing)}. ${txt}` : txt;
      w.set('idle', 0, rp.senderName, txt);
    }
    tv.update(s);
    msgs.update(s);
  }
  const el = page('Receive files', 'Scan the sender’s QR code once, check what is being sent, and press Accept.', step1, lobbyPanel, localPanel, joining, review, connecting, request, retry, xfer);
  update();
  return { el, update, destroy: () => { clearInterval(timer); tv.destroy(); } };
}

/* ------------------------------------------------------------------ pair */
export function pairScreen(): Screen {
  const status = h('div', { class: 'panel stack' });
  const update = () => {
    clear(status);
    const s = state.session;
    const ph = s?.pairing.phase;
    status.append(h('h2', null, 'Current connection'));
    status.append(s ? h('p', null, `${s.role === 'send' ? 'Sending' : 'Receiving'} (${s.mode}): ${ph === 'connected' ? `connected to ${peerLabel(s)}` : ph === 'failed' ? `failed. ${s.pairing.error}` : 'waiting to connect'}. ${securityLabel(s.pairing)}.`) : state.hub ? h('p', null, `Lobby ${state.hub.phase}, ${state.hub.slots.length} device${state.hub.slots.length === 1 ? '' : 's'}.`) : h('p', { class: 'muted' }, 'No connection yet. Start with Send or Receive.'));
    if (s || state.hub) status.append(h('div', { class: 'row' }, h('a', { class: 'btn', href: s?.role === 'receive' ? '#/receive' : '#/send' }, 'Open'), h('button', { class: 'btn danger', onclick: () => endSession() }, 'Disconnect')));
  };
  const el = page('How pairing works', 'Three ways to connect, one idea: the files never touch a server.',
    h('div', { class: 'modecards' }, ...MODES.map((m) => h('div', { class: 'panel modecard' }, h('h3', null, icon(m.ic, 20), m.name), h('p', null, m.blurb)))),
    h('ol', { class: 'steps' },
      h('li', null, h('div', null, h('h3', null, 'Sender shows a QR code or code'), h('p', { class: 'muted' }, 'Choose files on Send and create the code.'))),
      h('li', null, h('div', null, h('h3', null, 'Receiver scans or pastes it'), h('p', { class: 'muted' }, 'The receiver sees file names and sizes. Nothing is transferred yet.'))),
      h('li', null, h('div', null, h('h3', null, 'Receiver presses Accept'), h('p', { class: 'muted' }, 'The devices connect by themselves. With several receivers, the sender approves each device too.'))),
      h('li', null, h('div', null, h('h3', null, 'Files go device to device'), h('p', { class: 'muted' }, 'Each file is verified with SHA-256. Online and Global Direct codes work once and expire after a few minutes.')))),
    h('div', { class: 'row' }, h('a', { class: 'btn primary', href: '#/send' }, icon('send'), 'Send'), h('a', { class: 'btn', href: '#/receive' }, icon('receive'), 'Receive')), status);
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
    if (text.startsWith('FDL1.')) {
      // a Local mode code: a sender waiting for a reply code takes it as the reply, otherwise it is a sender code
      done = true;
      localInbox.code = text;
      const s = state.session;
      return go(s?.role === 'send' && s.mode === 'local' ? '/send' : '/receive');
    }
    try {
      const r = parseScan(text);
      done = true;
      if (r.kind === 'lobby') state.pendingLobby = r.info; else state.pendingJoin = r.info;
      go('/receive');
    } catch (e) {
      bad.hidden = false;
      bad.textContent = e instanceof Error ? e.message : 'That is not a FlashDrop QR code.';
    }
  }, (m) => { bad.hidden = false; bad.textContent = m; msg.textContent = 'Camera unavailable.'; }).then((s) => { sc = s; if (!bad.hidden) return; msg.textContent = 'Point the camera at the sender’s QR code.'; });
  const el = page('Scan the sender’s QR code', null, h('div', { class: 'stack' }, h('div', { class: 'scanner' }, video), msg, bad, h('a', { class: 'btn', href: '#/receive' }, 'Back')));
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
    if (!retry.hidden) retry.append(icon('info'), h('span', null, 'The connection did not survive, so a new one is needed. If the receiving device kept the part it already had (see Recovery), only the rest is sent. ', h('button', { class: 'btn small', onclick: () => { retryLast(); } }, 'Reconnect and send again')));
    tv.update(s);
  };
  const el = page('Active transfer', null, emptyEl, wrap);
  update();
  return { el, update, destroy: () => tv.destroy() };
}
