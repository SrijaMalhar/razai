/**
 * Releases a reserved bundle whose 20-minute hold ran out.
 * Called by its own one-time EventBridge schedule ({ bundleId }), and every 5 minutes with no
 * bundle as a sweep. Releasing is idempotent: a hold that was picked up or re-claimed is left alone.
 * The sweep also reminds volunteers on Telegram (if linked) when their hold is about to end.
 */
import { holdEndingAlert } from '@razai/core';
import { ledger, publish } from '../shared/runtime';
import { alertUser } from '../shared/alerts';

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
  // The sweep runs every 5 minutes, so a hold ending within the next 6 gets one reminder before it lapses.
  const ending = await L.holdsEndingSoon(6);
  let warned = 0;
  for (const b of ending) {
    const point = (await L.pointName(b.pointId)) ?? 'the collection desk';
    if (await alertUser(L, b.holderId, holdEndingAlert(b, point))) warned++;
  }
  return { released, warned };
};
