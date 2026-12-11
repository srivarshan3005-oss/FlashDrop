import { h, icon, toast, clear } from './dom';
import { drawQr } from './qr';
import { formatBytes, formatDuration, formatSpeed } from '../core/format';
import { isPotentiallyExecutable } from '../core/sanitize';
import type { SendItem, Progress, TransferState } from '../core/transfer';
import { notify, peerLabel, sendTextMessage, type Session } from '../app/session';
import { sparkline } from './graph';
import { mergeSelection, pastedName } from '../core/selection';

export interface Screen {
  el: HTMLElement;
  update?: () => void;
  destroy?: () => void;
}

/* ------------------------------------------------------------------ wire */
export type WireStatus = 'idle' | 'linked' | 'live' | 'ok' | 'bad';

export function wire() {
  const remote = h('span', null, 'Other device');
  const local = h('span', null, 'This device');
  const nLocal = h('div', { class: 'node' }, h('div', { class: 'dot' }, icon('home', 22)), local);
  const nRemote = h('div', { class: 'node' }, h('div', { class: 'dot' }, icon('receive', 22)), remote);
  const fill = h('div', { class: 'fill' });
  const line = h('div', { class: 'line idle' }, fill);
  const el = h('div', { class: 'wire', role: 'img', 'aria-label': 'Connection between this device and the other device' }, nLocal, line, nRemote);
  return {
    el,
    set(status: WireStatus, pct: number, remoteName: string, label: string) {
      remote.textContent = remoteName || 'Other device';
      line.className = `line ${status === 'idle' ? 'idle' : status === 'linked' ? 'linked' : status}`;
      nRemote.className = `node ${status === 'idle' ? '' : status === 'bad' ? 'bad' : status === 'ok' ? 'ok' : 'live'}`;
      nLocal.className = nRemote.className;
      fill.style.width = `${Math.max(0, Math.min(100, pct))}%`;
      el.setAttribute('aria-label', label);
    },
  };
}

/* ------------------------------------------------------------ file picks */
export const selection: { items: SendItem[] } = { items: [] };

/** Add to the selection, skipping exact duplicates (same path, size and modified time). */
function addItems(incoming: SendItem[]) {
  const { merged, skipped } = mergeSelection(selection.items, incoming);
  selection.items.splice(0, selection.items.length, ...merged);
  if (skipped) toast(`${skipped} duplicate${skipped === 1 ? '' : 's'} skipped.`);
  notify();
}

export function addFiles(list: File[], folderRel = false) {
  addItems(list.map((f) => {
    const rel = folderRel ? ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name) : f.name;
    const path = rel.split('/').filter(Boolean);
    return { file: f, path: path.length ? path : [f.name] };
  }));
}

/** Files or images pasted from the clipboard (Ctrl/Cmd+V on the Send screen). */
export function addPasted(files: File[]) {
  addItems(files.map((f) => {
    const name = pastedName(f.type, f.name);
    return { file: name === f.name ? f : new File([f], name, { type: f.type }), path: [name] };
  }));
}

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath: string;
  file?(cb: (f: File) => void, err: (e: unknown) => void): void;
  createReader?(): { readEntries(cb: (e: FsEntry[]) => void, err: (e: unknown) => void): void };
}

async function walk(entry: FsEntry, out: SendItem[], depth = 0): Promise<void> {
  if (depth > 12 || out.length > 10_000) return;
  if (entry.isFile && entry.file) {
    const f = await new Promise<File>((res, rej) => entry.file!(res, rej));
    out.push({ file: f, path: entry.fullPath.split('/').filter(Boolean) });
  } else if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise<FsEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const e of batch) await walk(e, out, depth + 1);
    }
  }
}

