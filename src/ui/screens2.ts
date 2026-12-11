import { h, icon, clear, toast } from './dom';
import { fileRow, type Screen } from './components';
import { current, updateAppearance, exportTheme, importTheme, normalizeAppearance, DEFAULT_APPEARANCE, FONTS, GRADIENTS, LAYOUTS, contrastRatio, type FontId, type LayoutId } from './appearance';
import { sparkline } from './graph';
import { state, updateSettings, updatePrefs } from '../app/session';
import { requestNotifyPermission } from '../app/effects';
import { supportsDirectoryPicker, supportsOpfs, supportsSaveFilePicker } from '../core/sink';
import { deleteEverything } from '../app/recovery';
import { formatBytes, formatDuration, formatSpeed } from '../core/format';
import { clearHistory, deleteHistoryEntry, loadHistory } from '../core/store';
import { historyToCsv, historyToJson } from '../core/exportData';
import { hashBlob, sameHash } from '../core/hashfile';
import { runLoopbackBenchmark, type BenchResult } from '../core/bench';
import { readiness, type CandidateType, type PathReport } from '../core/diagnostics';
import { STUN_SERVERS } from '../core/rtc';

export const APP_VERSION = __APP_VERSION__;
const go = (path: string) => (location.hash = `#${path}`);
const page = (title: string, lede: string | null, ...body: (Node | null)[]) => {
  const head = h('div', { class: 'page-head' }, h('h1', { tabindex: -1, id: 'page-title' }, title), lede ? h('p', null, lede) : null);
  return h('div', null, head, h('div', { class: 'stack-lg' }, ...body));
};
function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const field = (id: string, label: string, ctl: Node, help?: string) => h('div', { class: 'field' }, h('label', { for: id }, label), ctl, help ? h('p', { class: 'muted small' }, help) : null);

const statusBadge = (s: string) => h('span', { class: `badge ${s === 'completed' ? 'ok' : s === 'failed' ? 'bad' : 'warn'}` }, s);
export function historyScreen(): Screen {
  const list = h('ul', { class: 'files' });
  const empty = h('div', { class: 'panel stack' }, h('h2', null, 'Nothing here yet'), h('p', { class: 'muted' }, 'Finished transfers appear here. Only names, sizes and times are kept, never file contents.'));
  const clearBtn = h('button', { class: 'btn danger', onclick: () => { clearHistory(); render(); toast('History deleted.'); } }, icon('trash'), 'Delete all history');
  const note = h('p', { class: 'muted small' });
  const exp = (kind: 'csv' | 'json') => () => { const all = loadHistory(state.settings.historyDays); const text = kind === 'csv' ? historyToCsv(all) : historyToJson(all); download(`flashdrop-history.${kind}`, text, kind === 'csv' ? 'text/csv' : 'application/json'); };
  const csvBtn = h('button', { class: 'btn', id: 'export-csv', onclick: exp('csv') }, icon('download'), 'Export CSV');
  const jsonBtn = h('button', { class: 'btn', id: 'export-json', onclick: exp('json') }, icon('download'), 'Export JSON');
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
    csvBtn.hidden = jsonBtn.hidden = !items.length;
    note.textContent = state.settings.historyDays === 0 ? 'History is turned off in Settings.' : `Entries are kept on this device for ${state.settings.historyDays} day${state.settings.historyDays === 1 ? '' : 's'}. Change this in Settings.`;
  }
  const el = page('History', null, empty, list, h('div', { class: 'row' }, csvBtn, jsonBtn, clearBtn), note);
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

