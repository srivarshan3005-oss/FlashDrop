// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startNativeBridge } from '../../src/app/native';
import { state, notify } from '../../src/app/session';
import type { Session } from '../../src/app/session';

const setProgress = (p: { state: string; bytes: number; total: number } | null) => {
  state.hub = null;
  state.session = p ? ({ progress: p } as unknown as Session) : null;
};
const flush = () => new Promise((r) => setTimeout(r, 200));

describe('native shell bridge', () => {
  afterEach(() => setProgress(null));

  it('does nothing in a normal browser (no shell present)', () => {
    expect(startNativeBridge(undefined)).toBeNull();
    expect(startNativeBridge({})).toBeNull();
  });

  it('reports only active/inactive and a rounded percentage', async () => {
    const setTransferActive = vi.fn();
    const stop = startNativeBridge({ setTransferActive });
    expect(stop).not.toBeNull();
    expect(setTransferActive).not.toHaveBeenCalled(); // idle at start, nothing to report
    setProgress({ state: 'transferring', bytes: 250, total: 1000 });
    notify(); await flush();
    expect(setTransferActive).toHaveBeenLastCalledWith(true, 25);
    setProgress({ state: 'transferring', bytes: 500, total: 1000 });
    notify(); await flush();
    expect(setTransferActive).toHaveBeenLastCalledWith(true, 50);
    setProgress({ state: 'completed', bytes: 1000, total: 1000 });
    notify(); await flush();
    expect(setTransferActive).toHaveBeenLastCalledWith(false, 0);
    stop?.();
  });

  it('does not repeat identical reports and survives a throwing shell', async () => {
    const setTransferActive = vi.fn(() => { throw new Error('boom'); });
    const stop = startNativeBridge({ setTransferActive });
    setProgress({ state: 'paused', bytes: 1, total: 10 });
    notify(); await flush();
    notify(); await flush();
    expect(setTransferActive).toHaveBeenCalledTimes(1);
    stop?.();
  });
});
