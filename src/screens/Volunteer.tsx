import { useCallback, useRef, useState } from 'react';
import type { Bundle, CollectionPoint, RedirectSuggestion, Shelter } from '@razai/core/types';
import type { RunOption } from '@razai/core/priority';
import { useAction, useLive } from '../api/useLive';
import { newRequestId } from '../api/session';
import { useOutbox } from '../api/useOutbox';
import { QUEUEABLE } from '../api/offline';
import { SyncStatus } from '../components/SyncStatus';
import { TelegramLink } from '../components/TelegramLink';
import { Countdown } from '../components/Countdown';
import { RideThread } from '../components/RideThread';
import { Scanner, canScan } from '../components/Scanner';
import { useLang } from '../lib/i18n';
import { clock } from '../lib/format';

interface MyRuns {
  active?: Bundle;
  activeShelter?: Shelter;
  activePoint?: CollectionPoint;
  redirects: RedirectSuggestion[];
  options: RunOption[];
  /** False once the volunteer has said they can't ride now. */
  available?: boolean;
  shelters: Shelter[];
  points: CollectionPoint[];
}

/** One request id per user intent, reused if they tap again after a network blip, so retries stay idempotent. */
function useIntentId() {
  const ids = useRef(new Map<string, string>());
  return {
    get: (key: string) => {
      if (!ids.current.has(key)) ids.current.set(key, newRequestId());
      return ids.current.get(key)!;
    },
    done: (key: string) => ids.current.delete(key),
  };
}

/** Turn-by-turn directions in the phone's map app. Only a public place's coordinates go in the link. */
function directions(place?: { lat: number; lng: number }): string | undefined {
  return place ? `https://www.google.com/maps/dir/?api=1&destination=${place.lat},${place.lng}` : undefined;
}

