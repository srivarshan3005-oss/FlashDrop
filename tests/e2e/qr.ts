import { expect, type Locator, type Page } from '@playwright/test';
import jsQR from 'jsqr';

export const QR_LABEL = 'Scan this QR code to pair devices';

export function qrCanvas(page: Page, label: string = QR_LABEL): Locator {
  return page.getByLabel(label);
}

/** Wait until the QR code is genuinely visible (no sleeps), then return the payload decoded from its pixels. */
export async function readVisibleQrPayload(page: Page, label: string = QR_LABEL): Promise<string | null> {
  const canvas = qrCanvas(page, label);
  await expect(canvas).toBeVisible({ timeout: 15_000 });
  const img = await canvas.evaluate((el: HTMLCanvasElement) => {
    const d = el.getContext('2d')!.getImageData(0, 0, el.width, el.height);
    return { w: d.width, h: d.height, data: Array.from(d.data) };
  });
  // Same decoder and options the in-app scanner uses.
  return jsQR(Uint8ClampedArray.from(img.data), img.w, img.h, { inversionAttempts: 'dontInvert' })?.data ?? null;
}

/**
 * Replace the camera with a canvas stream that shows `qrDataUrl`. Counts how many times the camera was started in
 * window.__cameraStarts so tests can prove the receiver scans exactly once. Installed in the live document because
 * hash navigation keeps it (and the in-memory session).
 */
export async function installQrCamera(page: Page, qrDataUrl: string) {
  await page.evaluate((dataUrl) => {
    const w = window as unknown as { __cameraStarts?: number };
    w.__cameraStarts = 0;
    Object.defineProperty(window, 'BarcodeDetector', { configurable: true, value: undefined }); // use the jsQR path
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: async () => {
        w.__cameraStarts = (w.__cameraStarts ?? 0) + 1;
        const image = new Image();
        image.src = dataUrl;
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = image.naturalWidth;
        canvas.height = image.naturalHeight;
        const context = canvas.getContext('2d')!;
        const paint = () => context.drawImage(image, 0, 0, canvas.width, canvas.height);
        paint();
        const stream = canvas.captureStream(12);
        const timer = window.setInterval(paint, 80);
        stream.getTracks().forEach((t) => t.addEventListener('ended', () => window.clearInterval(timer), { once: true }));
        return stream;
      },
    });
  }, qrDataUrl);
}

export const cameraStarts = (page: Page) => page.evaluate(() => (window as unknown as { __cameraStarts?: number }).__cameraStarts ?? 0);
