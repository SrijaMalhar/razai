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
        50 test volunteers press Claim on the same few runs at the same moment, against the real ledger. One in five is on a bad signal and
        sends its claim twice. Losers look again, like the app tells them to. Every test hold is given back at the end. Runs on demo data only.
      </p>
      <button className="btn" disabled={busy === 'rush'} onClick={() => void go()}>
        {busy === 'rush' ? '50 volunteers tapping…' : 'Start the rush'}
      </button>
      {error && <div className="error">{error.message}</div>}
      {report && (
        <div className="rush-result">
          <div className="big num">{report.taps} taps in {(report.ms / 1000).toFixed(1)} s</div>
          {report.claimMs.p50 > 0 && (
            <div className="faint num">
              Each claim inside the API: {report.claimMs.p50} ms typical (p50), {report.claimMs.p99} ms at p99, {report.claimMs.max} ms slowest.
              Includes retries when many people hit the same bundle; not the phone's network time.
            </div>
          )}
          <ul>
            <li><b className="num">{report.won}</b> got a run</li>
            <li><b className="num">{report.lostRace}</b> were told someone got there first</li>
            {report.needFilled > 0 && <li><b className="num">{report.needFilled}</b> found the shelter already covered</li>}
            {report.resent > 0 && (
              <li><b className="num">{report.resent}</b> phones on a bad signal lost the answer and sent the same claim again</li>
            )}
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
          {report.naive && (
            <div className="naive">
              <div className="section-title">The first {report.naive.taps} taps, without the transaction</div>
              <p className="faint">
                Same taps, same moment, on throwaway copies of the {report.naive.bundles} bundles they went for. This time each tap reads the
                bundle and, if it looks free, writes itself in, the way a simple app would. Real bundles are not touched.
              </p>
              <div className="cmp">
                <div className="cmp-col chat">
                  <div className="cmp-title">Read, then write</div>
                  <div className="cmp-big num">{report.naive.told}</div>
                  <div className="faint">people told "it's yours" for {report.naive.bundles} bundles</div>
                  <ul>
                    <li><b className="num">{report.naive.doubleBooked}</b> {report.naive.doubleBooked === 1 ? 'bundle' : 'bundles'} promised to more than one person</li>
                    <li>One bundle promised to <b className="num">{report.naive.worst}</b> people</li>
                  </ul>
                </div>
                <div className="cmp-col razai">
                  <div className="cmp-title">Razai (one DynamoDB transaction)</div>
                  <div className="cmp-big num">{report.doubleBooked}</div>
                  <div className="faint">bundles promised to more than one person</div>
                  <ul>
                    <li>Everyone else was told at once that someone got there first, and shown their next run</li>
                  </ul>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
