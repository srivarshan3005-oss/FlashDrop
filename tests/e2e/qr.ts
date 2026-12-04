import { expect, type Locator, type Page } from '@playwright/test';
import jsQR from 'jsqr';
import { ICE_GATHER_TIMEOUT_MS } from '../../src/core/rtc';

export const QR_LABEL = 'Scan this QR code to pair devices';

/**
 * The QR payload only exists once ICE gathering has finished, and the app lets gathering take up to
 * ICE_GATHER_TIMEOUT_MS (public STUN is on by default). Waiting for the QR must therefore allow at least that long
 * plus time to encode and draw it. Derived from the app's own constant so the two cannot drift apart.
 */
export const QR_READY_TIMEOUT_MS = ICE_GATHER_TIMEOUT_MS + 9_000;

export function qrCanvas(page: Page): Locator {
  return page.getByLabel(QR_LABEL);
}

/** Wait until the QR code is genuinely visible (no sleeps), then return the payload decoded from its pixels. */
export async function readVisibleQrPayload(page: Page): Promise<string | null> {
  const canvas = qrCanvas(page);
  await expect(canvas).toBeVisible({ timeout: QR_READY_TIMEOUT_MS });
  const img = await canvas.evaluate((el: HTMLCanvasElement) => {
    const d = el.getContext('2d')!.getImageData(0, 0, el.width, el.height);
    return { w: d.width, h: d.height, data: Array.from(d.data) };
  });
  // Same decoder and options the in-app scanner uses.
  return jsQR(Uint8ClampedArray.from(img.data), img.w, img.h, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/**
 * Hold RTCPeerConnection.iceGatheringState at "gathering" for `ms` after the first setLocalDescription, as happens
 * on real networks when public STUN servers answer slowly. Deterministic and independent of the network the tests
 * run on. Must be called before navigation.
 */
export async function simulateSlowIceGathering(page: Page, ms: number): Promise<void> {
  await page.addInitScript((delay) => {
    const proto = RTCPeerConnection.prototype;
    const realState = Object.getOwnPropertyDescriptor(proto, 'iceGatheringState')!.get!;
    // Only the promise form is used by the app; narrow the overloaded DOM type to it.
    type SetLocal = (this: RTCPeerConnection, description?: RTCLocalSessionDescriptionInit) => Promise<void>;
    const realSetLocal = proto.setLocalDescription as SetLocal;
    const releaseAt = new WeakMap<RTCPeerConnection, number>();
    proto.setLocalDescription = function (this: RTCPeerConnection, description?: RTCLocalSessionDescriptionInit) {
      if (!releaseAt.has(this)) {
        releaseAt.set(this, performance.now() + delay);
        // The browser's own "complete" event fires early; announce completion again once the delay has passed.
        setTimeout(() => this.dispatchEvent(new Event('icegatheringstatechange')), delay + 20);
      }
      return realSetLocal.call(this, description);
    } as typeof proto.setLocalDescription;
    Object.defineProperty(proto, 'iceGatheringState', {
      configurable: true,
      get(this: RTCPeerConnection) {
        const real = realState.call(this);
        const at = releaseAt.get(this);
        return real === 'complete' && at !== undefined && performance.now() < at ? 'gathering' : real;
      },
    });
  }, ms);
}
