import { useEffect, useRef, useState } from 'react';
import { useLang } from '../lib/i18n';

type Detector = { detect: (v: HTMLVideoElement) => Promise<{ rawValue: string }[]> };
type Read = (video: HTMLVideoElement) => Promise<string | undefined>;

/** Any phone with a camera the browser can open. Otherwise the label is typed in. */
export function canScan(): boolean {
  return typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

/**
 * How to read a QR code from the video. Chrome on Android has BarcodeDetector built in. Safari on iPhone doesn't,
 * so there frames are drawn to a canvas and decoded with jsQR, which is only downloaded when it's needed.
 */
async function qrReader(): Promise<Read> {
  const Native = (window as unknown as { BarcodeDetector?: new (o: object) => Detector }).BarcodeDetector;
  if (Native) {
    const detector = new Native({ formats: ['qr_code'] });
    return async (v) => (await detector.detect(v).catch(() => []))[0]?.rawValue;
  }
  const { default: jsQR } = await import('jsqr');
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  return async (v) => {
    if (!ctx || !v.videoWidth) return undefined;
    // A smaller frame decodes faster, and a label held up to the camera fills most of it anyway.
    const scale = Math.min(1, 640 / v.videoWidth);
    canvas.width = Math.round(v.videoWidth * scale);
    canvas.height = Math.round(v.videoHeight * scale);
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })?.data || undefined;
  };
}

export function Scanner({ onResult, onClose }: { onResult: (text: string) => void; onClose: () => void }) {
  const { t } = useLang();
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let stream: MediaStream | undefined;
    let stop = false;
    (async () => {
      try {
        const read = await qrReader();
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!video.current || stop) return;
        video.current.srcObject = stream;
        await video.current.play();
        while (!stop) {
          const text = await read(video.current);
          if (text) {
            onResult(text);
            break;
          }
          await new Promise((r) => setTimeout(r, 250));
        }
      } catch {
        setFailed(true);
      }
    })();
    return () => {
      stop = true;
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, [onResult]);
  return (
    <div className="col">
      {failed ? (
        <div className="error">{t('Camera not available. Type the label instead.', 'कैमरा नहीं खुला। लेबल टाइप करें।')}</div>
      ) : (
        <video ref={video} playsInline muted style={{ width: '100%', borderRadius: 12, background: '#000' }} />
      )}
      <button className="btn ghost" onClick={onClose}>{t('Close camera', 'कैमरा बंद करें')}</button>
    </div>
  );
}
