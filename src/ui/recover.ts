import { h, icon, clear, toast } from './dom';
import { page } from './screens';
import type { Screen } from './components';
import { deleteEverything, deleteRecord, openCompleted, recoveryStore } from '../app/recovery';
import { COMPLETE_RETENTION_MS, RETENTION_MS, committedOffset, type RecoveryRecord } from '../core/recovery';
import { formatBytes } from '../core/format';
import { supportsOpfs } from '../core/sink';
import { state, updateSettings } from '../app/session';

const when = (ms: number) => new Date(ms).toLocaleString();

/** Lists transfers that can be continued and finished files still in private storage. Everything shown is text. */
export function recoverScreen(): Screen {
  const list = h('div', { class: 'stack' });
  const draw = () => {
    clear(list);
    if (!supportsOpfs()) {
      list.append(h('div', { class: 'notice warn' }, icon('info'), 'This browser cannot keep partial files in private storage, so transfers cannot continue after a restart here. Use Chrome or Edge on Android or a computer for resumable receiving.'));
      return;
    }
    if (state.settings.recovery === 'off') {
      list.append(h('div', { class: 'notice' }, icon('info'), 'Resumable receiving is off, so nothing new is being kept. '), h('button', { class: 'btn', onclick: () => { updateSettings({ recovery: 'auto' }); draw(); } }, 'Turn it on'));
    }
    const recs = recoveryStore().list().sort((a, b) => b.updatedAt - a.updatedAt);
    if (!recs.length) {
      list.append(h('div', { class: 'panel' }, h('p', { class: 'muted' }, 'Nothing is waiting. When a transfer is interrupted, it appears here.')));
      return;
    }
    for (const r of recs) list.append(row(r));
  };
  const row = (r: RecoveryRecord) => {
    const done = r.state === 'complete';
    const off = committedOffset(r);
    const pct = r.size ? Math.floor((off / r.size) * 100) : 100;
    const keepMs = done ? COMPLETE_RETENTION_MS : RETENTION_MS;
    const del = h('button', { class: 'btn danger small', 'aria-label': `Delete stored data for ${r.name}`, onclick: async () => { await deleteRecord(r); toast('Deleted.'); draw(); } }, icon('trash'), done ? 'Free space' : 'Delete');
    const actions = h('div', { class: 'row' });
    if (done) {
      const save = h('button', { class: 'btn primary small', onclick: async () => {
        save.disabled = true;
        try {
          const f = await openCompleted(r);
          const url = URL.createObjectURL(f.blob);
          const a = h('a', { href: url, download: r.name });
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        } catch {
          toast('The stored file could not be read. It may have been cleared by the browser.', 'error');
        }
        save.disabled = false;
      } }, icon('download'), `Save ${r.name}`);
      actions.append(save, del);
    } else {
      actions.append(
        h('button', { class: 'btn primary small', onclick: () => { toast('Connect to the sender again and ask them to send the same file. FlashDrop checks the stored part against their file and continues only if it matches.', 'info', 9000); location.hash = '#/receive'; } }, icon('receive'), 'Resume'),
        h('button', { class: 'btn small', onclick: async () => { await deleteRecord(r); toast('Stored part deleted. Start the transfer again from the beginning.', 'info'); location.hash = '#/receive'; } }, 'Restart'),
        del,
      );
    }
    return h('div', { class: 'panel stack' },
      h('div', { class: 'row spread' }, h('strong', null, r.path.join('/')), h('span', { class: 'muted' }, formatBytes(r.size))),
      h('p', { class: 'muted small' }, done ? 'Finished and verified, not yet saved or freed.' : `${pct}% stored (${formatBytes(off)} of ${formatBytes(r.size)}).`, r.peer ? ` From ${r.peer}.` : '', ` Last activity ${when(r.updatedAt)}. Deleted automatically after ${when(r.updatedAt + keepMs)}.`),
      actions);
  };
  draw();
  const el = page('Recovery', 'Continue interrupted transfers, or save and clear finished files held in this browser.',
    list,
    h('div', { class: 'panel stack' }, h('h2', null, 'How resuming works'),
      h('p', { class: 'muted' }, 'A new connection is always made; an old one never survives a restart. The sender checks the stored part against its own file, byte for byte, before skipping it. If anything differs, that file is sent again from the start. The final SHA-256 check still covers the whole file.'),
      h('button', { class: 'btn danger', onclick: async () => { await deleteEverything(); toast('Everything stored for recovery was deleted.'); draw(); } }, icon('trash'), 'Delete all stored files')));
  return { el };
}
