import { securityLabel } from '../core/security-status';
import { h, icon, toast } from './dom';
import { page } from './screens';
import { codePanel, type Screen } from './components';
import { LocalReceiver, LocalSender } from '../core/local';
import { PRESETS, ScreenShare, VideoStatsSampler, applyQuality, parseShareMsg, shareMsg, supportsScreenShare, type QualityPreset } from '../core/screenshare';
import type { Channel } from '../core/protocol';
import { state } from '../app/session';

const statsText = (s: { bitrateKbps: number; fps: number; width: number; height: number; limitedBy: string; packetsLost: number } | null) =>
  s ? `${s.width && s.height ? `${s.width}×${s.height}, ` : ''}${s.fps} fps, ${(s.bitrateKbps / 1000).toFixed(1)} Mbit/s${s.limitedBy ? `, limited by ${s.limitedBy}` : ''}${s.packetsLost ? `, ${s.packetsLost} packets lost` : ''}` : '';

/**
 * Share this device's screen with another device on the same network, or watch one. No account, no server: the two
 * devices exchange a code (or QR) once, then video goes directly between them. Same-network only (Local mode).
 */
export function shareScreen(): Screen {
  const originalTitle = document.title;
  const share = new ScreenShare();
  const sampler = new VideoStatsSampler();
  let sender: LocalSender | null = null;
  let senderChannel: Channel | null = null;
  let viewerName = '';
  let timer: ReturnType<typeof setInterval> | null = null;
  let preset: QualityPreset = PRESETS.balanced;

  /* ---------------------------------------------------------------- share this screen */
  const status = h('p', { class: 'label', role: 'status', id: 'share-status' });
  const detail = h('p', { class: 'muted small', id: 'share-stats' });
  const quality = h('select', { id: 'share-quality', 'aria-label': 'Sharing quality' }, ...Object.values(PRESETS).map((p) => h('option', { value: p.id }, p.label)));
  quality.value = preset.id;
  const start = h('button', { class: 'btn primary', id: 'share-start' }, icon('send'), 'Choose what to share');
  const stop = h('button', { class: 'btn danger', id: 'share-stop', hidden: true }, icon('x'), 'Stop sharing');
  const codeHolder = h('div', { class: 'stack', hidden: true });
  const cp = codePanel('local');
  const reply = h('textarea', { id: 'share-reply', placeholder: 'Paste the viewer’s reply code here', 'aria-label': 'Reply code from the viewer' });
  const connect = h('button', { class: 'btn', id: 'share-connect' }, 'Connect');
  codeHolder.append(h('p', { class: 'muted' }, '1. Show this code to the viewer (they open Share screen, Watch). 2. Paste the reply code they show you.'), cp.el, reply, connect);

  const endSharing = (reason?: string) => {
    if (senderChannel?.readyState === 'open') {
      try { senderChannel.send(shareMsg({ app: 'fd-share', t: 'stop' })); } catch { /* already closed */ }
    }
    share.stop(reason);
    sender?.close();
    sender = null;
    senderChannel = null;
    if (timer) clearInterval(timer);
    timer = null;
    document.title = originalTitle;
  };
  share.onChange = () => drawShare();

  start.onclick = async () => {
    preset = PRESETS[quality.value as QualityPreset['id']] ?? PRESETS.balanced;
    const stream = await share.start(preset); // runs from this click, as the browser requires
    if (!stream) return;
    const s = new LocalSender({ stream });
    sender = s;
    s.onChange = () => {
      if (s.phase === 'failed' || s.phase === 'closed') { if (sender === s) endSharing(s.error || 'The connection ended.'); }
      drawShare();
    };
    s.onConnected = (ch) => {
      senderChannel = ch;
      share.markSharing();
      document.title = '● Sharing your screen — FlashDrop';
      ch.onmessage = (ev) => { const m = parseShareMsg(ev.data); if (m?.t === 'hello') { viewerName = m.name; drawShare(); } };
      ch.onclose = () => { if (sender === s) endSharing('The viewer disconnected.'); };
      ch.send(shareMsg({ app: 'fd-share', t: 'hello', name: state.settings.deviceName }));
      void applyQuality(s.peer?.videoSender() ?? null, preset, share.stream?.getVideoTracks()[0]);
      timer = setInterval(async () => {
        const rep = await s.peer?.getStats().catch(() => null);
        if (!rep) return;
        const arr: Record<string, unknown>[] = [];
        rep.forEach((v) => arr.push(v as Record<string, unknown>));
        detail.textContent = statsText(sampler.sample(arr, performance.now(), 'outbound'));
      }, 2000);
    };
    await s.start();
    drawShare();
  };
  quality.onchange = () => {
    preset = PRESETS[quality.value as QualityPreset['id']] ?? PRESETS.balanced;
    if (share.state === 'sharing' || share.state === 'ready') void applyQuality(sender?.peer?.videoSender() ?? null, preset, share.stream?.getVideoTracks()[0]);
  };
  stop.onclick = () => { endSharing(); toast('Sharing stopped.'); drawShare(); };
  connect.onclick = () => { if (sender && reply.value.trim()) void sender.applyAnswer(reply.value.trim()); };

  let lastCode = '';
  const drawShare = () => {
    const active = share.state === 'ready' || share.state === 'sharing' || share.state === 'requesting';
    start.disabled = active;
    stop.hidden = !(share.state === 'ready' || share.state === 'sharing');
    status.textContent = !supportsScreenShare() && share.state === 'idle' ? 'This browser cannot share its screen. Use a current Chrome, Edge or Firefox on a computer, over HTTPS. You can still watch a screen shared by another device.' : share.state === 'sharing' ? `Sharing ${share.surface === 'monitor' ? 'your whole screen' : share.surface === 'window' ? 'a window' : share.surface === 'browser' ? 'a browser tab' : 'your screen'}${viewerName ? ` with ${viewerName}` : ''}. Press Stop sharing at any time, or use the browser’s own Stop sharing bar.` : share.message;
    if (!supportsScreenShare()) start.disabled = true;
    const code = sender?.phase === 'code' ? sender.offerCode : '';
    codeHolder.hidden = !code;
    if (code && code !== lastCode) { lastCode = code; void cp.set(code, 0); }
    if (sender?.error) status.textContent = sender.error;
    else if (sender) status.textContent += ` ${securityLabel(sender)}.`;
  };

  /* ---------------------------------------------------------------- watch a screen */
  let viewer: LocalReceiver | null = null;
  let watchTimer: ReturnType<typeof setInterval> | null = null;
  const viewSampler = new VideoStatsSampler();
  const vStatus = h('p', { class: 'label', role: 'status', id: 'watch-status' }, 'Paste the code the sharer shows you.');
  const vStats = h('p', { class: 'muted small', id: 'watch-stats' });
  const vIn = h('textarea', { id: 'watch-offer', placeholder: 'Paste the sharer’s code here (starts with FDL1.)', 'aria-label': 'Code from the sharer' });
  const vGo = h('button', { class: 'btn primary', id: 'watch-go' }, 'Create reply code');
  const vStop = h('button', { class: 'btn danger', id: 'watch-stop', hidden: true }, icon('x'), 'Stop watching');
  const vFull = h('button', { class: 'btn', id: 'watch-full', hidden: true }, 'Full screen');
  const video = h('video', { id: 'watch-video', autoplay: true, playsinline: true, muted: true, hidden: true, 'aria-label': 'Shared screen' }) as HTMLVideoElement;
  video.muted = true;
  const vCode = codePanel('local');
  const vCodeBox = h('div', { class: 'stack', hidden: true }, h('p', { class: 'muted' }, 'Show this reply code to the sharer. They paste it and press Connect.'), vCode.el);

  const endWatching = (msg: string) => {
    viewer?.close();
    viewer = null;
    if (watchTimer) clearInterval(watchTimer);
    watchTimer = null;
    video.srcObject = null;
    video.hidden = true;
    vStop.hidden = true;
    vFull.hidden = true;
    vGo.disabled = false;
    vStatus.textContent = msg;
  };
  vGo.onclick = async () => {
    const r = new LocalReceiver();
    viewer = r;
    vGo.disabled = true;
    r.onStream = (s) => { video.srcObject = s; video.hidden = false; vFull.hidden = false; void video.play().catch(() => {}); };
    r.onChange = () => {
      if (r.phase === 'answer') { vCodeBox.hidden = false; void vCode.set(r.answerCode, 0); vStatus.textContent = 'Show the reply code to the sharer.'; }
      if (r.phase === 'failed' || r.phase === 'closed') { if (viewer === r) endWatching(r.error || 'The connection ended.'); }
    };
    r.onConnected = (ch) => {
      vCodeBox.hidden = true;
      vStop.hidden = false;
      vStatus.textContent = 'Connected. Waiting for the screen…';
      ch.onmessage = (ev) => { const m = parseShareMsg(ev.data); if (m?.t === 'stop') endWatching('The sender stopped sharing.'); };
      ch.onclose = () => { if (viewer === r) endWatching('The sender disconnected.'); };
      ch.send(shareMsg({ app: 'fd-share', t: 'hello', name: state.settings.deviceName }));
      watchTimer = setInterval(async () => {
        const rep = await r.peer?.getStats().catch(() => null);
        if (!rep) return;
        const arr: Record<string, unknown>[] = [];
        rep.forEach((v) => arr.push(v as Record<string, unknown>));
        vStats.textContent = statsText(viewSampler.sample(arr, performance.now(), 'inbound'));
      }, 2000);
    };
    await r.start(vIn.value.trim());
    if (r.phase === 'failed') { vStatus.textContent = r.error; vGo.disabled = false; }
  };
  vStop.onclick = () => endWatching('Stopped watching.');
  vFull.onclick = () => void video.requestFullscreen?.().catch(() => {});

  drawShare();
  const el = page('Share screen', 'Show this device’s screen on another device on the same network, or watch one. Nothing is uploaded and nothing is recorded.',
    h('div', { class: 'panel stack' }, h('h2', null, 'Share your screen'),
      h('p', { class: 'muted' }, 'You choose the screen, window or tab in your browser’s own dialog. The other person sees exactly what you pick. Sound is not shared. Same Wi-Fi or network only; there is no server or relay. This is view only: the viewer cannot control your device.'),
      h('label', { for: 'share-quality', class: 'label' }, 'Quality'), quality, h('div', { class: 'row' }, start, stop), status, detail, codeHolder),
    h('div', { class: 'panel stack' }, h('h2', null, 'Watch a screen'), vIn, h('div', { class: 'row' }, vGo, vStop, vFull), vCodeBox, vStatus, vStats, video),
    h('div', { class: 'notice' }, icon('info'), 'Sharing a screen and sending large files at the same time share one network and slow each other down. Finish the transfer first for best results.'));
  // Closing or leaving the page (including entering the back/forward cache) ends capture and any viewer connection.
  const onPageHide = () => { endSharing('The page was closed.'); endWatching(''); };
  addEventListener('pagehide', onPageHide);
  return { el, destroy: () => { removeEventListener('pagehide', onPageHide); endSharing(); endWatching(''); } };
}
