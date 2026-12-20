import { useEffect, useState } from 'react';
import type { Incoming, Item, Need, Shelter } from '@razai/core/types';
import { useAction, useLive } from '../api/useLive';
import { TelegramLink } from '../components/TelegramLink';
import { VoiceNeed } from '../components/VoiceNeed';
import { QuiltGauge } from '../components/ShelterRail';
import { newRequestId } from '../api/session';
import { ITEMS, ago, clock } from '../lib/format';
import { agoHi, useLang } from '../lib/i18n';

interface IncomingView {
  shelter?: Shelter;
  needs: Need[];
  incoming: Incoming[];
}

const RECONFIRM_HOURS = 3;

function NeedRow({ item, need, onSave, onConfirm, busy }: {
  item: Item;
  need?: Need;
  onSave: (requested: number) => void;
  onConfirm: () => void;
  busy: boolean;
}) {
  const { t, item: itemName } = useLang();
  const name = itemName(item);
  const [value, setValue] = useState(need?.requested ?? 0);
  useEffect(() => setValue(need?.requested ?? 0), [need?.requested]);
  const stale = need && need.requested > 0 && (Date.now() - Date.parse(need.confirmedAt)) / 3_600_000 > RECONFIRM_HOURS;
  const changed = value !== (need?.requested ?? 0);
  return (
    <div className={`need ${stale ? 'stale' : ''}`}>
      <div className="spread">
        <div>
          <div className="need-title" style={{ fontWeight: 700 }}>{name}</div>
          <div className="faint">
            {need
              ? t(
                  `${need.received} received · ${need.pledged} on the way · confirmed ${ago(need.confirmedAt)}`,
                  `${need.received} मिले · ${need.pledged} रास्ते में · ${agoHi(need.confirmedAt)} पक्का किया`,
                )
              : t('Not asked for yet', 'अभी माँगा नहीं')}
          </div>
        </div>
        <div className="stepper">
          <button type="button" aria-label={t(`Fewer ${name}`, `${name} कम करें`)} onClick={() => setValue(Math.max(0, value - 5))}>−</button>
          <input aria-label={t(`${name} needed`, `${name} चाहिए`)} inputMode="numeric" value={value} onChange={(e) => setValue(Math.max(0, Number(e.target.value.replace(/\D/g, '')) || 0))} />
          <button type="button" aria-label={t(`More ${name}`, `${name} बढ़ाएँ`)} onClick={() => setValue(value + 5)}>+</button>
        </div>
      </div>
      <div className="row" style={{ marginTop: 10 }}>
        {changed && <button className="btn small" disabled={busy} onClick={() => onSave(value)}>{t(`Save: need ${value} in total`, `सेव करें: कुल ${value} चाहिए`)}</button>}
        {!changed && need && need.requested > 0 && (
          <button className={`btn small ${stale ? 'warm' : 'ghost'}`} disabled={busy} onClick={onConfirm}>
            {stale ? t(`Still need ${Math.max(0, need.remaining)}? Yes`, `अब भी ${Math.max(0, need.remaining)} चाहिए? हाँ`) : t('Still accurate', 'अब भी सही है')}
          </button>
        )}
      </div>
    </div>
  );
}