export function Volunteer() {
  const { t, qty, reason, message } = useLang();
  const [from, setFrom] = useState<{ lat: number; lng: number }>();
  const { data, error, loading, reload, asOf, fromPhone } = useLive<MyRuns>('myRuns', from ? { from } : {}, { keep: true });
  const { run, busy, error: actionError, clearError } = useAction();
  const intent = useIntentId();
  const [flash, setFlash] = useState<string>();
  const [label, setLabel] = useState('');
  const [code, setCode] = useState('');
  const [scanning, setScanning] = useState(false);
  const outbox = useOutbox((r) => {
    void reload();
    if (r.synced === 1) setFlash(t('Back online. Your saved step went through.', 'फिर से ऑनलाइन। सेव किया गया कदम पहुँच गया।'));
    else if (r.synced) setFlash(t(`Back online. ${r.synced} saved steps went through.`, `फिर से ऑनलाइन। सेव किए गए ${r.synced} कदम पहुँच गए।`));
    else if (r.conflicts) setFlash(undefined);
  });
  const offline = !outbox.online || error?.code === 'OFFLINE';

  const act = useCallback(
    async (key: string, op: string, input: Record<string, unknown>, success?: string, saved?: { label: string; flash: string }) => {
      clearError();
      const payload = { ...input, requestId: intent.get(key) };
      // Pickup, code and hand-over can wait for signal; the same request id goes with them.
      const keep = () => {
        outbox.queue.add(op, payload, saved!.label);
        intent.done(key);
        setFlash(saved!.flash);
        setLabel('');
        setCode('');
        return 'saved' as const;
      };
      const canKeep = !!saved && QUEUEABLE.has(op);
      if (canKeep && !navigator.onLine) return keep();
      let noSignal = false;
      const res = await run(key, op, payload, { handle: (e) => (noSignal = canKeep && e.code === 'OFFLINE') });
      if (noSignal) return keep();
      if (res !== undefined) {
        intent.done(key);
        if (success) setFlash(success);
        setLabel('');
        setCode('');
      } else {
        // A definite "no" from the server: the next tap is a new attempt.
        intent.done(key);
      }
      await reload();
      return res;
    },
    [run, intent, reload, clearError, outbox.queue],
  );

  if (loading && !data) return <div className="empty">{t('Finding the best run for you…', 'आपके लिए सबसे अच्छा रन ढूँढ रहे हैं…')}</div>;
  if (error && !data) return <div className="phone"><div className="error">{message(error.message)}</div></div>;
  if (!data) return null;
  const shelterName = (id?: string) => data.shelters.find((s) => s.id === id)?.name ?? id;
  const pointName = (id?: string) => data.points.find((p) => p.id === id)?.name ?? id;
  const go = (url?: string, what?: string) =>
    url && (
      <a className="btn ghost small directions" href={url} target="_blank" rel="noopener noreferrer" aria-label={t(`Directions to ${what}`, `${what} का रास्ता`)}>
        {t('Directions', 'रास्ता देखें')}
      </a>
    );
  const a = data.active;
  const waiting = (op: string) => !!a && outbox.items.some((i) => i.status === 'pending' && i.op === op && i.input.bundleId === a.id);
  const pickedUpHere = !!a && a.state === 'RESERVED' && waiting('pickup');
  const deliveredHere = waiting('verify') || waiting('handOver');
  const pickupText = (id: string) =>
    [
      t('Picked up. Ride safe.', 'उठा लिया। सावधानी से जाएँ।'),
      {
        label: t(`Picked up ${id}`, `${id} उठाया`),
        flash: t('No signal. Pickup saved on this phone and it will sync on its own. Ride safe.', 'सिग्नल नहीं है। पिकअप इस फ़ोन में सेव है, अपने-आप सिंक हो जाएगा। सावधानी से जाएँ।'),
      },
    ] as const;

  return (
    <main className="phone stack-lg">
      {flash && (
        <div className="notice spread" role="status">
          <span>{flash}</span>
          <button className="btn ghost small" onClick={() => setFlash(undefined)}>{t('OK', 'ठीक है')}</button>
        </div>
      )}
      {actionError && (
        // Losing a race is normal on a busy night: say who got it, kindly, not as a red error.
        <div className={actionError.code === 'BUNDLE_TAKEN' ? 'notice taken' : 'error'} role="alert">{message(actionError.message)}</div>
      )}
      {offline && (
        <div className="notice offline" role="status">
          {t(
            "You're offline. This is what the phone last knew. Pickups and deliveries are saved here and sync on their own.",
            'आप ऑफ़लाइन हैं। फ़ोन ने आख़िरी बार जो देखा, वही दिख रहा है। पिकअप और डिलीवरी यहीं सेव होंगी और अपने-आप सिंक होंगी।',
          )}
          {asOf && ` ${t(`Last updated ${clock(asOf)}.`, `आख़िरी अपडेट ${clock(asOf)}।`)}`}
        </div>
      )}
      {!offline && fromPhone && (
        <div className="notice offline" role="status">
          {t(
            `Slow signal. Showing what this phone saw at ${clock(asOf)} until the server answers.`,
            `सिग्नल कमज़ोर है। सर्वर के जवाब तक वही दिख रहा है जो फ़ोन ने ${clock(asOf)} पर देखा था।`,
          )}
        </div>
      )}
      <SyncStatus items={outbox.items} online={!offline} onDismiss={(id) => outbox.queue.dismiss(id)} onRetry={() => void outbox.sync()} />

      {data.redirects.map((r) => (
        <div key={r.bundleId} className="redirect">
          <div style={{ fontWeight: 800, fontSize: 18 }}>{t(`Drop at ${shelterName(r.toShelterId)} instead`, `इसके बजाय ${shelterName(r.toShelterId)} पहुँचाएँ`)}</div>
          <p className="muted" style={{ margin: '6px 0 12px' }}>
            {message(r.reason)}{' '}
            {r.extraKm > 0 ? t(`About ${r.extraKm} km extra.`, `लगभग ${r.extraKm} किमी ज़्यादा।`) : r.extraKm < 0 ? t(`About ${-r.extraKm} km shorter.`, `लगभग ${-r.extraKm} किमी कम।`) : ''}
          </p>
          <div className="row">
            <button className="btn warm grow" disabled={!!busy} onClick={() => act(`redirect-${r.bundleId}`, 'acceptRedirect', { bundleId: r.bundleId }, t(`Re-routed to ${shelterName(r.toShelterId)}. New code goes to their caretaker.`, `रास्ता बदला: अब ${shelterName(r.toShelterId)}। नया कोड वहाँ के केयरटेकर को मिलेगा।`))}>
              {t('Go there instead', 'वहाँ ले जाएँ')}
            </button>
            <button className="btn ghost" disabled={!!busy} onClick={() => act(`decline-${r.bundleId}`, 'declineRedirect', { bundleId: r.bundleId })}>
              {t('Keep my route', 'मेरा रास्ता वही रहे')}
            </button>
          </div>
        </div>
      ))}

      {a && a.state === 'RESERVED' && !pickedUpHere && (
        <div className="run">
          <div className="head">
            <div className="label">{t('Your run · pick up within', 'आपका रन · इतने समय में उठाएँ')}</div>
            <Countdown until={a.holdExpiresAt!} className="countdown" />
          </div>
          <div className="body col" style={{ gap: 14 }}>
            <div className="leg">
              <span className="dot from" />
              <div>
                <b>{t(`Pick up ${a.id}`, `${a.id} उठाएँ`)}</b>
                <div className="muted">{t(`${qty(a.item, a.qty)} at ${pointName(a.pointId)}`, `${qty(a.item, a.qty)}, ${pointName(a.pointId)} से`)}</div>
                {go(directions(data.points.find((p) => p.id === a.pointId)), pointName(a.pointId))}
              </div>
              <span className="line" />
              <span />
              <span className="dot to" />
              <div><b>{shelterName(a.shelterId)}</b><div className="muted">{t('Deliver here', 'यहाँ पहुँचाएँ')}</div></div>
            </div>
            {scanning ? (
              <Scanner
                onClose={() => setScanning(false)}
                onResult={(text) => {
                  setScanning(false);
                  void act('pickup', 'pickup', { bundleId: a.id, scannedId: text }, ...pickupText(a.id));
                }}
              />
            ) : (
              <>
                {canScan() && <button className="btn big" onClick={() => setScanning(true)}>{t("Scan the bundle's QR label", 'बंडल का QR लेबल स्कैन करें')}</button>}
                <form className="row" onSubmit={(e) => { e.preventDefault(); void act('pickup', 'pickup', { bundleId: a.id, scannedId: label }, ...pickupText(a.id)); }}>
                  <input className="grow" style={{ minHeight: 44, minWidth: 0, borderRadius: 10, border: '1px solid var(--line)', padding: '0 10px' }} placeholder={t("Or type the bag's label", 'या बैग का लेबल लिखें')} autoCapitalize="characters" autoComplete="off" value={label} onChange={(e) => setLabel(e.target.value)} />
                  <button className="btn" style={{ whiteSpace: 'nowrap', flexShrink: 0 }} disabled={!label || busy === 'pickup'}>{t('Picked up', 'उठा लिया')}</button>
                </form>
              </>
            )}
            <button className="btn ghost" disabled={!!busy} onClick={() => act('release', 'release', { bundleId: a.id }, t('Released. Someone else can take it.', 'छोड़ दिया। अब कोई और ले सकता है।'))}>{t("Can't go, release it", 'नहीं जा पाएँगे, छोड़ दें')}</button>
          </div>
        </div>
      )}

      {a && (a.state === 'IN_TRANSIT' || pickedUpHere) && !deliveredHere && (
        <div className="run">
          <div className="head">
            <div className="label">{t('On the way to', 'पहुँचाना है')} {pickedUpHere && <span className="pill medium">{t('Pickup not synced yet', 'पिकअप अभी सिंक नहीं हुआ')}</span>}</div>
            <div style={{ fontSize: 22, fontWeight: 800 }}>{shelterName(a.shelterId)}</div>
            <div style={{ color: 'var(--dim)' }}>{qty(a.item, a.qty)} · {t('bundle', 'बंडल')} {a.id}</div>
            <div style={{ marginTop: 10 }}>
              <RideThread from={pointName(a.pointId) ?? ""} to={shelterName(a.shelterId) ?? ""} pickedUpAt={a.pickedUpAt ?? new Date().toISOString()} expectedBy={a.expectedBy} />
            </div>
          </div>
          <form className="body col" style={{ gap: 12 }} onSubmit={(e) => { e.preventDefault(); void act('verify', 'verify', { bundleId: a.id, code }, t(`Delivered and verified: ${qty(a.item, a.qty)} at ${shelterName(a.shelterId)}. Thank you.`, `पहुँच गया और पक्का हुआ: ${qty(a.item, a.qty)}, ${shelterName(a.shelterId)} में। धन्यवाद।`), { label: t(`Delivered ${a.id} to ${shelterName(a.shelterId)}`, `${a.id} ${shelterName(a.shelterId)} में पहुँचाया`), flash: t('No signal. The code is saved on this phone and gets checked when it syncs.', 'सिग्नल नहीं है। कोड इस फ़ोन में सेव है, सिंक होने पर जाँचा जाएगा।') }); }}>
            {go(directions(data.shelters.find((x) => x.id === a.shelterId)), shelterName(a.shelterId))}
            <label className="muted" htmlFor="code">{t('Ask the caretaker for the 4-digit code on their screen', 'केयरटेकर से उनकी स्क्रीन पर दिखा 4 अंकों का कोड पूछें')}</label>
            <input id="code" className="code-input" inputMode="numeric" autoComplete="one-time-code" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} placeholder="····" />
            <button className="btn big warm" disabled={code.length !== 4 || busy === 'verify'}>{busy === 'verify' ? t('Checking…', 'जाँच रहे हैं…') : t('Confirm delivery', 'डिलीवरी पक्की करें')}</button>
            <button type="button" className="btn ghost" disabled={!!busy} onClick={() => act('handover', 'handOver', { bundleId: a.id }, t('Handed over. It counts once the caretaker confirms.', 'सौंप दिया। केयरटेकर के पक्का करने पर गिना जाएगा।'), { label: t(`Handed over ${a.id} at ${shelterName(a.shelterId)}`, `${a.id} ${shelterName(a.shelterId)} में सौंपा`), flash: t('No signal. Hand-over saved on this phone and it will sync on its own.', 'सिग्नल नहीं है। सौंपना इस फ़ोन में सेव है, अपने-आप सिंक हो जाएगा।') })}>
              {t('Caretaker busy? Hand over, they confirm later', 'केयरटेकर व्यस्त हैं? सौंप दें, वे बाद में पक्का करेंगे')}
            </button>
          </form>
        </div>
      )}

      {a && deliveredHere && (
        <div className="card col" style={{ gap: 6 }}>
          <b>{t('Delivery saved on this phone', 'डिलीवरी इस फ़ोन में सेव है')}</b>
          <span className="muted">
            {t(
              `${qty(a.item, a.qty)} at ${shelterName(a.shelterId)}. It counts once it syncs and the server accepts it.`,
              `${qty(a.item, a.qty)}, ${shelterName(a.shelterId)} में। सिंक होकर सर्वर के मानने पर गिना जाएगा।`,
            )}
          </span>
        </div>
      )}

      {!a && data.available === false && (
        <div className="card off">
          <h1>{t("You're off for now", 'अभी आप छुट्टी पर हैं')}</h1>
          <p className="muted">{t("Runs won't be offered to you, and the coordinator sees you're not riding.", 'आपको रन नहीं दिखाए जाएँगे, और कोऑर्डिनेटर को दिखेगा कि आप अभी नहीं चला रहे।')}</p>
          <button className="btn big" disabled={busy === 'avail' || offline} onClick={() => void act('avail', 'setAvailable', { available: true })}>
            {t('I can ride now', 'मैं अभी चला सकता/सकती हूँ')}
          </button>
        </div>
      )}

      {!a && data.available !== false && (
        <>
          <div className="spread">
            <h1>{t('Best run for you now', 'अभी आपके लिए सबसे अच्छा रन')}</h1>
            {!from && 'geolocation' in navigator && (
              <button className="btn ghost small" onClick={() => navigator.geolocation.getCurrentPosition((p) => setFrom({ lat: p.coords.latitude, lng: p.coords.longitude }))}>
                {t('Use my location', 'मेरी लोकेशन लें')}
              </button>
            )}
          </div>
          {offline && data.options.length > 0 && (
            <p className="muted" style={{ margin: 0 }}>{t('Claiming needs a connection, so two people can never be promised the same bundle.', 'रन लेने के लिए इंटरनेट चाहिए, ताकि एक ही बंडल दो लोगों को न दिया जाए।')}</p>
          )}
          {!data.options.length && <div className="card empty">{t("No runs right now. Every shelter's need is covered or no matching bundles are left.", 'अभी कोई रन नहीं। हर शेल्टर की ज़रूरत पूरी है या मेल खाते बंडल नहीं बचे।')}</div>}
          {data.options.map((o, i) => (
            <div key={`${o.bundleId}${o.shelterId}`} className="run">
              <div className="head spread">
                <div>
                  <div className="label">{o.planned ? t("Tonight's plan", 'आज रात की योजना') : i === 0 ? t('Most needed', 'सबसे ज़रूरी') : t('Also needed', 'यह भी ज़रूरी')}</div>
                  <div style={{ fontSize: 20, fontWeight: 800 }}>{qty(o.item, o.qty)}</div>
                </div>
                <div className={`score-ring ${o.priority.level === 'HIGH' ? '' : 'medium'}`} style={{ ['--p' as string]: `${o.priority.score}%` }} title={t('Priority out of 100', '100 में से प्राथमिकता')}>
                  <b>{o.priority.score}</b>
                </div>
              </div>
              <div className="body col" style={{ gap: 12 }}>
                <div className="leg">
                  <span className="dot from" />
                  <div><b>{pointName(o.pointId)}</b><div className="muted">{t(`Pick up ${o.bundleId}`, `${o.bundleId} उठाएँ`)}</div></div>
                  <span className="line" />
                  <span />
                  <span className="dot to" />
                  <div><b>{shelterName(o.shelterId)}</b><div className="muted">{t(`${o.km} km in all`, `कुल ${o.km} किमी`)}</div></div>
                </div>
                {/* The ride length is already on the card ("1.7 km in all"), so it isn't repeated as a reason. */}
                <ul className="reasons">{o.priority.reasons.filter((r) => !/ km ride$/.test(r)).slice(0, 3).map((r) => <li key={r}>{reason(r)}</li>)}</ul>
                {o.planned && (
                  <p className={`planned ${o.planned.beforeColdest ? '' : 'late'}`}>
                    {o.planned.beforeColdest
                      ? t(`Gets there by ${clock(o.planned.arriveAt)}, before the coldest hour.`, `${clock(o.planned.arriveAt)} तक पहुँचेगा, सबसे ठंडे घंटे से पहले।`)
                      : t(`Gets there by ${clock(o.planned.arriveAt)}.`, `${clock(o.planned.arriveAt)} तक पहुँचेगा।`)}
                  </p>
                )}
                <button
                  className={`btn big ${i === 0 ? 'warm' : ''}`}
                  disabled={!!busy || offline}
                  onClick={() => act(`claim-${o.bundleId}`, 'claim', { bundleId: o.bundleId, shelterId: o.shelterId }, t(`It's yours for 20 minutes. Head to ${pointName(o.pointId)}.`, `20 मिनट के लिए यह आपका है। ${pointName(o.pointId)} पहुँचें।`))}
                >
                  {offline ? t('Needs a connection', 'इंटरनेट चाहिए') : busy === `claim-${o.bundleId}` ? t('Claiming…', 'ले रहे हैं…') : t('Claim this run', 'यह रन लें')}
                </button>
              </div>
            </div>
          ))}
          <button className="btn ghost small going-home" disabled={busy === 'avail' || offline} onClick={() => void act('avail', 'setAvailable', { available: false })}>
            {t("Done for tonight? Stop getting runs", 'आज के लिए बस? रन लेना बंद करें')}
          </button>
          <TelegramLink purpose="volunteer" />
        </>
      )}
    </main>
  );
}
