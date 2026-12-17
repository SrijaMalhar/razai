import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

export function QrLabel({ id, text }: { id: string; text: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    QRCode.toDataURL(id, { margin: 1, width: 192 }).then(setSrc).catch(() => setSrc(undefined));
  }, [id]);
  return (
    <div className="label-print">
      {src ? <img src={src} alt={`QR code for bundle ${id}`} /> : <div style={{ width: 96, height: 96 }} />}
      <div>
        <div style={{ fontSize: 24, fontWeight: 800, letterSpacing: '0.05em' }}>{id}</div>
        <div className="muted">{text}</div>
        <button className="btn ghost small" style={{ marginTop: 8 }} onClick={() => window.print()}>
          Print label
        </button>
      </div>
    </div>
  );
}
