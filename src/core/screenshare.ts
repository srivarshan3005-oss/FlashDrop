/**
 * Screen sharing over a direct local connection (Local mode: no STUN, no relay, no server). Capture is started only by
 * the person, through the browser's own picker; the browser shows its own sharing indicator and Stop control, and ending
 * the share there ends it here. Video travels as a WebRTC media track, never through the file-transfer channel.
 * Audio is not captured. Remote control is not offered: a web page cannot inject operating-system input.
 */
import { stripControl } from './sanitize';

export type ShareState = 'idle' | 'requesting' | 'ready' | 'sharing' | 'stopped' | 'denied' | 'unsupported' | 'error';

export interface QualityPreset {
  id: 'detail' | 'balanced' | 'smooth' | 'saver';
  label: string;
  maxBitrate: number;
  maxFramerate: number;
  scaleDown: number;
  hint: 'detail' | 'motion';
}
export const PRESETS: Record<QualityPreset['id'], QualityPreset> = {
  detail: { id: 'detail', label: 'Sharp text (15 fps)', maxBitrate: 6_000_000, maxFramerate: 15, scaleDown: 1, hint: 'detail' },
  balanced: { id: 'balanced', label: 'Balanced (30 fps)', maxBitrate: 3_000_000, maxFramerate: 30, scaleDown: 1, hint: 'detail' },
  smooth: { id: 'smooth', label: 'Smooth motion (30 fps)', maxBitrate: 2_500_000, maxFramerate: 30, scaleDown: 1, hint: 'motion' },
  saver: { id: 'saver', label: 'Low bandwidth', maxBitrate: 800_000, maxFramerate: 15, scaleDown: 2, hint: 'detail' },
};

export interface DisplayCapture {
  getDisplayMedia(c?: DisplayMediaStreamOptions): Promise<MediaStream>;
}

export const supportsScreenShare = (md: Partial<DisplayCapture> | undefined = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices): boolean =>
  typeof md?.getDisplayMedia === 'function' && (typeof isSecureContext === 'undefined' || isSecureContext);

export class ScreenShare {
  state: ShareState = 'idle';
  message = '';
  stream: MediaStream | null = null;
  /** 'monitor', 'window' or 'browser' when the browser says what was picked */
  surface = '';
  onChange: (() => void) | null = null;
  /** Bumped by stop(): a capture that finishes after a stop is released at once instead of becoming live. */
  private epoch = 0;

  constructor(private md: Partial<DisplayCapture> | undefined = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices) {}

  private set(s: ShareState, message = '') {
    this.state = s;
    this.message = message;
    this.onChange?.();
  }

