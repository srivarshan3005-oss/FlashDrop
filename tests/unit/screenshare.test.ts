/** Screen-share logic with FAKE browser objects. Proves the state machine and parsing; does not prove real capture or video. */
import { describe, expect, it, vi } from 'vitest';
import { PRESETS, ScreenShare, VideoStatsSampler, applyQuality, parseShareMsg, shareMsg, supportsScreenShare } from '../../src/core/screenshare';

class FakeTrack {
  kind = 'video';
  stopped = false;
  contentHint = '';
  private l = new Map<string, (() => void)[]>();
  constructor(private surface = 'monitor') {}
  addEventListener(t: string, f: () => void) { this.l.set(t, [...(this.l.get(t) ?? []), f]); }
  fire(t: string) { (this.l.get(t) ?? []).forEach((f) => f()); }
  stop() { this.stopped = true; }
  getSettings() { return { displaySurface: this.surface }; }
}
class FakeStream {
  constructor(public tracks: FakeTrack[]) {}
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
}
const asStream = (s: FakeStream) => s as unknown as MediaStream;
const md = (impl: () => Promise<FakeStream>) => ({ getDisplayMedia: vi.fn(async () => asStream(await impl())) });
const err = (name: string, message = 'x') => Object.assign(new Error(message), { name });

describe('support detection', () => {
  it('needs getDisplayMedia', () => {
    expect(supportsScreenShare(undefined)).toBe(false);
    expect(supportsScreenShare({})).toBe(false);
    expect(supportsScreenShare(md(async () => new FakeStream([])))).toBe(true);
  });
});

describe('ScreenShare lifecycle', () => {
  it('never captures until start() is called', () => {
    const m = md(async () => new FakeStream([new FakeTrack()]));
    new ScreenShare(m);
    expect(m.getDisplayMedia).not.toHaveBeenCalled();
  });

  it('asks for video only, no audio, and reports the picked surface', async () => {
    const t = new FakeTrack('window');
    const m = md(async () => new FakeStream([t]));
    const s = new ScreenShare(m);
    await s.start(PRESETS.smooth);
    expect(m.getDisplayMedia).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
    expect(s.state).toBe('ready');
    expect(s.surface).toBe('window');
    expect(t.contentHint).toBe('motion');
    s.markSharing();
    expect(s.state).toBe('sharing');
  });

  it('a second start() does not open a second picker', async () => {
    const m = md(async () => new FakeStream([new FakeTrack()]));
    const s = new ScreenShare(m);
    const a = await s.start();
    expect(await s.start()).toBe(a);
    expect(m.getDisplayMedia).toHaveBeenCalledTimes(1);
  });

  it('reports unsupported without calling the browser', async () => {
    const s = new ScreenShare({});
    expect(await s.start()).toBeNull();
    expect(s.state).toBe('unsupported');
  });

  it.each(['NotAllowedError', 'AbortError'])('treats %s as the person declining and captures nothing', async (name) => {
    const s = new ScreenShare({ getDisplayMedia: async () => { throw err(name); } });
    expect(await s.start()).toBeNull();
    expect(s.state).toBe('denied');
    expect(s.stream).toBeNull();
  });

  it('reports other failures without claiming the person refused', async () => {
    const s = new ScreenShare({ getDisplayMedia: async () => { throw err('NotReadableError', 'busy'); } });
    await s.start();
    expect(s.state).toBe('error');
    expect(s.message).toContain('busy');
  });

  it('stops every track if the browser returns no video', async () => {
    const audio = new FakeTrack();
    audio.kind = 'audio';
    const s = new ScreenShare(md(async () => new FakeStream([audio])));
    await s.start();
    expect(s.state).toBe('error');
    expect(audio.stopped).toBe(true);
  });

  it('ending the share from the browser UI stops it here too', async () => {
    const t = new FakeTrack();
    const s = new ScreenShare(md(async () => new FakeStream([t])));
    await s.start();
    s.markSharing();
    t.fire('ended');
    expect(s.state).toBe('stopped');
    expect(t.stopped).toBe(true);
    expect(s.stream).toBeNull();
  });

  it('stop() stops all tracks and is safe to repeat', async () => {
    const t = new FakeTrack();
    const s = new ScreenShare(md(async () => new FakeStream([t])));
    await s.start();
    const changes = vi.fn();
    s.onChange = changes;
    s.stop();
    s.stop();
    expect(t.stopped).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
  });

  it('can be started again after stopping', async () => {
    const m = md(async () => new FakeStream([new FakeTrack()]));
    const s = new ScreenShare(m);
    await s.start();
    s.stop();
    await s.start();
    expect(m.getDisplayMedia).toHaveBeenCalledTimes(2);
    expect(s.state).toBe('ready');
  });
});

