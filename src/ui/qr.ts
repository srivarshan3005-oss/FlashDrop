import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { h } from './dom';

/** Draw `text` as a QR code. Returns false when the text is too long for a QR code. */
export async function drawQr(canvas: HTMLCanvasElement, text: string, width = 320): Promise<boolean> {
  try {
    await QRCode.toCanvas(canvas, text, { errorCorrectionLevel: 'L', margin: 2, width, color: { dark: '#000000', light: '#ffffff' } });
    return true;
  } catch {
    return false;
  }
}

interface BarcodeDetectorLike {
  detect(src: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
declare const BarcodeDetector: (new (o: { formats: string[] }) => BarcodeDetectorLike) | undefined;

export interface Scanner {
  stop(): void;
}

/** Start the camera and call onCode once with the first QR code text found. */
export async function startScanner(video: HTMLVideoElement, onCode: (text: string) => void, onError: (msg: string) => void): Promise<Scanner> {
  let stopped = false;
  let stream: MediaStream | null = null;
  const stop = () => {
    stopped = true;
    stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
  if (!navigator.mediaDevices?.getUserMedia) {
    onError('This browser cannot open the camera. Enable camera access or use a device with a working camera.');
    return { stop };
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
  } catch (e) {
    const name = e instanceof DOMException ? e.name : '';
    onError(name === 'NotAllowedError' ? 'Camera permission was denied. Allow camera access for FlashDrop in your browser settings, then try scanning again.' : name === 'NotFoundError' ? 'No camera was found on this device. Open FlashDrop on a device with a camera to scan the QR code.' : 'The camera could not be started. Check browser permissions and try again.');
    return { stop };
  }
  video.srcObject = stream;
  video.setAttribute('playsinline', 'true');
  await video.play().catch(() => {});
  const detector = typeof BarcodeDetector !== 'undefined' ? new BarcodeDetector({ formats: ['qr_code'] }) : null;
  const canvas = h('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const tick = async () => {
    if (stopped) return;
    try {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        let text: string | null = null;
        if (detector) {
          const r = await detector.detect(video);
          text = r[0]?.rawValue ?? null;
        } else if (ctx) {
          const scale = Math.min(1, 800 / video.videoWidth);
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          text = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data ?? null;
        }
        if (text) {
          stop();
          onCode(text);
          return;
        }
      }
    } catch {
      /* keep scanning */
    }
    setTimeout(tick, 120);
  };
  void tick();
  return { stop };
}