  /** Must be called from a click or key press: the browser refuses otherwise. Never starts capture by itself. */
  async start(preset: QualityPreset = PRESETS.balanced): Promise<MediaStream | null> {
    if (this.state === 'requesting' || this.state === 'ready' || this.state === 'sharing') return this.stream;
    if (!supportsScreenShare(this.md)) {
      this.set('unsupported', 'This browser cannot share its screen here. Use a current Chrome, Edge or Firefox on a computer, over HTTPS.');
      return null;
    }
    this.set('requesting', 'Choose what to share in the browser dialog.');
    const epoch = ++this.epoch;
    let stream: MediaStream | null = null;
    try {
      stream = await this.md!.getDisplayMedia!({ video: { frameRate: { ideal: preset.maxFramerate, max: preset.maxFramerate } }, audio: false });
      if (epoch !== this.epoch) {
        // stop() ran while the dialog was open (the person left, the viewer vanished): never go live afterwards.
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('The browser returned no video.');
      track.contentHint = preset.hint;
      track.addEventListener('ended', () => this.stop('The shared screen or window was closed.'));
      this.stream = stream;
      this.surface = track.getSettings?.().displaySurface ?? '';
      this.set('ready', 'Ready. Connect a viewer to begin.');
      return stream;
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      if (epoch !== this.epoch) return null; // stopped meanwhile: keep the 'stopped' state
      const name = e instanceof Error ? e.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') this.set('denied', 'Screen sharing was not allowed, or the dialog was closed. Nothing was captured.');
      else this.set('error', `Could not start screen sharing: ${e instanceof Error ? e.message : 'unknown error'}.`);
      return null;
    }
  }

  /** The viewer connected: the share is now visible to someone. */
  markSharing() {
    if (this.state === 'ready') this.set('sharing', 'Your screen is being shown.');
  }

  /** Always safe to call again. Stops every captured track so the browser's sharing indicator disappears. */
  stop(reason = 'You stopped sharing.') {
    if (this.state === 'stopped' || this.state === 'idle') return;
    this.epoch++;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.set('stopped', reason);
  }
}

/** Apply bitrate, frame rate and resolution limits to the outgoing video. Returns false when the browser refuses. */
export async function applyQuality(sender: Pick<RTCRtpSender, 'getParameters' | 'setParameters'> | null, p: QualityPreset, track?: { contentHint: string } | null): Promise<boolean> {
  if (track) track.contentHint = p.hint;
  if (!sender) return false;
  try {
    const params = sender.getParameters();
    if (!params.encodings?.length) params.encodings = [{}];
    const e = params.encodings[0];
    e.maxBitrate = p.maxBitrate;
    e.maxFramerate = p.maxFramerate;
    e.scaleResolutionDownBy = p.scaleDown;
    await sender.setParameters(params);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ control messages on the data channel */

export type ShareMsg = { app: 'fd-share'; t: 'hello'; name: string } | { app: 'fd-share'; t: 'stop' };

/** Strictly parse a control message from the other device. Anything else is ignored. */
export function parseShareMsg(raw: unknown): ShareMsg | null {
  if (typeof raw !== 'string' || raw.length > 2000) return null;
  let o: unknown;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof o !== 'object' || o === null) return null;
  const m = o as Record<string, unknown>;
  if (m.app !== 'fd-share') return null;
  if (m.t === 'stop') return { app: 'fd-share', t: 'stop' };
  if (m.t === 'hello' && typeof m.name === 'string' && m.name.length <= 100) return { app: 'fd-share', t: 'hello', name: stripControl(m.name).slice(0, 60) || 'Unknown device' };
  return null;
}
export const shareMsg = (m: ShareMsg) => JSON.stringify(m);

/* ------------------------------------------------------------------ statistics */

export interface VideoStats {
  bitrateKbps: number;
  fps: number;
  width: number;
  height: number;
  /** why the encoder reduced quality, when the browser says ('bandwidth', 'cpu') */
  limitedBy: string;
  packetsLost: number;
}

/** Turns successive getStats() reports into rates. Fields a browser does not expose stay at 0. */
export class VideoStatsSampler {
  private last: { t: number; bytes: number } | null = null;
  sample(stats: Iterable<Record<string, unknown>>, now: number, dir: 'outbound' | 'inbound'): VideoStats | null {
    const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : 0);
    for (const s of stats) {
      if (s.type !== `${dir}-rtp` || (s.kind ?? s.mediaType) !== 'video') continue;
      const bytes = num(dir === 'outbound' ? s.bytesSent : s.bytesReceived);
      let kbps = 0;
      if (this.last && now > this.last.t && bytes >= this.last.bytes) kbps = Math.round(((bytes - this.last.bytes) * 8) / (now - this.last.t));
      this.last = { t: now, bytes };
      return {
        bitrateKbps: kbps,
        fps: Math.round(num(s.framesPerSecond)),
        width: num(s.frameWidth),
        height: num(s.frameHeight),
        limitedBy: typeof s.qualityLimitationReason === 'string' && s.qualityLimitationReason !== 'none' ? s.qualityLimitationReason : '',
        packetsLost: num(s.packetsLost),
      };
    }
    return null;
  }
}
