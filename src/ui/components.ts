import { h, icon, copyText, toast, clear } from './dom';
import { drawQr } from './qr';
import { formatBytes, formatDuration, formatSpeed } from '../core/format';
import { isPotentiallyExecutable } from '../core/sanitize';
import type { SendItem, Progress, TransferState } from '../core/transfer';
import { CODE_TTL_MS } from '../core/signaling';
import { notify, type Session } from '../app/session';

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

export function addFiles(list: File[], folderRel = false) {
  for (const f of list) {
    const rel = folderRel ? ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name) : f.name;
    const path = rel.split('/').filter(Boolean);
    selection.items.push({ file: f, path: path.length ? path : [f.name] });
  }
  notify();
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
  if (out.length) selection.items.push(...out);
  notify();
}

export function selectionTotal(items = selection.items) {
  return items.reduce((a, b) => a + b.file.size, 0);
}

export function fileRow(name: string, size: number, type: string, right?: Node | null): HTMLLIElement {
  return h('li', null, icon(name.includes('/') ? 'folder' : 'file', 20), h('div', { class: 'name' }, name, isPotentiallyExecutable(name) ? h('span', { class: 'badge warn' }, ' program file') : null), h('span', { class: 'meta' }, [type, formatBytes(size)].filter(Boolean).join(' · ')), right ?? null);
}

/* ------------------------------------------------------------ code panel */
export function codePanel() {
  const canvas = h('canvas', { width: 320, height: 320, 'aria-label': 'QR code containing the connection code' });
  const qrBox = h('div', { class: 'qr' }, canvas);
  const qrNote = h('p', { class: 'muted small', hidden: true }, 'This code is too long for a QR code. Use Copy instead.');
  const area = h('textarea', { readonly: true, 'aria-label': 'Connection code', onfocus: (e: Event) => (e.target as HTMLTextAreaElement).select() });
  const expiry = h('p', { class: 'muted small' });
  const dlg = h('dialog', { 'aria-label': 'Large QR code' });
  const bigCanvas = h('canvas');
  dlg.append(h('div', { class: 'stack' }, h('div', { class: 'qr' }, bigCanvas), h('button', { class: 'btn', onclick: () => dlg.close() }, 'Close')));
  const copyBtn = h('button', { class: 'btn', onclick: async () => toast((await copyText(area.value)) ? 'Code copied.' : 'Could not copy. Select the code and copy it manually.', 'info') }, icon('copy'), 'Copy code');
  const bigBtn = h('button', { class: 'btn', onclick: async () => { await drawQr(bigCanvas, area.value, Math.min(560, window.innerWidth - 80)); dlg.showModal(); } }, icon('qr'), 'Enlarge QR');
  const shareBtn = typeof navigator.share === 'function' ? h('button', { class: 'btn', onclick: () => navigator.share({ text: area.value }).catch(() => {}) }, 'Share…') : null;
  const el = h('div', { class: 'codebox' }, qrBox, qrNote, area, h('div', { class: 'row' }, copyBtn, bigBtn, shareBtn), expiry, dlg);
  let drawn = '';
  return {
    el,
    async set(code: string, createdAt: number) {
      if (code !== drawn) {
        drawn = code;
        area.value = code;
        const ok = code ? await drawQr(canvas, code, 320) : false;
        qrBox.hidden = !ok;
        bigBtn.hidden = !ok;
        qrNote.hidden = ok || !code;
      }
      const left = createdAt + CODE_TTL_MS - Date.now();
      expiry.textContent = left > 0 ? `This code works for another ${formatDuration(left / 1000)}.` : 'This code has expired. Start over to make a new one.';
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
  const list = h('ul', { class: 'files' });
  const err = h('div', { class: 'notice bad', role: 'alert', hidden: true });
  const pauseBtn = h('button', { class: 'btn' });
  const cancelBtn = h('button', { class: 'btn danger' }, icon('x'), 'Cancel transfer');
  const saves = h('div', { class: 'stack', hidden: true });
  const el = h('div', { class: 'stack' }, w.el, status, bar, h('div', { class: 'stats' }, sDone.el, sSpeed.el, sLeft.el, sEta.el), err, h('div', { class: 'row' }, pauseBtn, cancelBtn), saves, list);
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
      const peer = s.peer.peerName || 'the other device';
      const text =
        p.state === 'awaiting-approval' ? (s.role === 'send' ? `Waiting for ${peer} to accept…` : 'Waiting for your decision') :
        p.state === 'paused' ? (p.pausedByPeer ? `Paused by ${peer}` : 'Paused') :
        p.state === 'transferring' ? (s.role === 'send' ? `Sending to ${peer}` : `Receiving from ${peer}`) :
        p.state === 'completed' ? (s.role === 'send' ? `Delivered to ${peer} and verified` : 'Received and verified') :
        STATE_TEXT[p.state];
      status.textContent = text;
      const ws: WireStatus = p.state === 'completed' ? 'ok' : p.state === 'failed' || p.state === 'rejected' || p.state === 'cancelled' ? 'bad' : p.state === 'awaiting-approval' ? 'linked' : 'live';
      w.set(ws, pct, s.peer.peerName, `${text}, ${Math.round(pct)} percent`);
      (bar.firstElementChild as HTMLElement).style.width = `${pct}%`;
      bar.className = p.state === 'completed' ? 'bar ok' : final ? 'bar bad' : 'bar';
      bar.setAttribute('aria-valuenow', String(Math.round(pct)));
      sDone.b.textContent = `${formatBytes(p.bytes)} of ${formatBytes(p.total)}`;
      sSpeed.b.textContent = p.state === 'transferring' && p.rate > 0 ? formatSpeed(p.rate) : '–';
      sLeft.b.textContent = formatBytes(Math.max(0, p.total - p.bytes));
      sEta.b.textContent = p.state === 'transferring' && p.rate > 0 ? formatDuration((p.total - p.bytes) / p.rate) : '–';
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
        list.append(fileRow(f.meta.path.join('/'), f.meta.size, '', badge));
      }

      const key = s.saved.map((f) => f.name).join('|');
      if (key !== savedKey) {
        savedKey = key;
        clear(saves);
        urls.forEach((u) => URL.revokeObjectURL(u));
        urls.length = 0;
        saves.hidden = !s.saved.length;
        if (s.saved.length) {
          saves.append(h('div', { class: 'notice' }, icon('info'), 'This browser cannot write straight to disk, so received files are held in memory until you save them. Save them before leaving this page.'));
          for (const f of s.saved) {
            const url = URL.createObjectURL(f.blob);
            urls.push(url);
            saves.append(h('a', { class: 'btn', href: url, download: f.name }, icon('download'), `Save ${f.name}`));
          }
        }
      }
    },
  };
}
