import { subscribe } from './session';
import { activeProgress } from './effects';

/**
 * Optional hook for the native shells (Android WebView, Tauri). A shell that wants to know whether a transfer is
 * running (to keep the process alive in the background) exposes `window.FlashDropNative.setTransferActive(boolean)`.
 * In a normal browser the object does not exist and nothing happens. The page only reports a yes/no flag and a
 * rounded percentage: no file names, sizes or peer information ever cross this boundary.
 */
export interface NativeShell {
  setTransferActive?: (active: boolean, percent: number) => void;
}

export function startNativeBridge(shell: NativeShell | undefined = (globalThis as { FlashDropNative?: NativeShell }).FlashDropNative): (() => void) | null {
  if (!shell || typeof shell.setTransferActive !== 'function') return null;
  let lastActive = false;
  let lastPct = -1;
  const push = () => {
    const { active, pct } = activeProgress();
    const rounded = active ? Math.max(0, Math.min(100, Math.round(pct))) : 0;
    if (active === lastActive && (!active || rounded === lastPct)) return;
    lastActive = active;
    lastPct = rounded;
    try {
      shell.setTransferActive?.(active, rounded);
    } catch {
      /* a failing shell must never break transfers */
    }
  };
  const unsubscribe = subscribe(push);
  push();
  return () => {
    unsubscribe();
    if (lastActive) {
      try { shell.setTransferActive?.(false, 0); } catch { /* ignore */ }
    }
  };
}
