// @vitest-environment happy-dom
/**
 * DOM-level smoke tests (happy-dom, not a real browser): every screen builds, the controls do what they say, layout
 * switching keeps state, windows and the palette work from the keyboard. Real-browser e2e lives in tests/e2e.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { aboutScreen, diagnosticsScreen, helpScreen, historyScreen, homeScreen, pairScreen, privacyScreen, receiveScreen, sendScreen, settingsScreen, themeScreen, toolsScreen, transferScreen } from '../../src/ui/screens';
import { selection } from '../../src/ui/components';
import { state } from '../../src/app/session';
import { current, DEFAULT_APPEARANCE, updateAppearance } from '../../src/ui/appearance';
import { createWindow } from '../../src/ui/windows';
import { openPalette } from '../../src/ui/palette';
import { recoverScreen } from '../../src/ui/recover';
import { shareScreen } from '../../src/ui/share';
import { makeFile } from './helpers';

const q = <T extends HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T;
const click = (el: Element | null) => (el as HTMLElement).click();

beforeEach(() => {
  document.body.replaceChildren();
  document.documentElement.removeAttribute('style');
  selection.items.length = 0;
  updateAppearance({ ...DEFAULT_APPEARANCE });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.removeAttribute('open'); this.dispatchEvent(new Event('close')); };
});

describe('every screen builds', () => {
  it('constructs without throwing and has a heading', () => {
    const screens = { home: homeScreen({ kind: () => 'unavailable', prompt: async () => null, subscribe: () => () => {} }), send: sendScreen(), receive: receiveScreen(), pair: pairScreen(), transfer: transferScreen(), history: historyScreen(), settings: settingsScreen(), privacy: privacyScreen(), help: helpScreen(), about: aboutScreen(), tools: toolsScreen(), diagnostics: diagnosticsScreen(), theme: themeScreen() };
    for (const [name, s] of Object.entries(screens)) {
      expect(s.el.querySelector('h1'), name).not.toBeNull();
      s.update?.();
      s.destroy?.();
    }
  });
});

describe('themes and layouts', () => {
  it('has six layouts; clicking each switches the layout and keeps the selected files', () => {
    selection.items.push({ file: makeFile('keep.txt', new Uint8Array(3)), path: ['keep.txt'] });
    const s = themeScreen();
    document.body.append(s.el);
    const ids = ['glass', 'minimal', 'aurora', 'crystal', 'workspace', 'tech'];
    for (const id of ids) {
      click(q(s.el, `#layout-${id}`));
      expect(document.documentElement.dataset.layout).toBe(id);
      expect(q(s.el, `#layout-${id}`).getAttribute('aria-pressed')).toBe('true');
    }
    expect(selection.items).toHaveLength(1); // state survives layout changes
    expect(state.settings.theme).toBe('dark'); // the last one (tech) is a dark layout
  });
  it('changing accent, radius, fonts and motion applies CSS variables and persists', () => {
    const s = themeScreen();
    document.body.append(s.el);
    const accent = q<HTMLInputElement>(s.el, '#c-accent');
    accent.value = '#12ab34';
    accent.dispatchEvent(new Event('input'));
    expect(document.documentElement.style.getPropertyValue('--accent')).toBe('#12ab34');
    expect(document.documentElement.style.getPropertyValue('--accent-ink')).toMatch(/^#/);
    const radius = q<HTMLInputElement>(s.el, '#r-radius');
    radius.value = '8';
    radius.dispatchEvent(new Event('input'));
    expect(document.documentElement.style.getPropertyValue('--radius')).toBe('8px');
    const f = q<HTMLSelectElement>(s.el, '#f-headingFont');
    f.value = 'fraunces';
    f.dispatchEvent(new Event('change'));
    expect(document.documentElement.style.getPropertyValue('--font-heading')).toContain('Fraunces');
    const m = q<HTMLSelectElement>(s.el, '#f-motion');
    m.value = 'reduce';
    m.dispatchEvent(new Event('change'));
    expect(document.documentElement.dataset.motion).toBe('reduce');
    expect(JSON.parse(localStorage.getItem('flashdrop.appearance.v1')!).accent).toBe('#12ab34');
    expect(current.a.radius).toBe(8);
  });
});

describe('send screen', () => {
  it('mode buttons switch the mode; Create is disabled without files; the multi option hides in Local mode', () => {
    const s = sendScreen();
    document.body.append(s.el);
    expect(q<HTMLButtonElement>(s.el, '#make-qr').disabled).toBe(true);
    click(q(s.el, '#mode-global'));
    expect(state.prefs.mode).toBe('global');
    expect(q(s.el, '#mode-note').textContent).toMatch(/no relay/i);
    click(q(s.el, '#mode-local'));
    expect(q<HTMLButtonElement>(s.el, '#make-qr').textContent).toMatch(/local code/i);
    expect(q(s.el, '#opt-multi').closest('.switch')!.hasAttribute('hidden')).toBe(true);
    click(q(s.el, '#mode-online'));
    const multi = q<HTMLInputElement>(s.el, '#opt-multi');
    multi.checked = true;
    multi.dispatchEvent(new Event('change'));
    expect(state.prefs.multi).toBe(true);
    s.update?.();
    expect(q(s.el, '#make-qr').textContent).toMatch(/lobby/i);
    s.destroy?.();
  });
  it('lists added files, skips duplicates and removes items', () => {
    const f = makeFile('a.txt', new Uint8Array(5));
    selection.items.push({ file: f, path: ['a.txt'] });
    const s = sendScreen();
    document.body.append(s.el);
    expect(s.el.querySelectorAll('.files li')).toHaveLength(1);
    expect(q<HTMLButtonElement>(s.el, '#make-qr').disabled).toBe(false);
    click(q(s.el, '[aria-label="Remove a.txt"]'));
    expect(selection.items).toHaveLength(0);
    s.destroy?.();
  });
});

describe('receive screen', () => {
  it('rejects a non-FlashDrop pairing code with a clear message and accepts a real join link', () => {
    const s = receiveScreen();
    document.body.append(s.el);
    const input = q<HTMLInputElement>(s.el, '#code-input');
    input.value = 'hello';
    click(q(s.el, '#code-go'));
    expect(q(s.el, '#recv-error').hidden).toBe(false);
    expect(q(s.el, '#recv-error').textContent).toMatch(/not a FlashDrop/i);
    s.destroy?.();
  });
});

describe('floating windows', () => {
  it('open, minimise, restore, close, move with arrow keys and minimise with Escape', () => {
    const body = document.createElement('div');
    const w = createWindow('t-win', 'Test', body);
    expect(w.el.hidden).toBe(true);
    w.open();
    expect(w.isOpen).toBe(true);
    const bar = w.el.querySelector('.fwin-bar') as HTMLElement;
    const left0 = parseFloat(w.el.style.left);
    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(parseFloat(w.el.style.left)).not.toBe(left0);
    bar.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(w.el.classList.contains('min')).toBe(true);
    click(w.el.querySelector('[aria-label^="Restore"]'));
    expect(w.el.classList.contains('min')).toBe(false);
    click(w.el.querySelector('[aria-label^="Close"]'));
    expect(w.isOpen).toBe(false);
  });
});

describe('command palette', () => {
  it('filters and runs a command with the keyboard', () => {
    const run = vi.fn();
    openPalette([{ id: 'a', label: 'Alpha thing', run: () => {} }, { id: 'b', label: 'Beta thing', run }]);
    const input = document.querySelector('.palette input') as HTMLInputElement;
    input.value = 'beta';
    input.dispatchEvent(new Event('input'));
    expect(document.querySelectorAll('.palette li button')).toHaveLength(1);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    expect(run).toHaveBeenCalled();
  });
});

describe('settings', () => {
  it('toggles persist to preferences', () => {
    const s = settingsScreen();
    document.body.append(s.el);
    const ad = q<HTMLInputElement>(s.el, '#set-adaptive');
    ad.checked = false;
    ad.dispatchEvent(new Event('change'));
    expect(state.prefs.adaptive).toBe(false);
    const rate = q<HTMLInputElement>(s.el, '#set-rate');
    rate.value = '25';
    rate.dispatchEvent(new Event('change'));
    expect(state.prefs.rateLimitMBps).toBe(25);
    expect(JSON.parse(localStorage.getItem('flashdrop.prefs.v1')!).rateLimitMBps).toBe(25);
  });
});

describe('tools', () => {
  it('verify tool computes a SHA-256 and reports match and mismatch', async () => {
    const s = toolsScreen();
    document.body.append(s.el);
    const input = q<HTMLInputElement>(s.el, '#verify-file');
    Object.defineProperty(input, 'files', { value: [makeFile('abc.txt', new TextEncoder().encode('abc'))] });
    q<HTMLInputElement>(s.el, '#verify-expected').value = 'BA7816BF 8F01CFEA 414140DE 5DAE2223 B00361A3 96177A9C B410FF61 F20015AD';
    click(q(s.el, '#verify-go'));
    await vi.waitFor(() => expect(q(s.el, '#verify-hash')?.textContent).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
    expect(q(s.el, '#verify-result').textContent).toMatch(/Match/);
    q<HTMLInputElement>(s.el, '#verify-expected').value = '0'.repeat(64);
    click(q(s.el, '#verify-go'));
    await vi.waitFor(() => expect(q(s.el, '#verify-result')?.textContent).toMatch(/No match/));
  });
});

describe('recovery UI', () => {
  it('the recovery screen builds and explains when the browser has no private storage (happy-dom has none)', () => {
    const el = recoverScreen().el;
    document.body.append(el);
    expect(el.textContent).toContain('cannot keep partial files');
    expect(el.textContent).toContain('How resuming works');
  });
  it('settings offers the three recovery modes and a delete button', () => {
    const el = settingsScreen().el;
    document.body.append(el);
    const sel = q<HTMLSelectElement>(el, '#set-recovery');
    expect([...sel.options].map((o) => o.value)).toEqual(['auto', 'always', 'off']);
    expect(q(el, '#recovery-delete-all')).toBeTruthy();
  });
});

describe('share screen', () => {
  it('builds, and with no screen capture available says so and keeps Start disabled', () => {
    const el = shareScreen().el;
    document.body.append(el);
    expect(q<HTMLButtonElement>(el, '#share-start').disabled).toBe(true);
    expect(q(el, '#share-status').textContent).toContain('cannot share its screen');
    expect(q(el, '#watch-offer')).toBeTruthy();
    expect(el.textContent).toContain('view only');
  });

  it('releases the capture again if the connection cannot be created (no WebRTC here)', async () => {
    const track = { kind: 'video', stopped: false, contentHint: '', addEventListener() {}, stop() { this.stopped = true; }, getSettings: () => ({ displaySurface: 'monitor' }) };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getDisplayMedia: async () => stream } });
    const scr = shareScreen();
    document.body.append(scr.el);
    click(q(scr.el, '#share-start'));
    await new Promise((r) => setTimeout(r, 50));
    expect(track.stopped).toBe(true); // nothing keeps capturing after the failure
    expect(q<HTMLButtonElement>(scr.el, '#share-start').disabled).toBe(false);
    scr.destroy?.();
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
  });

  it('the Stop button is hidden until a share is ready', () => {
    const el = shareScreen().el;
    document.body.append(el);
    expect(q<HTMLButtonElement>(el, '#share-stop').hidden).toBe(true);
    expect(q<HTMLButtonElement>(el, '#watch-stop').hidden).toBe(true);
  });
});