export function privacyScreen(): Screen {
  const p = (t: string) => h('p', null, t);
  return { el: page('Privacy', 'What FlashDrop does and does not do with your data.',
    h('div', { class: 'panel stack' },
      h('h2', null, 'Your files'), p('Files go directly from one device to the other. They are never uploaded to FlashDrop or any cloud storage, and no server holds a copy.'),
      h('h2', null, 'What is stored on your device'), p('A device name, your settings, and optionally a history of file names, sizes and times. File contents are never stored by FlashDrop. You can delete history at any time.'),
      h('h2', null, 'Network contact'), p('The app loads from GitHub Pages. To connect two devices it contacts FlashDrop’s connection service (a Cloudflare Worker), which relays only the file names and sizes you are asked to approve, plus connection details such as network addresses. It sees your IP address like any web service, keeps nothing after the session ends, and never receives file contents. If public STUN is enabled in Settings, your browser also contacts Google and Cloudflare STUN servers to learn its public address. If the operator has enabled a relay (TURN) and a direct route is blocked, encrypted traffic passes through Cloudflare’s relay, which cannot read it and does not store it.'),
      h('h2', null, 'Global Direct, Local and several receivers'), p('Global Direct never uses a relay: if a direct path cannot be verified, nothing is sent. Local mode uses no service at all. With several receivers, the connection service sees only each device’s name and approval decisions, never files.'),
      h('h2', null, 'No tracking'), p('No accounts, advertising, analytics or telemetry. Nothing is sent to AI services.'),
      h('h2', null, 'Security model'), p('Online and Global Direct transfers by QR code or full link add end-to-end encryption (Noise NNpsk0, ChaCha20-Poly1305) on top of WebRTC, and stop if it cannot be set up. Local mode does the same using a one-time key inside the sender’s code, so share that code only with the receiver. Six-digit codes carry no key, so they cannot complete a transfer. A SHA-256 check detects corruption. FlashDrop has not been independently audited.'))) };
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

/* ------------------------------------------------------------ diagnostics */
const countsText = (g: Record<CandidateType, number>) => `host ${g.host}, srflx ${g.srflx}, prflx ${g.prflx}, relay ${g.relay}`;

function reportText(r: PathReport | null, extra: string[]): string {
  const lines = ['FlashDrop connection report (no IP addresses, no file names)', `Version ${APP_VERSION}`, `Time ${new Date().toISOString()}`, ...extra];
  if (r) lines.push(`Selected path: ${r.path} (${r.localType} to ${r.remoteType}), protocol ${r.protocol}`, `Round trip: ${r.rttMs ?? 'n/a'} ms`, `Candidates gathered: ${countsText(r.gathered)}`, `Bytes sent/received on the path: ${r.bytesSent}/${r.bytesReceived}`);
  else lines.push('No connection report available.');
  return lines.join('\n');
}

/** Safe-to-show connection details for the current session. Also used inside the floating Diagnostics window. */
export function diagnosticsBody() {
  const out = h('div', { class: 'stack' });
  let last: PathReport | null = null;
  let busy = false;
  const copy = h('button', { class: 'btn small', onclick: () => { void navigator.clipboard?.writeText(reportText(last, [])).then(() => toast('Report copied.')); } }, icon('copy', 16), 'Copy report');
  async function refresh() {
    if (busy) return;
    busy = true;
    const s = state.session;
    const peer = (s?.pairing as { peer?: { diagnostics(): Promise<PathReport | null>; blockedRelay: number; state: string } } | undefined)?.peer;
    last = peer ? await peer.diagnostics() : null;
    busy = false;
    clear(out);
    if (!s || !peer) {
      out.append(h('p', { class: 'muted' }, state.hub ? 'Each receiver has its own connection. Open the device list on the Send screen to see their status.' : 'No active connection. Start a transfer to see details here.'));
      return;
    }
    const mode = s.mode === 'global' ? 'Global Direct (direct only)' : s.mode === 'local' ? 'Local (direct only, no internet)' : 'Online';
    const rows: [string, string][] = [['Mode', mode], ['Connection', peer.state], ['Path', last ? `${last.path}${last.path === 'direct' ? ' (verified)' : ''}` : 'unknown'], ['Candidate types used', last ? `${last.localType} to ${last.remoteType}` : '–'], ['Protocol', last?.protocol ?? '–'], ['Round trip (ICE)', last?.rttMs != null ? `${last.rttMs} ms` : '–'], ['Round trip (data channel)', (s.sender ?? s.receiver)?.rtt != null ? `${(s.sender ?? s.receiver)!.rtt} ms` : 'press “Measure latency”'], ['Candidates gathered', last ? countsText(last.gathered) : '–']];
    if (s.mode !== 'online') rows.push(['Relay candidates blocked', String(peer.blockedRelay)]);
    out.append(h('table', { class: 'cap' }, h('tbody', null, ...rows.map(([k, v]) => h('tr', null, h('th', { scope: 'row' }, k), h('td', null, v))))), h('div', { class: 'row' }, copy));
    if (s.mode === 'global' && s.pairing.phase === 'failed') out.append(h('div', { class: 'notice warn' }, icon('info'), h('span', null, 'Global Direct needs a direct path. Carrier-grade NAT, symmetric NAT, VPNs and strict firewalls often prevent that. Try a different network on one device, or use Online mode if a relay is acceptable.')));
    out.append(h('p', { class: 'muted small' }, 'IP addresses and ports are never shown or copied.'));
  }
  void refresh();
  return { el: out, update: () => void refresh() };
}

export function diagnosticsScreen(): Screen {
  const d = diagnosticsBody();
  const g = h('div', { class: 'stack' });
  const btn = h('button', { class: 'btn primary', id: 'net-check' }, icon('wifi', 18), 'Run network readiness check');
  btn.onclick = async () => {
    btn.disabled = true;
    clear(g);
    g.append(h('p', { class: 'muted', role: 'status' }, 'Checking what this network reveals…'));
    const c = await gatherCounts(state.settings.useStun);
    const r = readiness(c);
    clear(g);
    g.append(h('p', null, `Addresses found: ${countsText(c)}.`), h('div', { class: `notice ${r.level === 'good' ? 'ok' : r.level === 'limited' ? 'warn' : 'bad'}`, role: 'status' }, r.text), h('p', { class: 'muted small' }, 'A public (srflx) address is necessary, not sufficient: the other device’s network matters just as much. Only address types are shown, never addresses.'));
    btn.disabled = false;
  };
  const el = page('Connection diagnostics', 'What FlashDrop can tell about your connection, without showing any addresses.',
    h('div', { class: 'panel stack' }, h('h2', null, 'Current connection'), d.el),
    h('div', { class: 'panel stack' }, h('h2', null, 'Network readiness check'), h('p', { class: 'muted' }, 'Finds out whether this network can reveal a public address, which Global Direct needs.'), btn, g));
  return { el, update: d.update };
}

async function gatherCounts(useStun: boolean): Promise<Record<CandidateType, number>> {
  const c: Record<CandidateType, number> = { host: 0, srflx: 0, prflx: 0, relay: 0, unknown: 0 };
  if (typeof RTCPeerConnection === 'undefined') return c;
  const pc = new RTCPeerConnection({ iceServers: useStun ? STUN_SERVERS : [] });
  pc.createDataChannel('check');
  pc.onicecandidate = (e) => {
    const m = e.candidate ? / typ (host|srflx|prflx|relay)/.exec(e.candidate.candidate) : null;
    if (m) c[m[1] as CandidateType]++;
  };
  try {
    await pc.setLocalDescription(await pc.createOffer());
    const end = Date.now() + 5000;
    while (pc.iceGatheringState !== 'complete' && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  } finally {
    pc.close();
  }
  return c;
}

/** Content of the floating Live Transfers window. */
export function liveBody() {
  const el = h('div', { class: 'stack' });
  const update = () => {
    clear(el);
    const hub = state.hub;
    const s = state.session;
    if (hub) {
      const st = hub.stats();
      el.append(h('div', { class: 'stats' }, h('div', { class: 'stat' }, h('b', null, String(st.active)), h('span', null, 'receiving')), h('div', { class: 'stat' }, h('b', null, String(st.completed)), h('span', null, 'delivered')), h('div', { class: 'stat' }, h('b', null, st.rate ? formatSpeed(st.rate) : '–'), h('span', null, 'combined'))), sparkline(st.samples, 240, 40, 'Combined speed'));
      hub.slots.slice(0, 8).forEach((sl) => el.append(h('div', { class: 'row spread small' }, h('span', null, sl.name), h('span', { class: 'muted' }, `${sl.status}${sl.progress && sl.status === 'transferring' ? ` ${Math.round((sl.progress.bytes / (sl.progress.total || 1)) * 100)}%` : ''}`))));
      return;
    }
    const p = s?.progress;
    if (!s || !p) return void el.append(h('p', { class: 'muted' }, 'Nothing is transferring.'));
    const pct = p.total ? Math.round((p.bytes / p.total) * 100) : 0;
    const bar = h('i');
    bar.style.width = `${pct}%`;
    el.append(h('div', { class: 'row spread' }, h('strong', null, s.role === 'send' ? 'Sending' : 'Receiving'), h('span', { class: 'badge' }, p.state)), h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct, 'aria-label': 'Transfer progress' }, bar),
      h('div', { class: 'muted small' }, `${formatBytes(p.bytes)} of ${formatBytes(p.total)}${p.rate ? ` · ${formatSpeed(p.rate)}` : ''}`), sparkline(p.samples, 240, 40));
    if (s.queue.length) el.append(h('p', { class: 'muted small' }, `${s.queue.length} queued after this one.`));
  };
  update();
  return { el, update };
}

