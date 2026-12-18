import { useState } from 'react';
import type { RushReport } from '@razai/core/rush';
import { useAction } from '../api/useLive';

/** Many test volunteers press Claim at the same moment, on the live table. Demo data only. */
export function RushTest() {
  const { run, busy, error } = useAction();
  const [report, setReport] = useState<RushReport>();
  const go = async () => setReport(await run<RushReport>('rush', 'rushTest', { volunteers: 50 }));
  const ok = (good: boolean) => <span className={good ? 'okmark' : 'badmark'}>{good ? '✓' : '✗'}</span>;
  return (
    <div className="card col rush">
      <div className="section-title">Rush test</div>
      <p className="faint">
        50 test volunteers press Claim on the same few runs at the same moment, against the real ledger. Losers look again, like the app tells
        them to. Every test hold is given back at the end. Runs on demo data only.
      </p>
      <button className="btn" disabled={busy === 'rush'} onClick={() => void go()}>
        {busy === 'rush' ? '50 volunteers tapping…' : 'Start the rush'}
      </button>
      {error && <div className="error">{error.message}</div>}
      {report && (
        <div className="rush-result">
          <div className="big num">{report.taps} taps in {(report.ms / 1000).toFixed(1)} s</div>
          <ul>
            <li><b className="num">{report.won}</b> got a run</li>
            <li><b className="num">{report.lostRace}</b> were told someone got there first</li>
            {report.needFilled > 0 && <li><b className="num">{report.needFilled}</b> found the shelter already covered</li>}
            <li>{ok(report.doubleBooked === 0)} <b className="num">{report.doubleBooked}</b> bundles promised to two people</li>
            <li>{ok(report.overPromised === 0)} <b className="num">{report.overPromised}</b> {report.overPromised === 1 ? 'shelter' : 'shelters'} promised more than they asked for</li>
            {report.overBefore > 0 && (
              <li className="faint">
                {report.overBefore === 1 ? '1 shelter was' : `${report.overBefore} shelters were`} already over-pledged before the rush because a need was lowered mid-route. That isn't counted against the rush.
              </li>
            )}
            <li>{ok(report.balancedDuring && report.balancedAfter)} Stock balanced during and after</li>
            <li>{ok(report.released === report.won)} All {report.released} test holds given back</li>
          </ul>
        </div>
      )}
    </div>
  );
}
