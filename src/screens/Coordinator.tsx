import { useState } from 'react';
import type { Snapshot } from '@razai/core/types';
import type { BalanceReport } from '@razai/core/balance';
import type { Priority, Forecast } from '@razai/core/priority';
import type { Escalation } from '@razai/core/escalations';
import type { LedgerEvent } from '@razai/core/types';
import { useLive } from '../api/useLive';
import { LedgerStrip } from '../components/LedgerStrip';
import { MapView } from '../components/MapView';
import { RushTest } from '../components/RushTest';
import { Compare } from '../components/Compare';
import { PriorityList } from '../components/PriorityList';
import { Escalations } from '../components/Escalations';
import { EventFeed } from '../components/EventFeed';
import { IntakeForm } from '../components/IntakeForm';
import { ReprintLabels } from '../components/ReprintLabels';
import { RunsBoard } from '../components/RunsBoard';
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

function WeatherNote({ forecasts }: { forecasts: Record<string, Forecast | undefined> }) {
  const list = Object.values(forecasts).filter(Boolean) as Forecast[];
  if (!list.length) return <span className="pill frost">Forecast unavailable: cold not counted</span>;
  const low = Math.min(...list.map((f) => f.minTempC));
  const seeded = list.some((f) => f.source === 'seeded');
  return (
    <span className={`pill ${seeded ? 'demo' : ''}`} title={seeded ? 'Seeded forecast for an offline demo' : 'Live forecast from Open-Meteo'}>
      Tonight's low {low}°C · {seeded ? 'seeded forecast' : 'Open-Meteo'}
    </span>
  );
}

function DistanceNote({ source }: { source?: 'amazon-location' | 'estimate' }) {
  return source === 'amazon-location' ? (
    <span className="pill" title="Road distance and scooter ride time from Amazon Location Service">Road routes · Amazon Location</span>
  ) : (
    <span className="pill frost" title="Straight line × 1.35, at 20 km/h">Distances estimated</span>
  );
}

export function Coordinator() {
  const { data, error, loading } = useLive<Dashboard>('dashboard');
  const [tab, setTab] = useState<'watch' | 'runs' | 'shelters' | 'intake' | 'rush' | 'compare'>('watch');
  if (loading && !data) return <div className="empty">Loading the drive…</div>;
  if (error && !data) return <div className="phone"><div className="error">{error.message}</div></div>;
  if (!data) return null;
  const { snapshot: s } = data;
  return (
    <div className="coord">
      <LedgerStrip balance={data.balance} />
      <div className="pane">
        <div className="spread" style={{ marginBottom: 10 }}>
          <h2>Who needs help most</h2>
          <div className="row" style={{ gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <WeatherNote forecasts={data.forecasts} />
            <DistanceNote source={data.distances} />
          </div>
        </div>
        <PriorityList priorities={data.priorities} shelters={s.shelters} needs={s.needs} />
      </div>
      <div className="map">
        <MapView shelters={s.shelters} points={s.points} bundles={s.bundles} priorities={data.priorities} />
        <div className="legend">
          <div><i className="sq" />Collection point (items ready)</div>
          <div><i className="dot" />Shelter (priority score)</div>
          <div><i className="dash" />Reserved run</div>
          <div><i className="solid" />On the way</div>
        </div>
      </div>
      <div className="pane col" style={{ gap: 14 }}>
        <div className="row tabs">
          <button className={`btn small ${tab === 'watch' ? '' : 'ghost'}`} onClick={() => setTab('watch')}>Needs attention</button>
          <button className={`btn small ${tab === 'runs' ? '' : 'ghost'}`} onClick={() => setTab('runs')}>Runs</button>
          <button className={`btn small ${tab === 'shelters' ? '' : 'ghost'}`} onClick={() => setTab('shelters')}>Shelters</button>
          <button className={`btn small ${tab === 'intake' ? '' : 'ghost'}`} onClick={() => setTab('intake')}>Log donations</button>
          <button className={`btn small ${tab === 'rush' ? '' : 'ghost'}`} onClick={() => setTab('rush')}>Rush test</button>
          <button className={`btn small ${tab === 'compare' ? '' : 'ghost'}`} onClick={() => setTab('compare')}>vs group chat</button>
        </div>
        {tab === 'watch' ? (
          <>
            <div className="card">
              <div className="section-title">Needs attention</div>
              <Escalations items={data.escalations} />
            </div>
            <div className="card">
              <div className="section-title">What just happened</div>
              <EventFeed events={data.events} shelters={s.shelters} volunteers={s.volunteers} />
            </div>
          </>
        ) : tab === 'runs' ? (
          <RunsBoard snapshot={s} />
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
      </div>
    </div>
  );
}
