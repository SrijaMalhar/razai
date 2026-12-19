import { checkBalance } from './balance.js';
import { driveRoot } from './proof.js';
import type { ForecastProvider } from './forecast.js';
import type { Ledger } from './ledger.js';
import type { NightReport } from './types.js';

/** "2026-12-19T05" in India time, as the instant it starts. */
function istHour(at: string): string {
  return new Date(`${at}:00:00+05:30`).toISOString();
}

/**
 * Build the public night report from the ledger as it stands. Everything here is a count or a time; the
 * only names are shelters'. The custody line re-checks every bundle's seals, so the page can say none changed.
 */
export async function buildNightReport(ledger: Ledger, forecasts: ForecastProvider, now = new Date()): Promise<NightReport> {
  const snap = await ledger.snapshot();
  const [weather, audit] = await Promise.all([forecasts.get(snap.shelters), ledger.auditCustody()]);
  const t = checkBalance(snap).totals;
  let before = 0;
  let beforeOf = 0;

  const shelters = snap.shelters.map((s) => {
    const needs = snap.needs.filter((n) => n.shelterId === s.id);
    const delivered = snap.bundles
      .filter((b) => b.shelterId === s.id && b.state === 'VERIFIED' && b.verifiedAt)
      .map((b) => ({ at: b.verifiedAt!, qty: b.qty }))
      .sort((a, b) => a.at.localeCompare(b.at));
    const f = weather[s.id];
    let forecast: NightReport['shelters'][number]['forecast'];
    let beforeColdest: number | undefined;
    if (f?.hours?.length) {
      const coldest = f.hours.reduce((m, h) => (h.tempC < m.tempC ? h : m));
      const coldestAt = istHour(coldest.at);
      forecast = { source: f.source, coldestC: coldest.tempC, coldestAt, hours: f.hours.map((h) => ({ at: istHour(h.at), tempC: h.tempC })) };
      beforeColdest = delivered.filter((d) => d.at < coldestAt).reduce((n, d) => n + d.qty, 0);
      before += beforeColdest;
      beforeOf += delivered.reduce((n, d) => n + d.qty, 0);
    }
    return {
      id: s.id,
      name: s.name,
      area: s.area,
      asked: needs.reduce((n, x) => n + x.requested, 0),
      received: needs.reduce((n, x) => n + x.received, 0),
      onTheWay: needs.reduce((n, x) => n + x.pledged, 0),
      deliveries: delivered,
      forecast,
      beforeColdest,
    };
  });

  const asked = snap.needs.filter((n) => n.requested > 0);
  return {
    generatedAt: now.toISOString(),
    seeded: snap.shelters.some((s) => s.seeded) || snap.bundles.some((b) => b.seeded),
    totals: { donated: t.donated, verified: t.verified, onTheWay: t.reserved + t.inTransit + t.handedOver, atDesks: t.available },
    needs: { met: asked.filter((n) => n.received >= n.requested).length, total: asked.length },
    beforeColdest: { items: before, of: beforeOf },
    custody: { bundles: audit.bundles, steps: audit.steps, broken: audit.broken.length, unsealed: audit.unsealed, root: driveRoot(snap.bundles).root || undefined },
    shelters: shelters.sort((a, b) => b.asked - b.received - (a.asked - a.received)),
  };
}
