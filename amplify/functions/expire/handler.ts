/**
 * Releases a reserved bundle whose 20-minute hold ran out.
 * Called by its own one-time EventBridge schedule ({ bundleId }), and every 5 minutes with no
 * bundle as a sweep. Releasing is idempotent: a hold that was picked up or re-claimed is left alone.
 */
import { ledger, publish } from '../shared/runtime';

const L = ledger();

export const handler = async (event: { bundleId?: unknown } | undefined) => {
  const at = new Date().toISOString();
  if (typeof event?.bundleId === 'string') {
    const released = await L.release({ bundleId: event.bundleId, reason: 'EXPIRED', actor: 'system' });
    if (released) await publish({ driveId: L.driveId, kind: 'holdExpired', at, bundleId: event.bundleId });
    return { released: released ? 1 : 0 };
  }
  const released = await L.sweepExpiredHolds();
  if (released) await publish({ driveId: L.driveId, kind: 'holdExpired', at });
  return { released };
};
