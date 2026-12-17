import type { QueuedAction } from '../api/offline';

const STATUS: Record<QueuedAction['status'], { text: string; className: string }> = {
  pending: { text: 'Waiting to sync', className: 'medium' },
  synced: { text: 'Synced', className: 'ok' },
  conflict: { text: 'Needs attention', className: 'high' },
};

function time(iso: string) {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' });
}

/** What this phone is holding for the server, and what happened to it. */
export function SyncStatus({ items, online, onDismiss, onRetry }: {
  items: QueuedAction[];
  online: boolean;
  onDismiss: (id: string) => void;
  onRetry: () => void;
}) {
  if (!items.length) return null;
  const waiting = items.filter((i) => i.status === 'pending').length;
  return (
    <div className="card sync" aria-live="polite">
      <div className="spread">
        <div className="section-title" style={{ margin: 0 }}>Saved on this phone</div>
        {waiting > 0 && online && (
          <button className="btn ghost small" onClick={onRetry}>Sync now</button>
        )}
      </div>
      {waiting > 0 && (
        <p className="faint" style={{ margin: '6px 0 0' }}>
          {online
            ? `Sending ${waiting === 1 ? 'one step' : `${waiting} steps`} to the server…`
            : `${waiting === 1 ? 'One step is' : `${waiting} steps are`} saved here and will sync when you're back online.`}
        </p>
      )}
      <ul className="sync-list">
        {items.map((i) => (
          <li key={i.id}>
            <div className="spread">
              <span>
                <b>{i.label}</b> <span className="faint">{time(i.queuedAt)}</span>
              </span>
              <span className={`pill ${STATUS[i.status].className}`}>{STATUS[i.status].text}</span>
            </div>
            {i.status === 'conflict' && (
              <div className="row" style={{ marginTop: 6 }}>
                <span className="muted grow">{i.message} Tell the coordinator if this doesn't look right.</span>
                <button className="btn ghost small" onClick={() => onDismiss(i.id)}>OK</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
