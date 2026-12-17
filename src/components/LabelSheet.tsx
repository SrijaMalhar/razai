import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'qrcode';
import type { Bundle, CollectionPoint } from '@razai/core/types';
import { qtyLabel } from '../lib/format';
import { qtyHi } from '../lib/i18n';

/** One label per bundle: the QR the volunteer scans at pickup, and the id in case the camera can't. */
function Label({ bundle, src, pointName }: { bundle: Bundle; src?: string; pointName?: string }) {
  return (
    <div className="qr-label">
      {src ? <img src={src} alt={`QR code for bundle ${bundle.id}`} /> : <div className="qr-blank" />}
      <div className="qr-text">
        <div className="qr-id">{bundle.id}</div>
        <div>{qtyLabel(bundle.item, bundle.qty)}</div>
        <div lang="hi">{qtyHi(bundle.item, bundle.qty)}</div>
        <div className="qr-small">
          {pointName}
          {bundle.seeded ? ' · demo' : ''}
        </div>
        <div className="qr-small">Razai · scan at pickup</div>
      </div>
    </div>
  );
}

/**
 * A sheet of bundle labels: shown on screen as a preview, printed on A4 three across and eight down,
 * cut along the dashed lines. Printing shows only this sheet, not the rest of the coordinator screen.
 */
export function LabelSheet({ bundles, points }: { bundles: Bundle[]; points: CollectionPoint[] }) {
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [printing, setPrinting] = useState(false);
  const ids = bundles.map((b) => b.id).join(',');

  useEffect(() => {
    let live = true;
    Promise.all(bundles.map((b) => QRCode.toDataURL(b.id, { margin: 1, width: 240 }).then((src) => [b.id, src] as const)))
      .then((pairs) => live && setCodes(Object.fromEntries(pairs)))
      .catch(() => live && setCodes({}));
    return () => {
      live = false;
    };
    // Redrawn only when the set of bundles changes, not on every live refresh.
  }, [ids]);

  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('printing');
    const done = () => setPrinting(false);
    window.addEventListener('afterprint', done);
    // Wait for every QR image in the sheet to be ready, or the printout can come out with gaps.
    const imgs = [...document.querySelectorAll<HTMLImageElement>('.print-portal.active img')];
    void Promise.all(imgs.map((i) => i.decode().catch(() => undefined))).then(() => window.print());
    return () => {
      window.removeEventListener('afterprint', done);
      document.body.classList.remove('printing');
    };
  }, [printing]);

  if (!bundles.length) return null;
  const pointName = (id: string) => points.find((p) => p.id === id)?.name;
  const labels = bundles.map((b) => <Label key={b.id} bundle={b} src={codes[b.id]} pointName={pointName(b.pointId)} />);
  const ready = Object.keys(codes).length === bundles.length;

  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="spread">
        <span className="faint">
          {bundles.length === 1 ? '1 label' : `${bundles.length} labels`} · A4, 24 to a page
        </span>
        <button type="button" className="btn small" disabled={!ready || printing} onClick={() => setPrinting(true)}>
          {printing ? 'Printing…' : bundles.length === 1 ? 'Print label' : `Print ${bundles.length} labels`}
        </button>
      </div>
      <div className="label-preview">{labels}</div>
      {createPortal(<div className={`print-portal${printing ? ' active' : ''}`}><div className="print-sheet">{labels}</div></div>, document.body)}
    </div>
  );
}
