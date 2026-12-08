/**
 * PWA install flow. Installation is always user-initiated:
 *  - `beforeinstallprompt` is captured (preventDefault suppresses Chrome's automatic mini-infobar) and kept;
 *  - the saved event's prompt() runs only when the person presses "Install FlashDrop";
 *  - browsers that never fire the event get honest guidance (iOS/iPadOS Safari) or nothing (everything else);
 *  - an app that is already installed, or running standalone, shows "installed" instead of an install button.
 * Chrome's console line "Banner not shown: beforeinstallpromptevent.preventDefault() called" is the expected, informational
 * result of deferring the prompt this way; the Install button is the call to prompt() the message refers to.
 */
export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' | string }>;
}

export type InstallKind = 'installed' | 'prompt' | 'ios-manual' | 'unavailable';

export interface InstallEnv {
  standalone: boolean;
  hasPromptEvent: boolean;
  userAgent: string;
  maxTouchPoints: number;
  platform: string;
}

/** Pure decision, so it can be unit-tested without a browser. */
export function decideInstall(env: InstallEnv): InstallKind {
  if (env.standalone) return 'installed';
  if (env.hasPromptEvent) return 'prompt';
  const iPadOnMac = env.platform === 'MacIntel' && env.maxTouchPoints > 1;
  const ios = /iPhone|iPad|iPod/.test(env.userAgent) || iPadOnMac;
  // Only Safari can "Add to Home Screen" on iOS (Chrome/Firefox/Edge on iOS use the same engine but expose no install flow here).
  const safari = /Safari\//.test(env.userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(env.userAgent);
  if (ios && safari) return 'ios-manual';
  return 'unavailable';
}

export interface InstallController {
  kind(): InstallKind;
  /** Shows the browser's install dialog. Returns the outcome, or null when no install prompt is available. */
  prompt(): Promise<'accepted' | 'dismissed' | null>;
  subscribe(fn: () => void): () => void;
}

export function createInstallController(win: Window & typeof globalThis = window): InstallController {
  let event: BeforeInstallPromptEvent | null = null;
  let installed = false;
  const listeners = new Set<() => void>();
  const emit = () => listeners.forEach((f) => f());
  const standalone = () => {
    const mq = win.matchMedia?.('(display-mode: standalone)').matches ?? false;
    const ios = (win.navigator as Navigator & { standalone?: boolean }).standalone === true;
    return installed || mq || ios;
  };
  win.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault(); // we show our own button; the browser prompt only runs from a click on it
    event = e as BeforeInstallPromptEvent;
    emit();
  });
  win.addEventListener('appinstalled', () => {
    installed = true;
    event = null;
    emit();
  });
  win.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', emit);
  return {
    kind: () => decideInstall({ standalone: standalone(), hasPromptEvent: !!event, userAgent: win.navigator.userAgent, maxTouchPoints: win.navigator.maxTouchPoints ?? 0, platform: win.navigator.platform ?? '' }),
    async prompt() {
      const ev = event;
      if (!ev) return null;
      event = null; // a saved event can be used only once
      emit();
      try {
        await ev.prompt();
        const choice = await ev.userChoice;
        return choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
      } catch {
        return 'dismissed';
      }
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