/* ------------------------------------------------------------------ tools */
export function toolsScreen(): Screen {
  // 1. verify a file
  const file = h('input', { type: 'file', id: 'verify-file', 'aria-label': 'File to verify' });
  const expected = h('input', { type: 'text', id: 'verify-expected', placeholder: 'Paste the SHA-256 you were given (optional)', 'aria-label': 'Expected SHA-256', autocomplete: 'off' });
  const vout = h('div', { class: 'stack', role: 'status', 'aria-live': 'polite' });
  const vbtn = h('button', { class: 'btn primary', id: 'verify-go' }, icon('hash', 18), 'Calculate SHA-256');
  vbtn.onclick = async () => {
    const f = file.files?.[0];
    if (!f) return void toast('Choose a file first.', 'error');
    vbtn.disabled = true;
    clear(vout);
    const prog = h('p', { class: 'muted' }, 'Reading…');
    vout.append(prog);
    try {
      const hash = await hashBlob(f, (d, t) => { prog.textContent = `Reading… ${Math.round((d / t) * 100)}%`; });
      clear(vout);
      vout.append(h('p', { class: 'code', id: 'verify-hash' }, hash), h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => void navigator.clipboard?.writeText(hash).then(() => toast('Copied.')) }, 'Copy')));
      if (expected.value.trim()) vout.append(h('div', { class: `notice ${sameHash(hash, expected.value) ? 'ok' : 'bad'}`, id: 'verify-result' }, sameHash(hash, expected.value) ? 'Match. This file is identical to the original.' : 'No match. This is not the same file (or the hash was copied wrongly).'));
    } catch {
      clear(vout);
      vout.append(h('div', { class: 'notice bad' }, 'Could not read that file.'));
    }
    vbtn.disabled = false;
  };

  // 2. loopback benchmark
  const size = h('select', { id: 'bench-size', 'aria-label': 'Benchmark size' }, ...[[100, '100 MB'], [500, '500 MB'], [1024, '1 GB'], [5120, '5 GB'], [10240, '10 GB']].map(([v, l]) => h('option', { value: String(v) }, String(l))));
  const adaptive = h('input', { type: 'checkbox', id: 'bench-adaptive', checked: true });
  const bout = h('div', { class: 'stack', role: 'status', 'aria-live': 'polite' });
  const results: BenchResult[] = [];
  const bbtn = h('button', { class: 'btn primary', id: 'bench-go' }, icon('gauge', 18), 'Run loopback benchmark');
  bbtn.onclick = async () => {
    bbtn.disabled = true;
    const prog = h('p', { class: 'muted' }, 'Running…');
    bout.prepend(prog);
    try {
      const r = await runLoopbackBenchmark({ sizeBytes: Number(size.value) * 1024 * 1024, adaptive: adaptive.checked, onProgress: (p) => { prog.textContent = `Running… ${Math.round((p.bytes / (p.total || 1)) * 100)}% · ${formatSpeed(p.rate)}`; } });
      results.unshift(r);
    } catch (e) {
      toast(e instanceof Error ? e.message : 'The benchmark could not run.', 'error');
    }
    prog.remove();
    clear(bout);
    if (results.length) bout.append(h('table', { class: 'cap' }, h('thead', null, h('tr', null, ...['Size', 'Time', 'Average', 'Peak', 'Verified', 'Kind'].map((t) => h('th', null, t)))), h('tbody', null, ...results.map((r) => h('tr', null, h('td', null, formatBytes(r.bytes)), h('td', null, `${(r.elapsedMs / 1000).toFixed(1)} s`), h('td', null, formatSpeed(r.avgBytesPerSec)), h('td', null, formatSpeed(r.peakBytesPerSec)), h('td', null, r.verified ? 'yes' : 'NO'), h('td', null, r.label))))));
    bbtn.disabled = false;
  };

  const el = page('Tools', 'Verify files and measure what this device can really do.',
    h('div', { class: 'panel stack' }, h('h2', null, 'Verify a file (SHA-256)'), h('p', { class: 'muted' }, 'Compute a file’s SHA-256 locally, in slices, without uploading it. Compare it with the fingerprint shown on the sender’s device or in the transfer details.'), field('verify-file', 'File', file), field('verify-expected', 'Expected SHA-256', expected), vbtn, vout),
    h('div', { class: 'panel stack' }, h('h2', null, 'Loopback benchmark'), h('div', { class: 'notice warn' }, icon('info'), h('span', null, 'This sends data between two connections inside this one browser tab. It measures this device’s transfer engine, not your network and not the speed between two devices. Real device-to-device speed depends on your Wi-Fi, internet and hardware.')), field('bench-size', 'Amount of data', size), h('div', { class: 'switch' }, adaptive, h('label', { for: 'bench-adaptive' }, 'Adaptive chunk size')), bbtn, bout));
  return { el };
}

