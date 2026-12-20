import { useState } from 'react';
import type { Snapshot } from '@razai/core/types';
import type { BalanceReport } from '@razai/core/balance';
import type { Priority, Forecast } from '@razai/core/priority';
import type { Escalation } from '@razai/core/escalations';
import type { LedgerEvent } from '@razai/core/types';
import { useLive } from '../api/useLive';
import { LedgerStrip } from '../components/LedgerStrip';
import { MapView } from '../components/MapView';
import { NightMap } from '../components/NightMap';
import { RushTest } from '../components/RushTest';
import { Compare } from '../components/Compare';
import { Frostline } from '../components/Frostline';
import { ShelterRail } from '../components/ShelterRail';
import { ColdCurve } from '../components/ColdCurve';
import './coordinator.css';
import { Escalations } from '../components/Escalations';
import { EventFeed } from '../components/EventFeed';
import { IntakeForm } from '../components/IntakeForm';
import { ReprintLabels } from '../components/ReprintLabels';
import { RunsBoard } from '../components/RunsBoard';
import { SealCheck } from '../components/SealCheck';
import { ShelterNeeds } from '../components/ShelterNeeds';

export interface Dashboard {
  snapshot: Snapshot;
  balance: BalanceReport;
  priorities: Priority[];
  escalations: Escalation[];
  forecasts: Record<string, Forecast | undefined>;
  /** Where ride distances come from: Amazon Location road routes, or the straight-line estimate. */
  distances?: 'amazon-location' | 'estimate';
  events: LedgerEvent[];
  now: string;
}

function DistanceNote({ source }: { source?: 'amazon-location' | 'estimate' }) {
  return source === 'amazon-location' ? (
    <span className="pill" title="Road distance and scooter ride time from Amazon Location Service">Road routes · Amazon Location</span>
  ) : (
    <span className="pill frost" title="Straight line × 1.35, at 20 km/h">Distances estimated</span>
  );
}

type Tab = 'watch' | 'frostline' | 'runs' | 'shelters' | 'intake' | 'rush' | 'compare';
const TABS: [Tab, string][] = [
  ['watch', 'Needs you now'],
  ['frostline', 'Frostline'],
  ['runs', 'Runs'],
  ['shelters', 'Shelters'],
  ['intake', 'Log donations'],
  ['rush', 'Rush test'],
  ['compare', 'vs group chat'],
];

export function Coordinator() {
  const { data, error, loading } = useLive<Dashboard>('dashboard');
  const [tab, setTab] = useState<Tab>('watch');
  // A bundle whose seal check failed, opened in the Runs tab's history view.
  const [suspect, setSuspect] = useState<string>();
  const [focus, setFocus] = useState<string>();
  const [streets, setStreets] = useState(false);
  if (loading && !data) return <div className="empty">Loading the drive…</div>;
  if (error && !data) return <div className="phone"><div className="error">{error.message}</div></div>;
  if (!data) return null;
  const { snapshot: s } = data;
  const asks = data.escalations.length;
  return (
    <main className="coord">
      <h1 className="sr-only">Drive night, coordinator view</h1>
      <div className="coord-head">
        <LedgerStrip
          balance={data.balance}
          extra={
            <SealCheck
              onOpenBundle={(id) => {
                setSuspect(id);
                setTab('runs');
              }}
            />
          }
        />
        <ColdCurve forecasts={data.forecasts} />
      </div>
      <aside className="pane" aria-labelledby="coord-need-h">
        <div className="spread" style={{ marginBottom: 12 }}>
          <h2 id="coord-need-h">Who needs help most</h2>
        </div>
        <ShelterRail shelters={s.shelters} needs={s.needs} priorities={data.priorities} selected={focus} onSelect={setFocus} />
      </aside>
      <div className="map">
        {streets ? (
          <MapView shelters={s.shelters} points={s.points} bundles={s.bundles} priorities={data.priorities} />
        ) : (
          <NightMap
            shelters={s.shelters}
            points={s.points}
            bundles={s.bundles}
            needs={s.needs}
            priorities={data.priorities}
            volunteers={s.volunteers}
            suggestions={s.suggestions}
            now={data.now}
            focus={focus}
            onSelectShelter={(id) => setFocus(focus === id ? undefined : id)}
          />
        )}
        <div className="map-tools">
          <div className="seg" role="group" aria-label="Map style">
            <button aria-pressed={!streets} onClick={() => setStreets(false)}>Night map</button>
            <button aria-pressed={streets} onClick={() => setStreets(true)}>Streets</button>
          </div>
          <DistanceNote source={data.distances} />
        </div>
        {!streets && (
          <div className="key" aria-label="Map key">
            <span><i className="k-desk" />Collection desk</span>
            <span><i className="k-ring" />Shelter: arrived, on the way</span>
            <span><i className="k-thread" />Run on the road</span>
            <span><i className="k-frost" />Need not confirmed lately</span>
          </div>
        )}
      </div>
      <aside className="pane col" style={{ gap: 14 }} aria-label="Coordinator workspace">
        <nav className="seg wide" aria-label="Coordinator tools">
          {TABS.map(([id, label]) => (
            <button key={id} aria-pressed={tab === id} onClick={() => setTab(id)}>
              {label}
              {id === 'watch' && asks > 0 && <span className="count">{asks}</span>}
            </button>
          ))}
        </nav>
        {tab === 'watch' ? (
          <>
            <Escalations items={data.escalations} onFocus={(id) => setFocus(id)} />
            <div>
              <div className="section-title">What just happened</div>
              <EventFeed events={data.events} shelters={s.shelters} volunteers={s.volunteers} />
            </div>
          </>
        ) : tab === 'frostline' ? (
          <Frostline shelters={s.shelters} points={s.points} />
        ) : tab === 'runs' ? (
          <RunsBoard key={suspect} snapshot={s} openBundle={suspect} />
        ) : tab === 'shelters' ? (
          <div className="card">
            <div className="section-title">Update a shelter's needs</div>
            <ShelterNeeds shelters={s.shelters} needs={s.needs} />
          </div>
        ) : tab === 'intake' ? (
          <>
            <div className="card">
              <div className="section-title">Log donations</div>
              <IntakeForm points={s.points} />
            </div>
            <div className="card" style={{ marginTop: 12 }}>
              <div className="section-title">Print labels again</div>
              <ReprintLabels bundles={s.bundles} points={s.points} />
            </div>
          </>
        ) : tab === 'rush' ? (
          <RushTest />
        ) : (
          <Compare shelters={s.shelters} />
        )}
      </aside>
    </main>
  );
}
