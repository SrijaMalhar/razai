import { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import type { Bundle } from '@razai/core/types';
import { qtyLabel } from '../lib/format';

/**
 * What the desk hands the donor: their donation code and a QR that opens the donor page with it filled in.
 * The donor can scan it off this screen, or the desk writes the code on a slip.
 */
export function DonorSlip({ code, bundles }: { code: string; bundles: Bundle[] }) {
  const url = `${window.location.origin}/#/track/${code}`;
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let live = true;
    QRCode.toDataURL(url, { margin: 1, width: 220 })
      .then((s) => live && setSrc(s))
      .catch(() => live && setSrc(undefined));
    return () => {
      live = false;
    };
  }, [url]);
  const n = bundles.reduce((t, b) => t + b.qty, 0);
  const items = bundles.length && new Set(bundles.map((b) => b.item)).size === 1 ? qtyLabel(bundles[0]!.item, n) : `${n} items`;

  return (
    <div className="donor-slip">
      {src && <img src={src} alt={`QR code that opens the donor page for ${code}`} />}
      <div>
        <div className="faint">For the donor</div>
        <div className="slip-code">{code}</div>
        <p>
          {bundles.length} {bundles.length === 1 ? 'bundle' : 'bundles'}, {items}. Scan or keep this code to see which shelter each bundle
          reaches, no sign-in needed.
        </p>
        <a href={url} target="_blank" rel="noreferrer">Open the donor page</a>
      </div>
    </div>
  );
}
