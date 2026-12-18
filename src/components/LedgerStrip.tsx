import type { ReactNode } from 'react';
import type { BalanceReport } from '@razai/core/balance';

/**
 * The rule judges can watch: two independent counts must agree at all times.
 * Left side comes from intake records; the right side from every bundle's current state.
 */
export function LedgerStrip({ balance, extra }: { balance: BalanceReport; extra?: ReactNode }) {
  const t = balance.totals;
  const terms: [string, number][] = [
    ['Available', t.available],
    ['Reserved', t.reserved],
    ['On the way', t.inTransit],
    ['Handed over', t.handedOver],
    ['Verified', t.verified],
  ];
  return (
    <div className={`strip ${balance.ok ? '' : 'broken'}`} role="status" aria-live="polite">
      <div className="eq">
        <span className="term">
          <b>{t.donated}</b>
          <span>Donated</span>
        </span>
        <span className="op">=</span>
        {terms.map(([label, n], i) => (
          <span key={label} className="row" style={{ gap: 8 }}>
            {i > 0 && <span className="op">+</span>}
            <span className="term">
              <b>{n}</b>
              <span>{label}</span>
            </span>
          </span>
        ))}
      </div>
      <div className={`verdict ${balance.ok ? 'ok' : 'bad'}`} title={balance.violations.join('\n')}>
        {balance.ok ? '✓ Every item accounted for' : `✗ ${balance.violations.length} rule${balance.violations.length === 1 ? '' : 's'} broken`}
      </div>
      {extra}
    </div>
  );
}
