// @vitest-environment happy-dom
/**
 * Tests for features that previously had no dedicated automated test: storage hint, preview, wake lock, completion
 * notifications / sound / tab-title and badge progress, invite sharing, transfer queue and one-click retry.
 * happy-dom is not a real browser: the browser APIs (Notification, wakeLock, share, clipboard, storage) are replaced by
 * recording stubs, so these tests prove FlashDrop's own logic, not the browsers' implementations.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { storageHint } from '../../src/core/storage';
import { canPreview, codePanel, previewButton } from '../../src/ui/components';
import { endSession, queueBatch, retryLast, state } from '../../src/app/session';
import { requestNotifyPermission, syncEffects } from '../../src/app/effects';
import { makeFile } from './helpers';

const define = (obj: object, key: string, value: unknown) => Object.defineProperty(obj, key, { value, configurable: true, writable: true });
const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

// keep the (module-cached) toast container attached; remove everything else
const resetBody = () => [...document.body.children].filter((e) => !e.classList.contains('toasts')).forEach((e) => e.remove());
beforeEach(resetBody);

describe('storage hint', () => {
  const set = (estimate: unknown) => define(navigator, 'storage', estimate === undefined ? undefined : { estimate });
  afterEach(() => define(navigator, 'storage', undefined));
  it('reports available space and whether the transfer fits', async () => {
    set(async () => ({ quota: 1000, usage: 400 }));
    expect(await storageHint(500)).toEqual({ available: 600, enough: true });
    expect(await storageHint(601)).toEqual({ available: 600, enough: false });
  });
  it('never reports negative space', async () => {
    set(async () => ({ quota: 100, usage: 900 }));
    expect(await storageHint(1)).toEqual({ available: 0, enough: false });
  });
  it('says "unknown" (null) when the browser has no estimate API or it fails', async () => {
    set(undefined);
    expect(await storageHint(1)).toEqual({ available: null, enough: null });
    set(async () => { throw new Error('denied'); });
    expect(await storageHint(1)).toEqual({ available: null, enough: null });
    set(async () => ({ usage: 5 }));
    expect(await storageHint(1)).toEqual({ available: null, enough: null });
  });
});

describe('file preview', () => {
  beforeEach(() => {
    let n = 0;
    define(URL, 'createObjectURL', () => `blob:test/${++n}`);
    define(URL, 'revokeObjectURL', vi.fn());
  });
  it('previews only raster images and text; never SVG, HTML-as-markup, executables or archives', () => {
    expect(canPreview('a.png', 'image/png')).toBe(true);
    expect(canPreview('a.JPG', '')).toBe(true);
    expect(canPreview('notes.txt', 'text/plain')).toBe(true);
    expect(canPreview('data.json', '')).toBe(true);
    expect(canPreview('logo.svg', 'image/svg+xml')).toBe(false);
    expect(canPreview('setup.exe', 'application/x-msdownload')).toBe(false);
    expect(canPreview('a.zip', 'application/zip')).toBe(false);
  });
  it('shows text as inert text (markup is not interpreted), truncates long files, and toggles off', async () => {
    const html = '<img src=x onerror=alert(1)><script>alert(2)</script>';
    const root = previewButton(new Blob([html], { type: 'text/html' }), 'page.html');
    document.body.append(root);
    const btn = root.querySelector('button')!;
    btn.click();
    await vi.waitFor(() => expect(root.querySelector('pre')).not.toBeNull());
    expect(root.querySelector('pre')!.textContent).toBe(html);
    expect(root.querySelector('img')).toBeNull();
    expect(root.querySelector('script')).toBeNull();
    expect(btn.textContent).toBe('Hide preview');
    btn.click();
    expect((root.querySelector('.preview') as HTMLElement).hidden).toBe(true);
    expect(btn.textContent).toBe('Preview');

    const big = previewButton(new Blob(['x'.repeat(300 * 1024)], { type: 'text/plain' }), 'big.txt');
    big.querySelector('button')!.click();
    await vi.waitFor(() => expect(big.querySelector('pre')).not.toBeNull());
    expect(big.querySelector('pre')!.textContent!.endsWith('(truncated)')).toBe(true);
    expect(big.querySelector('pre')!.textContent!.length).toBeLessThan(300 * 1024);
  });
  it('shows images through an <img> with alt text and revokes the object URL when hidden', async () => {
    const root = previewButton(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }), 'pic.png');
    const btn = root.querySelector('button')!;
    btn.click();
    await vi.waitFor(() => expect(root.querySelector('img')).not.toBeNull());
    expect(root.querySelector('img')!.getAttribute('alt')).toBe('Preview of pic.png');
    btn.click();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:test/1');
  });
  it('hides the button for files that cannot be previewed', () => {
    const root = previewButton(new Blob(['MZ'], { type: 'application/x-msdownload' }), 'a.exe');
    expect(root.querySelector('button')!.hidden).toBe(true);
  });
});

describe('completion effects: wake lock, tab title, badge, notification, sound', () => {
  const lock = { release: vi.fn(async () => {}) };
  const request = vi.fn(async () => lock);
  const badge = vi.fn(async () => {});
  const clearBadge = vi.fn(async () => {});
  let notes: { title: string; body?: string }[];
  let beeps: number;
  const progress = (st: string, bytes: number, total = 100, error?: string) => ({ state: st, bytes, total, rate: 0, files: [], error, pausedByPeer: false, peak: 0, samples: [], rtt: null, chunk: 0 });
  const setSession = (st: string, bytes: number, startedAt: number, error?: string) => {
    state.session = { progress: progress(st, bytes, 100, error), startedAt, items: [{}] } as never;
  };
  beforeEach(() => {
    notes = [];
    beeps = 0;
    state.hub = null as never;
    state.session = null;
    state.prefs = { ...state.prefs, wakeLock: true, notify: false, sound: false };
    define(navigator, 'wakeLock', { request });
    define(navigator, 'setAppBadge', badge);
    define(navigator, 'clearAppBadge', clearBadge);
    define(document, 'visibilityState', 'hidden');
    class FakeNotification { static permission = 'granted'; static requestPermission = vi.fn(async () => 'granted'); constructor(t: string, o?: { body?: string }) { notes.push({ title: t, body: o?.body }); } }
    define(globalThis, 'Notification', FakeNotification);
    class FakeAudio { currentTime = 0; destination = {}; createOscillator() { beeps++; return { frequency: {}, connect: () => ({ connect: () => {} }), start() {}, stop() {} }; } createGain() { return { gain: {}, connect: () => ({}) }; } close = async () => {}; }
    define(window, 'AudioContext', FakeAudio);
    request.mockClear(); lock.release.mockClear(); badge.mockClear(); clearBadge.mockClear();
  });
  afterEach(() => { setSession('idle', 0, 0); state.session = null; syncEffects(); });

  it('keeps the screen awake only while a transfer is active, then releases it', async () => {
    setSession('transferring', 40, 1001);
    syncEffects(); await flush();
    expect(request).toHaveBeenCalledWith('screen');
    syncEffects(); await flush();
    expect(request).toHaveBeenCalledTimes(1); // idempotent: one lock, not one per update
    setSession('completed', 100, 1001);
    syncEffects(); await flush();
    expect(lock.release).toHaveBeenCalledTimes(1);
  });
  it('does not take a wake lock when the user turned the option off', async () => {
    state.prefs = { ...state.prefs, wakeLock: false };
    setSession('transferring', 10, 1002);
    syncEffects(); await flush();
    expect(request).not.toHaveBeenCalled();
    setSession('completed', 100, 1002);
    syncEffects();
  });
  it('survives a browser that refuses the wake lock', async () => {
    request.mockRejectedValueOnce(new Error('NotAllowedError'));
    setSession('transferring', 20, 1003);
    expect(() => syncEffects()).not.toThrow();
    await flush();
    setSession('completed', 100, 1003);
    syncEffects(); await flush();
  });
  it('shows progress in the tab title and app badge, and clears both afterwards', async () => {
    document.title = 'FlashDrop';
    setSession('transferring', 37, 1004);
    syncEffects();
    expect(document.title).toBe('37% · FlashDrop');
    expect(badge).toHaveBeenCalledWith(37);
    setSession('completed', 100, 1004);
    syncEffects(); await flush();
    expect(document.title).toBe('FlashDrop');
    expect(clearBadge).toHaveBeenCalled();
  });
  it('notifies once per finished transfer, only when enabled, granted and the tab is hidden', async () => {
    state.prefs = { ...state.prefs, notify: true };
    setSession('completed', 100, 1005);
    syncEffects(); syncEffects(); syncEffects();
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('Transfer finished');
    setSession('failed', 10, 1006, 'The connection to the other device was lost.');
    syncEffects();
    expect(notes).toHaveLength(2);
    expect(notes[1]).toEqual({ title: 'Transfer failed', body: 'The connection to the other device was lost.' });
  });
  it('stays silent when notifications are off, or the tab is visible', () => {
    setSession('completed', 100, 1007);
    syncEffects();
    expect(notes).toHaveLength(0);
    state.prefs = { ...state.prefs, notify: true };
    define(document, 'visibilityState', 'visible');
    setSession('completed', 100, 1008);
    syncEffects();
    expect(notes).toHaveLength(0);
  });
  it('plays a tone on completion only when sound is on', () => {
    setSession('completed', 100, 1009);
    syncEffects();
    expect(beeps).toBe(0);
    state.prefs = { ...state.prefs, sound: true };
    setSession('completed', 100, 1010);
    syncEffects();
    expect(beeps).toBe(1);
  });
  it('asks for notification permission only when undecided, and reports denial honestly', async () => {
    (Notification as unknown as { permission: string }).permission = 'denied';
    expect(await requestNotifyPermission()).toBe(false);
    (Notification as unknown as { permission: string }).permission = 'default';
    expect(await requestNotifyPermission()).toBe(true);
    define(globalThis, 'Notification', undefined);
    expect(await requestNotifyPermission()).toBe(false);
  });
});

describe('invite sharing', () => {
  const LINK = 'https://example.test/FlashDrop/#/join/abc.def.ghi';
  afterEach(() => { define(navigator, 'share', undefined); define(navigator, 'clipboard', undefined); });
  const build = async (kind: 'link' | 'local' | 'lobby' = 'link') => {
    const p = codePanel(kind);
    document.body.append(p.el);
    await p.set(LINK, 60_000);
    return p.el as HTMLElement;
  };
  it('copies the pairing code to the clipboard', async () => {
    const writeText = vi.fn(async () => {});
    define(navigator, 'clipboard', { writeText });
    const el = await build();
    (el.querySelector('#copy-code') as HTMLButtonElement).click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(LINK);
  });
  it('offers Share only where the Web Share API exists, and shares exactly the invite link', async () => {
    const without = await build();
    expect(without.querySelector('#share-code')).toBeNull();
    resetBody();
    const share = vi.fn(async () => {});
    define(navigator, 'share', share);
    const el = await build();
    (el.querySelector('#share-code') as HTMLButtonElement).click();
    await flush();
    expect(share).toHaveBeenCalledWith({ title: 'FlashDrop', text: 'Open this link in FlashDop to receive files:'.replace('FlashDop', 'FlashDrop'), url: LINK });
  });
  it('a cancelled share is not an error, and a failed copy tells the person what to do', async () => {
    define(navigator, 'share', vi.fn(async () => { throw new DOMException('cancelled', 'AbortError'); }));
    const el = await build();
    expect(() => (el.querySelector('#share-code') as HTMLButtonElement).click()).not.toThrow();
    await flush();
    define(navigator, 'clipboard', { writeText: vi.fn(async () => { throw new Error('blocked'); }) });
    (el.querySelector('#copy-code') as HTMLButtonElement).click();
    await flush();
    expect(document.body.textContent).toMatch(/Could not copy/);
  });
  it('reveals the code as read-only text only on request, and hides it again', async () => {
    const el = await build();
    expect(el.querySelector('textarea')).toBeNull();
    const show = el.querySelector('#show-code') as HTMLButtonElement;
    show.click();
    const ta = el.querySelector('textarea') as HTMLTextAreaElement;
    expect(ta.value).toBe(LINK);
    expect(ta.readOnly).toBe(true);
    expect(show.getAttribute('aria-expanded')).toBe('true');
    show.click();
    expect(el.querySelector('textarea')).toBeNull();
  });
  it('local codes cannot be shared as an invite link', async () => {
    define(navigator, 'share', vi.fn(async () => {}));
    const el = await build('local');
    expect((el.querySelector('#share-code') as HTMLElement).hidden).toBe(true);
  });
});

describe('transfer queue', () => {
  const queueOf = () => (state.session as unknown as { queue: { path: string[] }[][] }).queue;
  const item = (n: string) => ({ file: makeFile(n, new Uint8Array(4)), path: [n] });
  afterEach(() => { state.session = null; });
  it('adds batches behind the current one, in order', () => {
    state.session = { role: 'send', queue: [] } as never;
    queueBatch([item('a')]);
    queueBatch([item('b'), item('c')]);
    expect(queueOf().map((b) => b.map((i) => i.path[0]))).toEqual([['a'], ['b', 'c']]);
  });
  it('ignores empty batches, a missing session, and receiver sessions', () => {
    state.session = null;
    expect(() => queueBatch([item('a')])).not.toThrow();
    state.session = { role: 'send', queue: [] } as never;
    queueBatch([]);
    expect(queueOf()).toHaveLength(0);
    state.session = { role: 'receive', queue: [] } as never;
    queueBatch([item('a')]);
    expect(queueOf()).toHaveLength(0);
  });
});

describe('one-click retry', () => {
  afterEach(() => { endSession(); state.lastSend = null as never; });
  it('does nothing when there is nothing to retry', () => {
    state.lastSend = null as never;
    expect(retryLast()).toBeNull();
  });
  it('starts a fresh send session with the same files and mode', () => {
    const items = [{ file: makeFile('keep.bin', new Uint8Array(8)), path: ['keep.bin'] }];
    state.lastSend = { items, mode: 'online', multi: false } as never;
    const s = retryLast();
    expect(s).not.toBeNull();
    expect(s!.role).toBe('send');
    expect(s!.mode).toBe('online');
    expect(s!.items).toBe(items);
    expect(state.session).toBe(s);
  });
});