export async function addDropped(dt: DataTransfer) {
  const out: SendItem[] = [];
  const entries: FsEntry[] = [];
  for (const it of Array.from(dt.items ?? [])) {
    const e = (it as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null }).webkitGetAsEntry?.();
    if (e) entries.push(e);
  }
  try {
    if (entries.length) for (const e of entries) await walk(e, out);
    else addFiles(Array.from(dt.files));
  } catch {
    toast('Some dropped items could not be read.', 'error');
  }
  if (out.length) addItems(out);
  else notify();
}

export function selectionTotal(items = selection.items) {
  return items.reduce((a, b) => a + b.file.size, 0);
}

export function fileRow(name: string, size: number, type: string, right?: Node | null): HTMLLIElement {
  return h('li', null, icon(name.includes('/') ? 'folder' : 'file', 20), h('div', { class: 'name' }, name, isPotentiallyExecutable(name) ? h('span', { class: 'badge warn' }, ' program file') : null), h('span', { class: 'meta' }, [type, formatBytes(size)].filter(Boolean).join(' · ')), right ?? null);
}

/* ------------------------------------------------------------ code panel */
export function codePanel(kind: 'link' | 'local' | 'lobby' = 'link') {
  const canvas = h('canvas', { width: 320, height: 320, 'aria-label': kind === 'local' ? 'Local pairing code as a QR code' : kind === 'lobby' ? 'Scan this QR code to join this sender (several devices can scan it)' : 'Scan this QR code to pair devices' });
  const qrBox = h('div', { class: 'qr', hidden: true }, canvas);
  const qrNote = h('p', { class: 'muted small', hidden: true }, 'Could not draw the QR code. Start over and try again.');
  const expiry = h('p', { class: 'muted small' });
  const dlg = h('dialog', { 'aria-label': 'Large QR code' });
  const bigCanvas = h('canvas');
  dlg.append(h('div', { class: 'stack' }, h('div', { class: 'qr' }, bigCanvas), h('button', { class: 'btn', onclick: () => dlg.close() }, 'Close')));
  const bigBtn = h('button', { class: 'btn', hidden: true, onclick: async () => { await drawQr(bigCanvas, drawn, Math.min(560, window.innerWidth - 80)); dlg.showModal(); } }, icon('qr'), 'Enlarge QR');
  const copyBtn = h('button', { class: 'btn', hidden: true, id: 'copy-code', onclick: async () => { try { await navigator.clipboard.writeText(drawn); toast('Pairing code copied.'); } catch { toast('Could not copy. Select the code and copy it by hand.', 'error'); } } }, icon('copy'), kind === 'local' ? 'Copy code' : 'Copy pairing code');
  const shareBtn = h('button', { class: 'btn', hidden: true, id: 'share-code', onclick: async () => { try { await navigator.share({ title: 'FlashDrop', text: 'Open this link in FlashDrop to receive files:', url: drawn }); } catch { /* cancelled */ } } }, icon('send'), 'Share invite');
  // The code as text is created only when asked for, so the default screen has no manual code fields.
  const textHolder = h('div', { class: 'stack' });
  const showBtn = h('button', { class: 'btn', hidden: true, id: 'show-code', 'aria-expanded': 'false', onclick: () => {
    const open = textHolder.childElementCount > 0;
    clear(textHolder);
    showBtn.setAttribute('aria-expanded', String(!open));
    showBtn.textContent = open ? 'Show code as text' : 'Hide code text';
    if (!open) { const t = h('textarea', { readonly: true, rows: 3, 'aria-label': kind === 'local' ? 'Local code' : 'Pairing code (the same link as the QR code)' }); t.value = drawn; textHolder.append(t); }
  } }, 'Show code as text');
  const el = h('div', { class: 'codebox' }, qrBox, qrNote, h('div', { class: 'row' }, bigBtn, copyBtn, showBtn, typeof navigator.share === 'function' ? shareBtn : null), textHolder, expiry, dlg);
  let drawn = '';
  return {
    el,
    /** `remainingMs` comes from the signaling server's own clock, so device clock differences do not matter. */
    async set(code: string, remainingMs: number) {
      if (!code) {
        drawn = '';
        qrBox.hidden = true;
        bigBtn.hidden = true;
        copyBtn.hidden = true;
        shareBtn.hidden = true;
        showBtn.hidden = true;
        clear(textHolder);
        qrNote.hidden = true;
        expiry.textContent = 'Preparing your QR code…';
        return;
      }
      if (code !== drawn) {
        drawn = code;
        const ok = code ? await drawQr(canvas, code, 320) : false;
        qrBox.hidden = !ok;
        bigBtn.hidden = !ok;
        copyBtn.hidden = false;
        shareBtn.hidden = kind === 'local';
        showBtn.hidden = false;
        const ta = textHolder.querySelector('textarea');
        if (ta) ta.value = code;
        qrNote.hidden = ok || !code;
      }
      expiry.textContent = kind === 'local' ? 'This code stays valid while both devices keep FlashDrop open. It works only on a shared local network.' : remainingMs > 0 ? `This QR code works for another ${formatDuration(remainingMs / 1000)}${kind === 'link' ? ' and can be scanned once' : ''}.` : 'This QR code has expired. Start over to make a new one.';
    },
  };
}

