import type { QueuedAction } from '../api/offline';
import { clock } from '../lib/format';
import { useLang } from '../lib/i18n';

const STATUS: Record<QueuedAction['status'], { en: string; hi: string; className: string }> = {
  pending: { en: 'Waiting to sync', hi: 'सिंक का इंतज़ार', className: 'medium' },
  synced: { en: 'Synced', hi: 'सिंक हो गया', className: 'ok' },
  conflict: { en: 'Needs attention', hi: 'ध्यान दें', className: 'high' },
};

/** What this phone is holding for the server, and what happened to it. */
export function SyncStatus({ items, online, onDismiss, onRetry }: {
  items: QueuedAction[];
  online: boolean;
  onDismiss: (id: string) => void;
  onRetry: () => void;
}) {
  const { t, message } = useLang();
  if (!items.length) return null;
  const waiting = items.filter((i) => i.status === 'pending').length;
  return (
    <div className="card sync" aria-live="polite">
      <div className="spread">
        <div className="section-title" style={{ margin: 0 }}>{t('Saved on this phone', 'इस फ़ोन में सेव')}</div>
        {waiting > 0 && online && (
          <button className="btn ghost small" onClick={onRetry}>{t('Sync now', 'अभी सिंक करें')}</button>
        )}
      </div>
      {waiting > 0 && (
        <p className="faint" style={{ margin: '6px 0 0' }}>
          {online
            ? t(`Sending ${waiting === 1 ? 'one step' : `${waiting} steps`} to the server…`, `सर्वर को ${waiting} कदम भेज रहे हैं…`)
            : t(
                `${waiting === 1 ? 'One step is' : `${waiting} steps are`} saved here and will sync when you're back online.`,
                `${waiting} कदम यहाँ सेव ${waiting === 1 ? 'है' : 'हैं'}, ऑनलाइन होते ही सिंक ${waiting === 1 ? 'होगा' : 'होंगे'}।`,
              )}
        </p>
      )}
      <ul className="sync-list">
        {items.map((i) => (
          <li key={i.id}>
            <div className="spread">
              <span>
                <b>{i.label}</b> <span className="faint">{clock(i.queuedAt)}</span>
              </span>
              <span className={`pill ${STATUS[i.status].className}`}>{t(STATUS[i.status].en, STATUS[i.status].hi)}</span>
            </div>
            {i.status === 'conflict' && (
              <div className="row" style={{ marginTop: 6 }}>
                <span className="muted grow">
                  {message(i.message ?? '')} {t("Tell the coordinator if this doesn't look right.", 'अगर यह ठीक न लगे तो कोऑर्डिनेटर को बताएँ।')}
                </span>
                <button className="btn ghost small" onClick={() => onDismiss(i.id)}>{t('OK', 'ठीक है')}</button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