export function Caretaker() {
  const { t, qty, item: itemName, message } = useLang();
  const { data, error, loading, reload, asOf, fromPhone } = useLive<IncomingView>('incoming', {}, { keep: true });
  const { run, busy, error: actionError } = useAction();
  const [flash, setFlash] = useState<string>();

  if (loading && !data) return <div className="empty">{t('Loading your shelter…', 'आपका शेल्टर खुल रहा है…')}</div>;
  if (error && !data) return <div className="phone"><div className="error">{message(error.message)}</div></div>;
  if (!data?.shelter)
    return (
      <div className="phone">
        <div className="error">{t("Your account isn't linked to a shelter yet. Ask the coordinator.", 'आपका अकाउंट अभी किसी शेल्टर से नहीं जुड़ा है। कोऑर्डिनेटर से पूछें।')}</div>
      </div>
    );
  const s = data.shelter;

  const save = async (item: Item, requested: number) => {
    const res = await run('save', 'setNeed', { item, requested, requestId: newRequestId() });
    if (res)
      setFlash(
        t(
          `Saved. Volunteers now see ${requested} ${itemName(item).toLowerCase()} in total for ${s.name}.`,
          `सेव हो गया। वॉलंटियर अब ${s.name} के लिए कुल ${requested} ${itemName(item)} देखेंगे।`,
        ),
      );
    await reload();
  };

  return (
    <main className="phone stack-lg">
      <div className="care-head">
        <QuiltGauge
          size={68}
          requested={data.needs.reduce((n, x) => n + x.requested, 0)}
          received={data.needs.reduce((n, x) => n + x.received, 0)}
          pledged={data.needs.reduce((n, x) => n + x.pledged, 0)}
          label={`${data.needs.reduce((n, x) => n + x.received, 0)}`}
          tone={data.needs.some((x) => x.remaining > 0) ? 'medium' : 'met'}
        />
        <div>
        <h1>{s.name}</h1>
        <div className="muted" style={{ fontSize: 14 }}>
          {t(
            `${data.needs.reduce((n, x) => n + x.received, 0)} of ${data.needs.reduce((n, x) => n + x.requested, 0)} items you asked for have arrived, ${data.needs.reduce((n, x) => n + x.pledged, 0)} on the way.`,
            `आपने ${data.needs.reduce((n, x) => n + x.requested, 0)} चीज़ें माँगीं, ${data.needs.reduce((n, x) => n + x.received, 0)} आ गईं, ${data.needs.reduce((n, x) => n + x.pledged, 0)} रास्ते में।`,
          )}
        </div>
        <div className="faint">
          {t(`${s.occupancy} staying tonight · ${s.capacity} places`, `आज रात ${s.occupancy} लोग · ${s.capacity} जगहें`)}{' '}
          {s.seeded && <span className="pill demo">{t('Demo data', 'डेमो डेटा')}</span>}
        </div>
        </div>
      </div>
      {error?.code === 'OFFLINE' ? (
        <div className="notice offline" role="status">
          {t(
            `No signal. Showing what this phone saw at ${clock(asOf)}. You can still read out delivery codes; changing a need waits for signal.`,
            `सिग्नल नहीं है। फ़ोन ने ${clock(asOf)} पर जो देखा था वही दिख रहा है। डिलीवरी कोड अब भी बता सकते हैं; ज़रूरत बदलने के लिए सिग्नल चाहिए।`,
          )}
        </div>
      ) : (
        fromPhone && (
          <div className="notice offline" role="status">
            {t(
              `Slow signal. Showing what this phone saw at ${clock(asOf)} until the server answers.`,
              `सिग्नल कमज़ोर है। सर्वर के जवाब तक वही दिख रहा है जो फ़ोन ने ${clock(asOf)} पर देखा था।`,
            )}
          </div>
        )
      )}
      {flash && <div className="notice" role="status">{flash}</div>}
      {actionError && <div className="error" role="alert">{message(actionError.message)}</div>}

      <div>
        <div className="section-title">{t('Coming to you', 'आपके पास आ रहा है')}</div>
        {!data.incoming.length && <div className="card empty">{t('Nothing on the way yet.', 'अभी कुछ रास्ते में नहीं है।')}</div>}
        {data.incoming.map((i) => (
          <div key={i.bundleId} className="card" style={{ marginBottom: 10 }}>
            <div className="spread">
              <div>
                <div style={{ fontWeight: 700 }}>{qty(i.item, i.qty)}</div>
                <div className="faint">
                  {i.volunteerName} ·{' '}
                  {i.state === 'RESERVED'
                    ? t('picking up', 'उठा रहे हैं')
                    : i.state === 'IN_TRANSIT'
                      ? i.etaAt
                        ? t(`on the way, about ${clock(i.etaAt)}`, `रास्ते में, लगभग ${clock(i.etaAt)} तक`)
                        : t('on the way', 'रास्ते में')
                      : t('handed over, please confirm', 'सौंप दिया, कृपया पक्का करें')}
                </div>
              </div>
              {i.state !== 'HANDED_OVER' && (
                <div style={{ textAlign: 'right' }}>
                  <div className="faint">{t('Read this code out at handover', 'सौंपते समय यह कोड बताएँ')}</div>
                  <div className="code-big">{i.code}</div>
                </div>
              )}
            </div>
            {i.state !== 'RESERVED' && (
              <button
                className="btn big"
                style={{ marginTop: 10 }}
                disabled={!!busy}
                onClick={async () => {
                  const res = await run(`confirm-${i.bundleId}`, 'confirmReceived', { bundleId: i.bundleId, requestId: newRequestId() });
                  if (res) setFlash(t(`Thank you. ${qty(i.item, i.qty)} recorded as received.`, `धन्यवाद। ${qty(i.item, i.qty)} मिलना दर्ज हो गया।`));
                  await reload();
                }}
              >
                {t(`We received ${qty(i.item, i.qty)}`, `मिलना पक्का करें: ${qty(i.item, i.qty)}`)}
              </button>
            )}
          </div>
        ))}
      </div>

      <div>
        <div className="section-title">{t('What you need tonight', 'आज रात आपको क्या चाहिए')}</div>
        <VoiceNeed
          needs={data.needs}
          busy={!!busy}
          onApply={async (item, to) => {
            await save(item, to);
          }}
        />
        {ITEMS.map((item) => (
          <NeedRow
            key={item}
            item={item}
            need={data.needs.find((n) => n.item === item)}
            busy={!!busy}
            onSave={(v) => void save(item, v)}
            onConfirm={async () => {
              await run('reconfirm', 'reconfirmNeed', { item });
              setFlash(t('Thanks. Marked as still accurate.', 'धन्यवाद। अब भी सही के रूप में दर्ज किया।'));
              await reload();
            }}
          />
        ))}
      </div>

      <TelegramLink />
    </main>
  );
}