/* --------------------------------------------------------- transfer view */
const STATE_TEXT: Record<TransferState, string> = {
  'awaiting-approval': 'Waiting for approval',
  transferring: 'Transferring',
  paused: 'Paused',
  completed: 'Finished',
  rejected: 'Declined',
  cancelled: 'Cancelled',
  failed: 'Failed',
};

export function transferView() {
  const w = wire();
  const status = h('p', { class: 'label', role: 'status' });
  const bar = h('div', { class: 'bar', role: 'progressbar', 'aria-label': 'Transfer progress', 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i'));
  const stat = (label: string) => {
    const b = h('b', null, '–');
    return { b, el: h('div', { class: 'stat' }, b, h('span', null, label)) };
  };
  const sDone = stat('Transferred');
  const sSpeed = stat('Speed (measured)');
  const sLeft = stat('Remaining');
  const sEta = stat('Time left');
  const sPeak = stat('Peak (measured)');
  const sRtt = stat('Latency');
  const sChunk = stat('Chunk size');
  const graph = h('div', { class: 'graph' });
  const pathPill = h('span', { class: 'pill', hidden: true });
  const list = h('ul', { class: 'files' });
  const err = h('div', { class: 'notice bad', role: 'alert', hidden: true });
  const pauseBtn = h('button', { class: 'btn' });
  const cancelBtn = h('button', { class: 'btn danger' }, icon('x'), 'Cancel transfer');
  const saves = h('div', { class: 'stack', hidden: true });
  const el = h('div', { class: 'stack' }, w.el, status, bar, h('div', { class: 'row' }, pathPill), graph, h('div', { class: 'stats' }, sDone.el, sSpeed.el, sLeft.el, sEta.el, sPeak.el, sRtt.el, sChunk.el), err, h('div', { class: 'row' }, pauseBtn, cancelBtn), saves, list);
  let savedKey = '';
  const urls: string[] = [];

  return {
    el,
    destroy() {
      urls.forEach((u) => URL.revokeObjectURL(u));
    },
    update(s: Session | null) {
      const p: Progress | null = s?.progress ?? null;
      if (!s || !p) return;
      const pct = p.total ? (p.bytes / p.total) * 100 : p.state === 'completed' ? 100 : 0;
      const final = ['completed', 'rejected', 'cancelled', 'failed'].includes(p.state);
      const peer = peerLabel(s);
      const text =
        p.state === 'awaiting-approval' ? (s.role === 'send' ? `Waiting for ${peer} to accept…` : 'Waiting for your decision') :
        p.state === 'paused' ? (p.pausedByPeer ? `Paused by ${peer}` : 'Paused') :
        p.state === 'transferring' ? (s.role === 'send' ? `Sending to ${peer}` : `Receiving from ${peer}`) :
        p.state === 'completed' ? (s.role === 'send' ? `Delivered to ${peer} and verified` : 'Received and verified') :
        STATE_TEXT[p.state];
      status.textContent = text;
      const ws: WireStatus = p.state === 'completed' ? 'ok' : p.state === 'failed' || p.state === 'rejected' || p.state === 'cancelled' ? 'bad' : p.state === 'awaiting-approval' ? 'linked' : 'live';
      w.set(ws, pct, peerLabel(s), `${text}, ${Math.round(pct)} percent`);
      (bar.firstElementChild as HTMLElement).style.width = `${pct}%`;
      bar.className = p.state === 'completed' ? 'bar ok' : final ? 'bar bad' : 'bar';
      bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      sDone.b.textContent = `${formatBytes(p.bytes)} of ${formatBytes(p.total)}`;
      sSpeed.b.textContent = p.state === 'transferring' && p.rate > 0 ? formatSpeed(p.rate) : '–';
      sLeft.b.textContent = formatBytes(Math.max(0, p.total - p.bytes));
      sEta.b.textContent = p.state === 'transferring' && p.rate > 0 ? formatDuration((p.total - p.bytes) / p.rate) : '–';
      sPeak.b.textContent = p.peak > 0 ? formatSpeed(p.peak) : '–';
      sRtt.b.textContent = p.rtt !== null ? `${p.rtt} ms` : '–';
      sChunk.b.textContent = p.chunk ? `${Math.round(p.chunk / 1024)} KiB` : '–';
      graph.replaceChildren(sparkline(p.samples));
      const path = s.pairing.connectionPath;
      pathPill.hidden = path === 'unknown';
      pathPill.className = `pill ${path === 'direct' ? 'direct' : path === 'relay' ? 'relay' : ''}`;
      pathPill.textContent = path === 'direct' ? 'Direct device-to-device path' : path === 'relay' ? 'Through an encrypted relay' : '';
      err.hidden = !(final && p.state !== 'completed' && p.error);
      err.textContent = p.error ?? '';
      pauseBtn.hidden = final || p.state === 'awaiting-approval' || (p.state === 'paused' && p.pausedByPeer);
      clear(pauseBtn);
      pauseBtn.append(icon(p.state === 'paused' ? 'play' : 'pause'), p.state === 'paused' ? 'Resume' : 'Pause');
      pauseBtn.onclick = () => {
        const t = s.sender ?? s.receiver;
        if (p.state === 'paused') t?.resume();
        else t?.pause();
      };
      cancelBtn.hidden = final;
      cancelBtn.onclick = () => (s.sender ?? s.receiver)?.cancel();

      clear(list);
      for (const f of p.files) {
        const done = f.status === 'done';
        const badge = h('span', { class: `badge ${done ? 'ok' : f.status === 'failed' ? 'bad' : ''}` }, f.status === 'verifying' ? 'checking' : f.status === 'queued' ? 'waiting' : f.status === 'active' ? `${Math.round(f.meta.size ? (f.bytes / f.meta.size) * 100 : 100)}%` : f.status);
        const row = fileRow(f.meta.path.join('/'), f.meta.size, '', badge);
        if (f.sha256) row.append(h('div', { class: 'hash' }, `SHA-256 ${f.sha256}`, ' ', h('button', { class: 'btn ghost small', 'aria-label': `Copy SHA-256 of ${f.meta.name}`, onclick: () => { void navigator.clipboard?.writeText(f.sha256!); toast('SHA-256 copied.'); } }, 'Copy')));
        list.append(row);
      }

      const key = s.saved.map((f) => f.name).join('|');
      if (key !== savedKey) {
        savedKey = key;
        clear(saves);
        urls.forEach((u) => URL.revokeObjectURL(u));
        urls.length = 0;
        saves.hidden = !s.saved.length;
        if (s.saved.length) {
          const stored = s.saved.some((f) => f.release);
          saves.append(h('div', { class: 'notice' }, icon('info'), stored ? 'This browser cannot write straight to your chosen folder, so received files are kept in its private storage until you save them. After saving, use Free space to delete the extra copy; leftovers are also cleared automatically some hours after you close the app.' : 'This browser cannot write straight to disk, so received files are held in memory until you save them. Save them before leaving this page.'));
          for (const f of s.saved) {
            const url = URL.createObjectURL(f.blob);
            urls.push(url);
            const row = h('div', { class: 'row' }, h('a', { class: 'btn', href: url, download: f.name }, icon('download'), `Save ${f.name}`), previewButton(f.blob, f.name));
            if (f.release) {
              const free = h('button', { class: 'btn ghost small', 'aria-label': `Free browser storage used by ${f.name} after saving it` }, 'Free space');
              free.onclick = async () => {
                free.disabled = true;
                await f.release!();
                row.replaceChildren(h('span', { class: 'muted' }, `${f.name}: storage freed. Receive it again if you did not save it.`));
                toast('Browser storage freed.');
              };
              row.append(free);
            }
            saves.append(row);
          }
        }
      }
    },
  };
}

/* ------------------------------------------------------------ preview */
const PREVIEW_TEXT_MAX = 200 * 1024;
const isImage = (name: string, type: string) => /^image\/(png|jpeg|gif|webp|bmp)$/.test(type) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(name);
const isText = (name: string, type: string) => type.startsWith('text/') || /\.(txt|md|csv|json|log|xml|ya?ml|ini)$/i.test(name);
export const canPreview = (name: string, type: string) => isImage(name, type) || isText(name, type);

/** A button that previews an image or short text file. Previews never run or open the file (SVG and HTML are not previewed). */
export function previewButton(blob: Blob, name: string): HTMLElement {
  const host = h('div', { class: 'preview', hidden: true });
  let url = '';
  const btn = h('button', { class: 'btn small', hidden: !canPreview(name, blob.type) }, 'Preview');
  btn.onclick = async () => {
    if (!host.hidden) { host.hidden = true; btn.textContent = 'Preview'; if (url) URL.revokeObjectURL(url); url = ''; return; }
    host.replaceChildren();
    if (isImage(name, blob.type) && !/svg/i.test(blob.type + name)) {
      url = URL.createObjectURL(blob.type.startsWith('image/') ? blob : new Blob([blob], { type: 'image/png' }));
      host.append(h('img', { src: url, alt: `Preview of ${name}` }));
    } else {
      const t = await blob.slice(0, PREVIEW_TEXT_MAX).text();
      host.append(h('pre', null, t + (blob.size > PREVIEW_TEXT_MAX ? '\n… (truncated)' : '')));
    }
    host.hidden = false;
    btn.textContent = 'Hide preview';
  };
  return h('div', { class: 'stack' }, btn, host);
}

/* ------------------------------------------------------------ messages */
export function messagesPanel() {
  const list = h('div', { class: 'msgs', role: 'log', 'aria-live': 'polite' });
  const input = h('input', { type: 'text', id: 'msg-input', maxlength: 2000, placeholder: 'Send a short note or link…', 'aria-label': 'Message to the other device' });
  const send = () => { if (sendTextMessage(input.value)) input.value = ''; else toast('Connect to a device first.', 'error'); };
  const btn = h('button', { class: 'btn small', onclick: send }, icon('send', 16), 'Send');
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } });
  const el = h('div', { class: 'stack' }, list, h('div', { class: 'row' }, input, btn), h('p', { class: 'muted small' }, 'Messages travel over the same direct channel. Links are shown as text and never opened for you.'));
  let n = -1;
  return {
    el,
    update(s: Session | null) {
      const m = s?.messages ?? [];
      if (m.length === n) return;
      n = m.length;
      list.replaceChildren(...m.map((x) => h('div', { class: `msg ${x.from === 'me' ? 'me' : ''}` }, x.text)));
      list.scrollTop = list.scrollHeight;
    },
  };
}
