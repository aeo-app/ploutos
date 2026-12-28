import React, { useEffect, useState } from 'react';
import { adminApi } from '../../api/adminApi';
import { withTokenExpiry } from '../../api/authApi';
import { useAuth } from '../../context/AuthContext';
import { useApp } from '../../context/AppContext';
import { Card, Badge } from '../../components/ui/UI';
import { Button } from '../../components/ui/Button';
import s from './CanvaReelsCard.module.css';

const RETURN_PARAM = 'canva_company';

function when(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * The one company Canva account that makes every customer's reels. Customers never connect anything themselves:
 * an admin signs in to the company Canva once here and clicks Allow.
 */
export function CanvaReelsCard() {
  const { goScreen, logout } = useAuth();
  const authCtx = { goScreen, logout };
  const { toast } = useApp();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const result = params.get(RETURN_PARAM);
    if (result) {
      if (result === 'connected') toast({ type: 'success', message: 'Canva connected. New reels are now made with Canva.' });
      else toast({ type: 'error', message: 'Canva did not connect. Sign in to the company Canva account and try again.' });
      params.delete(RETURN_PARAM);
      const rest = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (rest ? `?${rest}` : ''));
    }
    withTokenExpiry(adminApi.canvaReelsStatus(), authCtx)
      .then(setInfo)
      .catch(e => { if (e?.code !== 'TokenExpired') setError(e.message || 'Could not load the Canva status.'); });
    // eslint-disable-next-line
  }, []);

  const connect = async () => {
    setBusy(true);
    try {
      const { authorize_url: url } = await withTokenExpiry(adminApi.connectCanvaReels(), authCtx);
      try { sessionStorage.setItem('admin_return', JSON.stringify({ page: 'dashboard' })); } catch (_) { /* optional */ }
      window.location.href = url;
    } catch (e) {
      setBusy(false);
      if (e?.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not start connecting Canva.' });
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      setInfo(await withTokenExpiry(adminApi.disconnectCanvaReels(), authCtx));
      setConfirming(false);
      toast({ type: 'success', message: 'Canva disconnected. Reels now use the backup reel maker.' });
    } catch (e) {
      if (e?.code !== 'TokenExpired') toast({ type: 'error', message: e.message || 'Could not disconnect Canva.' });
    } finally { setBusy(false); }
  };

  if (error) return <Card className={s.card}><div className={s.head}>Reels made with Canva</div><div className={s.problem}>{error}</div></Card>;
  if (!info) return null;

  const usingCanva = info.maker === 'canva';
  return (
    <Card className={s.card}>
      <div className={s.head}>Reels made with Canva</div>
      <div className={s.row}>
        {info.problem ? <Badge variant="danger">Connect again</Badge>
          : info.connected ? <Badge variant="success">Connected</Badge>
          : <Badge>Not connected</Badge>}
        {info.connected && (
          <span className={s.muted}>
            {info.connected_by_email ? `by ${info.connected_by_email}` : ''}{info.connected_at ? ` on ${when(info.connected_at)}` : ''}
          </span>
        )}
      </div>
      <div className={s.line}>
        Reel maker in use: <strong>{usingCanva ? 'Canva' : 'Backup reel maker'}</strong>
        {!usingCanva && info.backup_reason ? <span className={s.muted}> ({info.backup_reason})</span> : null}
      </div>
      <div className={s.muted}>
        One company Canva account makes every customer's reels
        {info.templates?.length > 1 ? `, picking one of ${info.templates.length} Canva templates at random for each reel` : ''}.
        Each reel is also saved in that Canva account, in the folder "{info.folder}", one folder per customer. Reels in
        other languages always use the backup reel maker.
      </div>
      {info.music_tracks === 0 && <div className={s.problem}>No background music files were found on the server, so reels have the voiceover only.</div>}
      {info.problem && <div className={s.problem}>{info.problem}</div>}

      {confirming ? (
        <div className={s.confirm}>
          <span>Disconnect Canva? New reels will use the backup reel maker until someone connects Canva again.</span>
          <div className={s.actions}>
            <Button size="sm" variant="danger" loading={busy} onClick={disconnect}>Disconnect</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>Cancel</Button>
          </div>
        </div>
      ) : (
        <>
          <div className={s.actions}>
            <Button size="sm" loading={busy} onClick={connect}>{info.connected ? 'Connect again' : 'Connect Canva'}</Button>
            {info.connected && <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirming(true)}>Disconnect</Button>}
          </div>
          <div className={s.muted}>Before you click, sign in to canva.com with the company Canva account. Canva then asks you to click Allow once.</div>
        </>
      )}
    </Card>
  );
}