/* --------------------------------------------------------------- settings */
export function settingsScreen(): Screen {
  const s = state.settings;
  const p = state.prefs;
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
  const sw = (id: string, label: string, help: string, on: boolean, change: (v: boolean) => void | Promise<void>) => { const i = h('input', { type: 'checkbox', id, checked: on }); i.onchange = () => void change(i.checked); return h('div', { class: 'switch' }, i, h('div', null, h('label', { for: id, class: 'label' }, label), h('p', { class: 'muted small' }, help))); };
  const rate = h('input', { type: 'number', id: 'set-rate', min: 0, max: 100000, step: 1, value: String(p.rateLimitMBps) });
  rate.onchange = () => updatePrefs({ rateLimitMBps: Math.max(0, Number(rate.value) || 0) });
  const recoverySel = h('select', { id: 'set-recovery' }, ...([['auto', 'On where this browser has no save dialog'], ['always', 'On everywhere (receive into browser storage, then save)'], ['off', 'Off']] as [string, string][]).map(([v, l]) => h('option', { value: v }, l)));
  recoverySel.value = s.recovery;
  recoverySel.onchange = () => {
    const v = recoverySel.value as 'off' | 'auto' | 'always';
    updateSettings({ recovery: v });
    if (v === 'off') void deleteEverything().then(() => toast('Resumable receiving is off. Stored partial files were deleted.'));
  };
  const el = page('Settings', 'Saved on this device only.',
    h('div', { class: 'panel stack' }, h('h2', null, 'General'),
      field('set-name', 'Device name', name, 'Shown to the other person when you connect.'),
      field('set-theme', 'Colour scheme', theme, 'Your choice is remembered on this device.'),
      h('div', { class: 'switch' }, stun, h('div', null, h('label', { for: 'set-stun', class: 'label' }, 'Use public STUN servers'), h('p', { class: 'muted small' }, 'Helps devices on different networks find each other. It contacts public STUN servers, which see your IP address but never your files. Global Direct needs this. Turn it off for local-network-only use.'))),
      field('set-ret', 'Keep history for', ret, 'Only file names, sizes and times are stored.')),
    h('div', { class: 'panel stack' }, h('h2', null, 'Transfer engine'),
      field('set-chunk', 'Starting chunk size', chunk, 'Larger chunks can be faster on good connections. With adaptive tuning on, FlashDrop adjusts this while sending, based on measured speed.'),
      sw('set-adaptive', 'Adaptive chunk and buffer tuning', 'Tries nearby sizes and keeps the fastest. Never exceeds 256 KiB per message and never grows memory without a bound.', p.adaptive, (v) => updatePrefs({ adaptive: v })),
      sw('set-readahead', 'Read ahead from disk', 'Reads the next slice of the file while the current one is being sent.', p.readAhead, (v) => updatePrefs({ readAhead: v })),
      field('set-rate', 'Bandwidth limit (MB per second, 0 = unlimited)', rate, 'Keeps FlashDrop from using the whole connection. Applies to the next transfer; adaptive tuning is paused while a limit is set.')),
    h('div', { class: 'panel stack' }, h('h2', null, 'Resumable receiving'),
      field('set-recovery', 'Keep partial files so transfers can continue', recoverySel, supportsOpfs()
        ? 'Received data is stored in this browser’s private storage as it arrives. If the page closes or the connection drops, you can continue later: open Recovery, connect to the sender again and have them send the same files. Partial files are deleted after 24 hours, finished unsaved files after 6 hours. Turning this off deletes everything stored now.'
        : 'This browser cannot keep partial files in private storage, so transfers cannot continue after a restart here. Transfers still work.'),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/recover' }, icon('history', 18), 'Open Recovery'), h('button', { class: 'btn danger', id: 'recovery-delete-all', onclick: () => void deleteEverything().then(() => toast('Stored partial and finished files deleted.')) }, icon('trash'), 'Delete stored files now'))),
    h('div', { class: 'panel stack' }, h('h2', null, 'While transferring'),
      sw('set-wake', 'Keep the screen awake', 'Stops the screen from sleeping during a transfer, where the browser allows it.', p.wakeLock, (v) => updatePrefs({ wakeLock: v })),
      sw('set-notify', 'Notify me when a transfer finishes', 'A system notification when this tab is in the background. Needs your permission.', p.notify, async (v) => { if (v && !(await requestNotifyPermission())) { toast('Notifications are blocked for this site in your browser.', 'error'); (document.getElementById('set-notify') as HTMLInputElement).checked = false; return updatePrefs({ notify: false }); } updatePrefs({ notify: v }); }),
      sw('set-sound', 'Play a short sound when a transfer finishes', 'A single soft tone.', p.sound, (v) => updatePrefs({ sound: v }))),
    h('div', { class: 'row' }, h('a', { class: 'btn', href: '#/theme' }, icon('palette', 18), 'Themes and layouts'), h('a', { class: 'btn', href: '#/tools' }, icon('gauge', 18), 'Tools'), h('button', { class: 'btn danger', onclick: () => { clearHistory(); toast('History deleted.'); } }, icon('trash'), 'Delete history now')));
  return { el };
}

/* ------------------------------------------------------------ theme editor */
export function themeScreen(): Screen {
  const root = h('div', { class: 'stack-lg' });
  const draw = () => {
    const a = current.a;
    clear(root);
    const setLayout = (id: LayoutId) => {
      updateAppearance({ layout: id });
      const sch = LAYOUTS.find((l) => l.id === id)?.scheme;
      if (sch) updateSettings({ theme: sch });
      draw();
    };
    const layouts = h('div', { class: 'layouts', role: 'group', 'aria-label': 'Layouts' }, ...LAYOUTS.map((l) => h('button', { class: 'layout-card', id: `layout-${l.id}`, 'aria-pressed': String(a.layout === l.id), onclick: () => setLayout(l.id) }, h('strong', null, l.name), h('span', null, l.blurb))));
    const scheme = h('div', { class: 'seg', role: 'group', 'aria-label': 'Colour scheme' }, ...(['system', 'light', 'dark'] as const).map((t) => h('button', { 'aria-pressed': String(state.settings.theme === t), onclick: () => { updateSettings({ theme: t }); draw(); } }, t === 'system' ? 'Auto' : t[0].toUpperCase() + t.slice(1))));
    const sw = h('div', { class: 'swatches', role: 'group', 'aria-label': 'Gradient presets' }, ...GRADIENTS.map((g) => { const b = h('button', { class: 'swatch', 'aria-label': g.name, title: g.name, 'aria-pressed': String(a.gradient === g.id), onclick: () => { updateAppearance({ gradient: g.id }); draw(); } }); b.style.background = `linear-gradient(135deg, ${g.a}, ${g.b})`; return b; }));
    const color = (key: 'accent' | 'text' | 'background' | 'surface' | 'panel', label: string, fallback: string) => {
      const i = h('input', { type: 'color', id: `c-${key}`, value: a[key] || fallback, 'aria-label': label });
      i.oninput = () => updateAppearance({ [key]: i.value });
      i.onchange = () => draw();
      const reset = h('button', { class: 'btn small ghost', onclick: () => { updateAppearance({ [key]: '' }); draw(); } }, a[key] ? 'Reset' : 'Default');
      reset.disabled = !a[key];
      return h('div', { class: 'colorrow' }, h('label', { for: `c-${key}` }, label), i, reset);
    };
    const range = (key: 'border' | 'shadow' | 'radius' | 'scale', label: string, min: number, max: number, step: number) => {
      const i = h('input', { type: 'range', id: `r-${key}`, min, max, step, value: String(a[key]), 'aria-label': label });
      i.oninput = () => updateAppearance({ [key]: Number(i.value) });
      return field(`r-${key}`, label, i);
    };
    const font = (key: 'headingFont' | 'bodyFont', label: string) => {
      const sel = h('select', { id: `f-${key}` }, ...(Object.keys(FONTS) as FontId[]).map((f) => h('option', { value: f }, FONTS[f].name)));
      sel.value = a[key];
      sel.onchange = () => updateAppearance({ [key]: sel.value });
      return field(`f-${key}`, label, sel);
    };
    const motion = h('select', { id: 'f-motion' }, h('option', { value: 'auto' }, 'Follow my device'), h('option', { value: 'reduce' }, 'Reduce motion'), h('option', { value: 'full' }, 'Full motion'));
    motion.value = a.motion;
    motion.onchange = () => updateAppearance({ motion: motion.value as 'auto' | 'reduce' | 'full' });
    const cs = getComputedStyle(document.documentElement);
    const ratio = contrastRatio(hexOf(cs.getPropertyValue('--ink')) ?? '#000000', hexOf(cs.getPropertyValue('--bg')) ?? '#ffffff');
    const contrast = h('p', { class: `notice ${ratio >= 4.5 ? 'ok' : 'warn'}`, role: 'status' }, ratio >= 4.5 ? `Text contrast ${ratio.toFixed(1)}:1. Readable.` : `Text contrast ${ratio.toFixed(1)}:1 is below the recommended 4.5:1. Choose a lighter or darker colour.`);
    const fileIn = h('input', { type: 'file', accept: 'application/json,.json', class: 'sr-only', tabindex: -1, 'aria-hidden': 'true' });
    fileIn.onchange = async () => { const f = fileIn.files?.[0]; if (!f) return; try { const t = importTheme(await f.text()); updateAppearance(t); toast('Theme imported.'); draw(); } catch (e) { toast(e instanceof Error ? e.message : 'Could not import that theme.', 'error'); } fileIn.value = ''; };
    root.append(
      h('div', { class: 'panel stack' }, h('h2', null, 'Layout'), h('p', { class: 'muted small' }, 'Switching layouts changes only how things are arranged. Your transfer keeps running.'), layouts),
      h('div', { class: 'panel stack' }, h('h2', null, 'Colour'), scheme, h('div', null, h('p', { class: 'label' }, 'Gradient'), sw), color('accent', 'Accent colour', '#4b3fe0'), color('text', 'Text colour', '#0e1a2b'), color('background', 'Background', '#eef2f7'), color('surface', 'Surface (cards)', '#ffffff'), color('panel', 'Panels and inputs', '#ffffff'), contrast),
      h('div', { class: 'panel stack' }, h('h2', null, 'Shape and depth'), range('radius', 'Corner roundness', 4, 32, 1), range('border', 'Border strength', 0, 100, 5), range('shadow', 'Shadow depth', 0, 100, 5), range('scale', 'Text size', 0.85, 1.3, 0.05)),
      h('div', { class: 'panel stack' }, h('h2', null, 'Typography'), font('headingFont', 'Heading font'), font('bodyFont', 'Body font'), field('f-motion', 'Motion', motion, 'Animations and the floating-window effects respect this.'), h('p', { class: 'muted small' }, 'All fonts are free, open-source and shipped with the app (no font servers).')),
      h('div', { class: 'row' }, h('button', { class: 'btn', id: 'theme-export', onclick: () => download('flashdrop-theme.json', exportTheme(current.a), 'application/json') }, icon('download'), 'Export theme'), h('button', { class: 'btn', onclick: () => fileIn.click() }, icon('plus'), 'Import theme'), fileIn, h('button', { class: 'btn danger', onclick: () => { updateAppearance({ ...normalizeAppearance(DEFAULT_APPEARANCE) }); draw(); } }, 'Reset appearance')));
  };
  draw();
  return { el: page('Themes and layouts', 'Make FlashDrop yours. Saved on this device.', root), update: () => {} };
}

function hexOf(css: string): string | null {
  const v = css.trim();
  if (/^#[0-9a-f]{6}$/i.test(v)) return v;
  const m = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(v);
  return m ? `#${[m[1], m[2], m[3]].map((n) => Number(n).toString(16).padStart(2, '0')).join('')}` : null;
}

/* ------------------------------------------------------------------- help */
export function helpScreen(): Screen {
  const q = (t: string, a: string) => h('details', { class: 'faq' }, h('summary', null, t), h('p', null, a));
  return { el: page('Help', 'Common problems and what to try.',
    h('div', null,
      q('Which mode should I use?', 'Online is the classic one-scan flow and may use an encrypted relay if the operator enabled one. Global Direct is for devices on different networks and refuses to use any relay. Local is for the same Wi-Fi or LAN and needs no internet at all.'),
      q('Global Direct says it could not connect', 'A direct path between two networks is not always possible. Carrier-grade NAT (most mobile data), symmetric NAT, VPNs and strict firewalls commonly block it, and distance does not matter. Run the network readiness check on both devices, try another network on one of them, or use Online mode if a relay is acceptable. Global Direct never falls back to a relay on its own.'),
      q('How does Local mode work?', 'The sender shows a code, the receiver pastes or scans it and shows a reply code, and the sender enters that. The devices then connect over the local network with no service involved. It fails on guest Wi-Fi with client isolation, and some browsers hide local addresses, which can stop it.'),
      q('How do several receivers work?', 'Turn on “Allow several receivers” on Send. One QR code is shown; each device that scans it appears in your list and you approve it individually. Each receiver has its own progress, and one failing never stops the others. How many are fed at once depends on your device.'),
      q('The devices will not connect', 'Some networks block direct connections (many mobile carriers, schools and offices). Open Diagnostics to see what was found. In Online mode a relay is used automatically if the operator set one up.'),
      q('My QR code expired or will not scan', 'Online and Global Direct codes work for a few minutes and once. Choose Start over for a fresh one, raise screen brightness and enlarge the QR. You can also copy the pairing code and paste it on the other device.'),
      q('The camera does not start', 'Allow camera access for this site in your browser settings. Scanning needs a working camera and a secure (https) page. You can paste the full QR pairing link instead.'),
      q('Large files fail on my phone', 'Safari and most mobile browsers cannot stream to disk, so the received file is held in memory and FlashDrop refuses transfers above that limit. Receive big files with Chrome or Edge on a computer.'),
      q('Can I resume after a dropped connection?', 'The connection itself cannot be resumed, but the receiving device can keep what it already had in private browser storage (where the browser supports it and Resumable receiving is on). Reconnect and send the same files: FlashDrop checks the stored part against the sender’s file before skipping it, and the final SHA-256 still covers the whole file. Desktop Chrome and Edge save straight to disk by default and do not resume unless you choose "On everywhere" in Settings. Nothing about this has been tested on a real phone yet. You can also pause and resume while the connection is alive.'),
      q('How fast is it?', 'As fast as your network and devices allow, and no faster. Speeds in FlashDrop are measured, never estimated. The loopback benchmark in Tools measures only this device, not a network.'),
      q('Keyboard shortcuts', 'Press ? anywhere for the list, or Ctrl/Cmd+K for the command palette.'))) };
}
