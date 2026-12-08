import { describe, expect, it } from 'vitest';
import { createInstallController, decideInstall, type InstallEnv } from '../../src/app/install';

const base: InstallEnv = { standalone: false, hasPromptEvent: false, userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/130', maxTouchPoints: 0, platform: 'Win32' };

describe('decideInstall', () => {
  it('reports installed when already running as an app, even if an event exists', () => {
    expect(decideInstall({ ...base, standalone: true, hasPromptEvent: true })).toBe('installed');
  });
  it('offers the prompt only when the browser provided the event', () => {
    expect(decideInstall({ ...base, hasPromptEvent: true })).toBe('prompt');
    expect(decideInstall(base)).toBe('unavailable');
  });
  it('gives manual guidance on iOS/iPadOS Safari only', () => {
    const safari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1';
    expect(decideInstall({ ...base, userAgent: safari, platform: 'iPhone', maxTouchPoints: 5 })).toBe('ios-manual');
    expect(decideInstall({ ...base, userAgent: safari, platform: 'MacIntel', maxTouchPoints: 5 })).toBe('ios-manual');
    expect(decideInstall({ ...base, userAgent: safari + ' CriOS/130', platform: 'iPhone', maxTouchPoints: 5 })).toBe('unavailable');
  });
  it('does not claim install support for desktop Safari or Firefox', () => {
    expect(decideInstall({ ...base, userAgent: 'Mozilla/5.0 (Macintosh) Version/17 Safari/605', platform: 'MacIntel', maxTouchPoints: 0 })).toBe('unavailable');
    expect(decideInstall({ ...base, userAgent: 'Mozilla/5.0 (Windows NT 10.0; rv:130.0) Gecko/20100101 Firefox/130.0' })).toBe('unavailable');
  });
});

function fakeWindow() {
  const target = new EventTarget();
  const win = {
    addEventListener: target.addEventListener.bind(target),
    dispatchEvent: target.dispatchEvent.bind(target),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    navigator: { userAgent: base.userAgent, maxTouchPoints: 0, platform: 'Win32' },
  };
  return { win: win as unknown as Window & typeof globalThis, target };
}

function promptEvent(outcome: 'accepted' | 'dismissed') {
  const e = new Event('beforeinstallprompt', { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }>; calls: number };
  e.calls = 0;
  e.prompt = async () => { e.calls++; };
  e.userChoice = Promise.resolve({ outcome });
  return e;
}

describe('createInstallController', () => {
  it('suppresses the automatic banner but never calls prompt() by itself', async () => {
    const { win, target } = fakeWindow();
    const c = createInstallController(win);
    expect(c.kind()).toBe('unavailable');
    const ev = promptEvent('accepted');
    target.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(ev.calls).toBe(0);
    expect(c.kind()).toBe('prompt');
    expect(await c.prompt()).toBe('accepted');
    expect(ev.calls).toBe(1);
    expect(c.kind()).toBe('unavailable'); // the saved event is single-use
    expect(await c.prompt()).toBeNull(); // no broken second prompt
  });
  it('reports a dismissed choice, and switches to installed after appinstalled', async () => {
    const { win, target } = fakeWindow();
    const c = createInstallController(win);
    target.dispatchEvent(promptEvent('dismissed'));
    expect(await c.prompt()).toBe('dismissed');
    target.dispatchEvent(promptEvent('accepted'));
    target.dispatchEvent(new Event('appinstalled'));
    expect(c.kind()).toBe('installed');
    expect(await c.prompt()).toBeNull();
  });
  it('notifies subscribers when the state changes', () => {
    const { win, target } = fakeWindow();
    const c = createInstallController(win);
    let n = 0;
    const off = c.subscribe(() => n++);
    target.dispatchEvent(promptEvent('accepted'));
    expect(n).toBe(1);
    off();
    target.dispatchEvent(new Event('appinstalled'));
    expect(n).toBe(1);
  });
});