describe('applyQuality', () => {
  it('sets bitrate, frame rate and scale on the first encoding', async () => {
    const params: RTCRtpSendParameters = { encodings: [{}], headerExtensions: [], rtcp: {}, codecs: [], transactionId: '1' } as unknown as RTCRtpSendParameters;
    const sender = { getParameters: () => params, setParameters: vi.fn(async () => {}) };
    expect(await applyQuality(sender, PRESETS.saver)).toBe(true);
    expect(params.encodings[0]).toMatchObject({ maxBitrate: 800_000, maxFramerate: 15, scaleResolutionDownBy: 2 });
  });
  it('creates the encoding list when the browser has none', async () => {
    const params = { codecs: [] } as unknown as RTCRtpSendParameters;
    const sender = { getParameters: () => params, setParameters: vi.fn(async () => {}) };
    expect(await applyQuality(sender, PRESETS.detail)).toBe(true);
    expect(params.encodings).toHaveLength(1);
  });
  it('returns false when there is no sender or the browser refuses', async () => {
    expect(await applyQuality(null, PRESETS.balanced)).toBe(false);
    const bad = { getParameters: () => ({ encodings: [{}] }) as RTCRtpSendParameters, setParameters: async () => { throw new Error('no'); } };
    expect(await applyQuality(bad, PRESETS.balanced)).toBe(false);
  });
  it('updates the content hint on the track', async () => {
    const track = { contentHint: '' };
    await applyQuality(null, PRESETS.smooth, track);
    expect(track.contentHint).toBe('motion');
  });
});

describe('share control messages', () => {
  it('round-trips stop and hello', () => {
    expect(parseShareMsg(shareMsg({ app: 'fd-share', t: 'stop' }))).toEqual({ app: 'fd-share', t: 'stop' });
    expect(parseShareMsg(shareMsg({ app: 'fd-share', t: 'hello', name: 'Laptop' }))).toEqual({ app: 'fd-share', t: 'hello', name: 'Laptop' });
  });
  it('cleans control characters from names and ignores everything else', () => {
    expect(parseShareMsg('{"app":"fd-share","t":"hello","name":"A\\u0000B"}')).toEqual({ app: 'fd-share', t: 'hello', name: 'AB' });
    for (const bad of [null, 5, '', 'nope', '{"t":"stop"}', '{"app":"x","t":"stop"}', '{"app":"fd-share","t":"run"}', '{"app":"fd-share","t":"hello","name":5}', `{"app":"fd-share","t":"hello","name":"${'x'.repeat(2000)}"}`, '[]', 'null']) expect(parseShareMsg(bad)).toBeNull();
  });
});

describe('VideoStatsSampler', () => {
  it('computes bitrate between samples and reads frame data', () => {
    const s = new VideoStatsSampler();
    const rep = (bytes: number) => [{ type: 'outbound-rtp', kind: 'video', bytesSent: bytes, framesPerSecond: 29.6, frameWidth: 1920, frameHeight: 1080, qualityLimitationReason: 'bandwidth' }];
    expect(s.sample(rep(0), 0, 'outbound')?.bitrateKbps).toBe(0);
    const r = s.sample(rep(375_000), 1000, 'outbound')!;
    expect(r).toMatchObject({ bitrateKbps: 3000, fps: 30, width: 1920, height: 1080, limitedBy: 'bandwidth' });
  });
  it('ignores audio and unrelated stats, and tolerates missing fields', () => {
    const s = new VideoStatsSampler();
    expect(s.sample([{ type: 'outbound-rtp', kind: 'audio', bytesSent: 5 }, { type: 'candidate-pair' }], 0, 'outbound')).toBeNull();
    expect(s.sample([{ type: 'inbound-rtp', kind: 'video' }], 0, 'inbound')).toMatchObject({ bitrateKbps: 0, fps: 0, limitedBy: '' });
  });
  it('does not report a negative rate when a counter resets', () => {
    const s = new VideoStatsSampler();
    s.sample([{ type: 'outbound-rtp', kind: 'video', bytesSent: 1000 }], 0, 'outbound');
    expect(s.sample([{ type: 'outbound-rtp', kind: 'video', bytesSent: 10 }], 1000, 'outbound')?.bitrateKbps).toBe(0);
  });
});
