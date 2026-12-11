import React, { useEffect, useRef, useState } from 'react';
import { adminAeoApi, adminApi } from '../../api/adminApi';
import { canvaApi } from '../../api/canvaApi';
import { prepPhoto } from '../../utils/photoPrep';
import { downloadImage } from '../../api/downloadImage';
import { CALENDAR_PROMPT, CHANNELS, channelState, isReel, reelWord, postStateKey, dayOffset, fmtWhen, isoDate } from '../../aeo/utils';
import { Badge, Card, Empty, SectionHeader, SkeletonCard } from '../../components/ui/UI';
import { useApp } from '../../context/AppContext';
import { AdminImg, AdminVideo, CustomerList, UserHeader, promptsOf, useAdminCall, useWorkspace } from './shared';
import { CustomerView, ViewTabs } from './CustomerView';
import { CalendarAeoPage } from '../../aeo/pages/ContentPages';
import s from './AdminAeo.module.css';

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const brandVisual = (post, brand) => (post.visual && post.visual.trim())
  || `A realistic, real-world photograph for ${brand} showing: ${(post.title || post.text || '').replace(/\s+/g, ' ').slice(0, 160)}`;

function PostEditor({ siblings, userId, brand, brandOk, site, connState, prompt, ch, i, post, st, onChange, onFlag, onSaveDoc, saving, dirty, justSaved, saveError }) {
  const call = useAdminCall();
  const { toast } = useApp();
  const fileRef = useRef(null);
  const key = postStateKey(prompt, 0, ch.id, i, post);
  const reel = isReel(ch, post);
  const dayName = DAYS[post.week != null ? dayOffset(ch, siblings, i) % 7 : ch.day];
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(!st.approved);
  const [needCanva, setNeedCanva] = useState(false);
  const [dims, setDims] = useState('');
  const [zoom, setZoom] = useState(false);
  const approved = !!st.approved;
  const img = st.img;

  const vid = st.vid;
  const needBrand = () => {
    if (brandOk) return false;
    toast({ type: 'info', message: 'This customer has not added their logo and contact phone number yet. Images and Shorts need them — they are printed on every one.' });
    return true;
  };
  const genShort = async () => {
    if (needBrand()) return;
    setBusy('short');
    try {
      const { job_id } = await adminAeoApi.startShort(userId, { key, title: post.title || '', text: (post.text || '').slice(0, 1500), visual: brandVisual(post, brand) });
      const until = Date.now() + 9 * 60 * 1000;
      while (Date.now() < until) {
        await new Promise(r => setTimeout(r, 4000));
        const stt = await adminAeoApi.shortStatus(userId, job_id);
        if (stt.status === 'done') { onFlag(key, (stt.entry || {})[key] || { vid: stt.video_url, vthumb: stt.thumb_url }); toast({ type: 'success', message: 'Short created. The customer will see it.' }); setBusy(''); return; }
        if (stt.status === 'error') throw new Error(stt.error || 'Could not create the video.');
      }
      throw new Error('The video is taking longer than usual. Please try again in a few minutes.');
    } catch (e) { if (e?.code !== 'TokenExpired') toast({ type: 'error', message: e?.message || 'Could not create the video.' }); }
    setBusy('');
  };
  const uploadShort = async (f) => {
    if (!f) return;
    setBusy('upv');
    const r = await call(adminAeoApi.uploadShort(userId, key, f));
    setBusy('');
    if (r?.entry) { onFlag(key, r.entry); toast({ type: 'success', message: 'Short uploaded. The customer will see it.' }); }
  };
  const removeShort = async () => {
    setBusy('rm');
    const r = await call(adminAeoApi.flag(userId, { section: 'post', key, vid: '' }));
    setBusy('');
    if (r?.entry) onFlag(key, r.entry);
  };
  const gen = async () => {
    if (needBrand()) return;
    setBusy('gen');
    const r = await call(adminAeoApi.generateImage(userId, { key, visual: brandVisual(post, brand), brand }));
    setBusy('');
    if (r?.entry) { onFlag(key, r.entry); toast({ type: 'success', message: 'Image created. The customer will see it.' }); }
  };
  const upload = async (f) => {
    if (!f) return;
    setBusy('up');
    let body = f;
    try { body = new File([await prepPhoto(f)], (f.name || 'photo').replace(/\.[^.]+$/, '') + '.jpg', { type: 'image/jpeg' }); }   // phone photos are 5-10 MB
    catch (e) { setBusy(''); toast({ type: 'error', message: e?.message || 'Could not read that image.' }); return; }
    const r = await call(adminAeoApi.uploadImage(userId, key, body));
    setBusy('');
    if (r?.entry) onFlag(key, r.entry);
  };
  const remove = async () => {
    setBusy('rm');
    const r = await call(adminAeoApi.flag(userId, { section: 'post', key, img: '' }));
    setBusy('');
    if (r?.entry) onFlag(key, r.entry);
  };
  const download = async () => {
    setBusy('dl');
    const ok = await downloadImage(img, `${brand}-${ch.id}-week-${i + 1}`, () => adminAeoApi.downloadBlob(userId, img));
    setBusy('');
    if (!ok) toast({ type: 'info', message: 'Opened the image in a new tab — right-click it to save.' });
  };
  const set = (k, v) => onChange({ ...post, [k]: v });

  // ── Publish now / Schedule, on the customer's connected channel ──
  const [pubBusy, setPubBusy] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [when, setWhen] = useState(null);                  // { date, time } while choosing a schedule time
  const media = reel ? vid : img;
  const manual = reel && (ch.id === 'li' || ch.id === 'gbp');       // LinkedIn and Google Business do not take reels
  const conn = channelState(ch, connState).key;
  const isPub = !!st.published;
  const block = manual ? `${ch.name} does not accept ${reelWord(ch)}s from other apps. Post it there by hand.`
    : !media ? (reel ? `Create or upload a ${reelWord(ch)} first.` : 'Add an image first. Every poster needs one.')
    : conn !== 'on' ? `This customer has not connected ${ch.name}${conn === 'reconnect' ? ' (it needs reconnecting)' : ''} yet.`
    : dirty ? 'Save your changes first, so the customer sees exactly what was posted.' : '';
  const caption = [post.text, post.cta, post.tags].map(x => (x || '').trim()).filter(Boolean).join('\n\n').slice(0, 3000);
  const payload = () => ({
    ...(reel ? { video_url: vid, title: (post.title || '').slice(0, 100) || undefined } : { image_url: img }),
    caption, platforms: [ch.platform], cta_url: site ? `https://${site}` : undefined,
    day_date: isoDate(new Date()), post_number: 1, post_key: key,
  });
  const z2 = (n) => String(n).padStart(2, '0');
  const dateVal = (d) => `${d.getFullYear()}-${z2(d.getMonth() + 1)}-${z2(d.getDate())}`;
  /** The next date that falls on this post's planned weekday (today counts). The time of day is never preset. */
  const plannedDate = () => { const d = new Date(); const want = DAYS.indexOf(dayName); if (want >= 0) d.setDate(d.getDate() + ((want + 1) % 7 - d.getDay() + 7) % 7); return dateVal(d); };
  const publishNow = async () => {
    setConfirm(false); setPubBusy('pub');
    try {
      if (st.sched_id) { try { await adminApi.socialCancelScheduled(userId, st.sched_id); } catch (_) { /* already sent or cancelled */ } }
      const res = await adminApi.socialPublish(userId, payload());
      const r = (res?.results || [])[0] || {};
      if (r.success) {
        onFlag(key, { ...st, approved: true, published: true, pub_at: new Date().toISOString(), sched_id: '', sched_at: '' });
        toast({ type: 'success', message: `Published to ${ch.name} for the customer.` });
      } else toast({ type: 'error', message: r.needs_reconnect ? `The customer's ${ch.name} connection needs to be reconnected by them.` : (r.error || `Could not publish to ${ch.name}. Please try again.`) });
    } catch (e) { if (e?.code !== 'TokenExpired') toast({ type: 'error', message: e?.message || 'Could not publish. Please try again.' }); }
    setPubBusy('');
  };
  const schedule = async () => {
    const t = new Date(`${when.date}T${when.time}`);
    if (!when.date || !when.time || isNaN(t) || t.getTime() <= Date.now() + 60 * 1000) { toast({ type: 'info', message: 'Choose a date and a time in the future.' }); return; }
    setPubBusy('sched');
    try {
      const iso = t.toISOString();
      const res = await adminApi.socialSchedule(userId, { ...payload(), scheduled_time: iso });
      onFlag(key, { ...st, approved: true, published: false, sched_id: res?.schedule_id || '', sched_at: res?.scheduled_time || iso });
      setWhen(null);
      toast({ type: 'success', message: `Scheduled for ${ch.name} on ${fmtWhen(res?.scheduled_time || iso)}.` });
    } catch (e) { if (e?.code !== 'TokenExpired') toast({ type: 'error', message: e?.message || 'Could not schedule this post.' }); }
    setPubBusy('');
  };
  /** Approve only: no time, nothing is posted. */
  const approveOnly = () => { if (!st.sched_id) { toast({ type: 'info', message: 'Schedule this post first (choose the date and time), then approve it.' }); return; } onFlag(key, { ...st, approved: true }); toast({ type: 'success', message: 'Approved. It will not post until you choose a time with Schedule, or use Publish now.' }); };
  const unapprove = async () => {
    if (st.sched_id) { try { await adminApi.socialCancelScheduled(userId, st.sched_id); } catch (_) { /* already sent or cancelled */ } }
    onFlag(key, { ...st, approved: false, sched_id: '', sched_at: '' });
  };
  const cancelSchedule = async () => {
    setPubBusy('sched');
    try {
      if (st.sched_id) await adminApi.socialCancelScheduled(userId, st.sched_id);
      onFlag(key, { ...st, approved: false, sched_id: '', sched_at: '' });
      toast({ type: 'success', message: 'The schedule was cancelled and the post is no longer approved. Schedule it again to approve it.' });
    } catch (e) { if (e?.code !== 'TokenExpired') toast({ type: 'error', message: e?.message || 'Could not cancel it. It may already have been posted.' }); }
    setPubBusy('');
  };
  const publishBar = (
    <div style={{ marginTop: 12, paddingTop: 10, borderTop: '1px solid #e5e7eb' }} data-testid="admin-publish">
      {isPub && <p className={s.note} style={{ margin: '0 0 8px', color: '#059669', fontWeight: 700 }}>● Published {fmtWhen(st.pub_at)}</p>}
      {!isPub && st.sched_id && st.sched_at && <p className={s.note} style={{ margin: '0 0 8px', color: '#1e40af', fontWeight: 700 }}>🗓 Scheduled for {ch.name} on {fmtWhen(st.sched_at)}.{' '}
        <button type="button" className={`${s.btn} ${s.sm}`} disabled={!!pubBusy} onClick={cancelSchedule}>Cancel schedule</button></p>}
      {confirm ? (
        <div className={s.actions}>
          <span className={s.note} style={{ fontWeight: 700 }}>Publish this to the customer's {ch.name} now?</span>
          <button type="button" className={`${s.btn} ${s.sm} ${s.primary}`} data-testid="admin-pub-yes" onClick={publishNow}>Yes, publish</button>
          <button type="button" className={`${s.btn} ${s.sm}`} onClick={() => setConfirm(false)}>Cancel</button>
        </div>
      ) : when !== null ? (
        <div className={s.actions}>
          <span className={s.note} style={{ fontWeight: 700 }}>Post to {ch.name} on</span>
          <input type="date" className={s.input} style={{ width: 'auto' }} value={when.date} min={dateVal(new Date())} onChange={e => setWhen(w => ({ ...w, date: e.target.value }))} data-testid="admin-sched-date" aria-label="Date to post" />
          <span className={s.note} style={{ fontWeight: 700 }}>at</span>
          <input type="time" className={s.input} style={{ width: 'auto' }} value={when.time} onChange={e => setWhen(w => ({ ...w, time: e.target.value }))} data-testid="admin-sched-when" aria-label="Time to post" />
          <span className={s.note}>Your local time ({Intl.DateTimeFormat().resolvedOptions().timeZone}). Choose the time: none is set for you.</span>
          <button type="button" className={`${s.btn} ${s.sm} ${s.primary}`} disabled={!!pubBusy || !when.date || !when.time} data-testid="admin-sched-confirm" onClick={schedule}>{pubBusy === 'sched' ? 'Scheduling…' : 'Confirm schedule'}</button>
          <button type="button" className={`${s.btn} ${s.sm}`} onClick={() => setWhen(null)}>Cancel</button>
        </div>
      ) : (
        <div className={s.actions}>
          <button type="button" className={`${s.btn} ${s.sm}`} data-testid="admin-approve" disabled={!!pubBusy || isPub || (!st.approved && !st.sched_id)}
            title={st.approved ? 'Remove the approval (a scheduled time, if any, is cancelled)' : !st.sched_id ? 'Schedule this post first (choose the date and time), then approve it.' : 'Approve this scheduled post.'}
            onClick={st.approved ? unapprove : approveOnly}>{st.approved ? 'Approved ✓' : !st.sched_id ? 'Schedule first to approve' : '✓ Approve'}</button>
          <button type="button" className={`${s.btn} ${s.sm} ${s.primary}`} data-testid="admin-pub" disabled={!!block || !!pubBusy} title={block || `Post this to the customer's ${ch.name} right now`} onClick={() => setConfirm(true)}>
            {pubBusy === 'pub' ? 'Publishing…' : isPub ? '↻ Publish again' : '🚀 Publish now'}</button>
          {!manual && !isPub && <button type="button" className={`${s.btn} ${s.sm}`} data-testid="admin-sched" disabled={!!block || !!pubBusy} title={block || `Schedule this post to ${ch.name} for a date and time you choose`} onClick={() => setWhen({ date: plannedDate(), time: '' })}>
            {st.sched_id ? '🗓 Reschedule' : '🗓 Schedule'}</button>}
        </div>
      )}
      {!isPub && !st.sched_id && st.approved && <p className={s.note} data-testid="admin-sched-hint" style={{ margin: '8px 0 0', color: '#92400e', fontWeight: 600 }}>Approved, but no posting time is set. To post to the customer's account automatically, choose a time with “Schedule”. Until then it will not be posted. You can also use “Publish now”.</p>}
      {!isPub && !st.sched_id && !st.approved && <p className={s.note} style={{ margin: '8px 0 0' }}>Schedule first (choose the date and time), then approve. It posts automatically at that time.</p>}
      {block && <p className={s.note} style={{ margin: '6px 0 0' }}>{block}</p>}
    </div>
  );

  const connectCanva = async () => {
    setBusy('cc');
    const r = await call(canvaApi.connect(), { quiet: true });
    if (r?.authorize_url) {
      try { sessionStorage.setItem('admin_return', JSON.stringify({ page: 'calendars', user: { user_id: userId } })); } catch (_) { /* optional */ }
      window.location.href = r.authorize_url;
    } else { setBusy(''); toast({ type: 'error', message: 'Could not start the Canva connection.' }); }
  };
  const editInCanva = async () => {
    const w = window.open('', '_blank');               // opened first so the browser doesn't block it
    setBusy('ce'); setNeedCanva(false);
    try {
      const r = await adminAeoApi.canvaEdit(userId, key);
      if (r?.entry) onFlag(key, r.entry);
      if (w && r?.edit_url) w.location.href = r.edit_url;
      else if (r?.edit_url) toast({ type: 'info', message: 'Your browser blocked the Canva tab. Allow pop-ups and try again.' });
      toast({ type: 'info', message: 'Edit the image in Canva, then come back and click “Get edited image”.' });
    } catch (e) {
      if (w) w.close();
      if (e?.code === 'CanvaNotConnected') setNeedCanva(true);
      else toast({ type: 'error', message: e?.message || 'Could not open Canva.' });
    }
    setBusy('');
  };
  const syncCanva = async () => {
    setBusy('cs');
    const r = await call(adminAeoApi.canvaSync(userId, key));
    setBusy('');
    if (r?.entry) { onFlag(key, r.entry); toast({ type: 'success', message: 'Edited image brought back. The customer will see it too.' }); }
  };

  return (
    <div className={`${s.post} ${approved ? s.postOk : ''}`}>
      <div>
        <div className={s.head} style={{ marginBottom: 10 }}>
          <div className={s.actions}>
            <b>Week {(post.week != null ? post.week : i) + 1}</b><span className={s.muted}>{reel ? `🎬 ${reelWord(ch)}` : '🖼 Poster'} · {dayName} · {isPub ? 'Published' : st.sched_at ? `🗓 ${fmtWhen(st.sched_at)}` : 'No time set'}</span>
            {approved ? <Badge variant="success">✓ Approved by customer</Badge> : <Badge variant="warning">Awaiting customer approval</Badge>}
            {st.team && <Badge variant="brand">{st.team === 'verified' ? 'Verified by team' : 'Updated by team'}</Badge>}
          </div>
        </div>
        {approved && !open ? (
          <div>
            <p className={s.note} style={{ whiteSpace: 'pre-wrap', margin: '0 0 8px' }}>{post.text}</p>
            <div className={s.banner + ' ' + s.okBanner}>The customer approved this post — no update needed.</div>
            <button type="button" className={`${s.btn} ${s.sm}`} style={{ marginTop: 8 }} onClick={() => setOpen(true)}>Edit anyway</button>
          </div>
        ) : (
          <>
            {reel && (
              <div className={s.field}><span className={s.label}>{ch.id === 'yt' ? 'Video title' : 'Hook shown on the video'}</span><input className={s.input} value={post.title || ''} onChange={e => set('title', e.target.value)} /></div>
            )}
            <div className={s.field}><span className={s.label}>Post text</span><textarea className={s.area} value={post.text || ''} onChange={e => set('text', e.target.value)} /></div>
            <div className={s.field}><span className={s.label}>Call to action</span><input className={s.input} value={post.cta || ''} onChange={e => set('cta', e.target.value)} /></div>
            <div className={s.field}><span className={s.label}>Hashtags</span><input className={s.input} value={post.tags || ''} onChange={e => set('tags', e.target.value)} /></div>
            {reel && <div className={s.field}><span className={s.label}>Duration</span><input className={s.input} value={post.duration || ''} onChange={e => set('duration', e.target.value)} /></div>}
            <div className={s.field}><span className={s.label}>Visual suggestion (used to create the image)</span>
              <textarea className={s.area} style={{ minHeight: 64 }} value={post.visual || ''} placeholder={brandVisual(post, brand)} onChange={e => set('visual', e.target.value)} /></div>
            {approved && <div className={s.banner} style={{ marginBottom: 8 }}>The customer already approved this post. Changes you save here will show on their screen.</div>}
            <div className={s.actions} style={{ alignItems: 'center' }}>
              <button type="button" className={`${s.btn} ${dirty ? s.primary : ''}`} disabled={saving || !dirty} onClick={onSaveDoc}>
                {saving ? '⏳ Saving…' : dirty ? 'Save changes' : '✓ Saved'}</button>
              <span className={s.note} style={{ color: saveError ? '#dc2626' : saving ? '#4f46e5' : dirty ? '#b45309' : justSaved ? '#059669' : undefined, fontWeight: 600 }}>
                {saveError ? 'Could not save — try again' : saving ? 'Saving your edits…' : dirty ? '● Unsaved changes' : justSaved ? 'Saved — the customer can see it now' : 'All changes saved'}</span>
              {approved && <button type="button" className={s.btn} onClick={() => setOpen(false)}>Collapse</button>}
            </div>
          </>
        )}
      </div>
      {reel ? (
      <div>
        {vid ? <AdminVideo userId={userId} src={vid} thumb={st.vthumb} /> : <div className={s.imgBox} style={{ aspectRatio: '9 / 16', maxWidth: 320 }}><span>No video yet</span></div>}
        {(!approved || open) && (
          <div className={s.imgBtns}>
            <button type="button" className={`${s.btn} ${s.sm} ${s.primary}`} disabled={!!busy} onClick={genShort}>{busy === 'short' ? 'Creating… (1–2 min)' : vid ? `↻ Create new ${reelWord(ch)}` : `🎬 Create ${reelWord(ch)} video`}</button>
            <button type="button" className={`${s.btn} ${s.sm}`} disabled={!!busy} onClick={() => fileRef.current?.click()}>{busy === 'upv' ? 'Uploading…' : `⬆ Upload ${reelWord(ch)}`}</button>
            {vid && <button type="button" className={`${s.btn} ${s.sm}`} disabled={!!busy} onClick={removeShort}>Remove</button>}
            <input ref={fileRef} type="file" accept="video/mp4,video/quicktime,video/webm,video/*" hidden onChange={e => { uploadShort(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
        )}
        <p className={s.note} style={{ margin: '8px 0 0' }}>Reels and Shorts are vertical videos (9:16, up to 3 minutes). Generated videos carry the customer's logo and contact details.</p>
        {publishBar}
      </div>
      ) : (
      <div>
        {img ? (
          <div className={s.imgFull}>
            <AdminImg userId={userId} src={img} onLoad={e => setDims(`${e.target.naturalWidth} × ${e.target.naturalHeight} px`)} />
            <button type="button" className={s.zoomBtn} onClick={() => setZoom(true)} title="View at full size">⤢ Full size</button>
          </div>
        ) : <div className={s.imgBox} style={{ aspectRatio: ch.aspect }}><span>No image yet</span></div>}
        {img && <p className={s.note} style={{ margin: '6px 0 0' }}>{dims ? `Actual size: ${dims}` : 'Loading…'}</p>}
        {img && <div className={s.imgBtns}><button type="button" className={`${s.btn} ${s.sm}`} disabled={busy === 'dl'} onClick={download}>{busy === 'dl' ? 'Preparing…' : '⬇ Download'}</button></div>}
        {zoom && (
          <div className={s.lightbox} onClick={() => setZoom(false)} role="dialog" aria-label="Full size image">
            <div className={s.lightboxIn} onClick={e => e.stopPropagation()}>
              <div className={s.actions} style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                <b style={{ color: '#fff' }}>{dims}</b>
                <span className={s.actions}>
                  <button type="button" className={`${s.btn} ${s.sm}`} onClick={download}>⬇ Download</button>
                  <button type="button" className={`${s.btn} ${s.sm}`} onClick={() => setZoom(false)}>Close ✕</button>
                </span>
              </div>
              <div className={s.lightboxImg}><AdminImg userId={userId} src={img} /></div>
            </div>
          </div>
        )}
        {(!approved || open) && (
          <div className={s.imgBtns}>
            <button type="button" className={`${s.btn} ${s.sm} ${s.primary}`} disabled={!!busy} onClick={gen}>{busy === 'gen' ? 'Creating…' : img ? '↻ Create new image' : '✨ Create image'}</button>
            <button type="button" className={`${s.btn} ${s.sm}`} disabled={!!busy} onClick={() => fileRef.current?.click()}>{busy === 'up' ? 'Uploading…' : '⬆ Upload'}</button>
            {img && <button type="button" className={`${s.btn} ${s.sm}`} disabled={!!busy} onClick={remove}>Remove</button>}
            {img && <button type="button" className={`${s.btn} ${s.sm}`} disabled={!!busy} onClick={editInCanva}>{busy === 'ce' ? 'Opening Canva…' : '🎨 Edit in Canva'}</button>}
            {img && st.cd && <button type="button" className={`${s.btn} ${s.sm} ${s.good}`} disabled={!!busy} onClick={syncCanva}>{busy === 'cs' ? 'Getting image…' : '↻ Get edited image'}</button>}
            <input ref={fileRef} type="file" accept="image/*" hidden onChange={e => { upload(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
        )}
        {(!approved || open) && needCanva && (
          <div className={s.banner} style={{ marginTop: 8 }}>
            Canva isn't connected for your admin account yet.{' '}
            <button type="button" className={`${s.btn} ${s.sm}`} disabled={busy === 'cc'} onClick={connectCanva}>Connect Canva</button>
          </div>
        )}
        {(!approved || open) && st.cd && <p className={s.note} style={{ margin: '8px 0 0' }}>Finished editing in Canva? Click “Get edited image” to update this post for you and the customer. Image changes are saved automatically.</p>}
        {publishBar}
      </div>
      )}
    </div>
  );
}

function PromptCalendar({ ws, setWs, prompt, reload }) {
  const call = useAdminCall();
  const { toast } = useApp();
  const userId = ws.user.user_id;
  const brand = ws.user.company_name || 'the company';
  const doc = ws.content.find(c => c.kind === 'social' && c.prompt === prompt);
  const [channels, setChannels] = useState(doc?.data.channels || null);
  const [channel, setChannel] = useState('fb');
  const [weekSel, setWeekSel] = useState(0);
  const [saving, setSaving] = useState(false);
  const [gen, setGen] = useState(false);
  const [conn, setConn] = useState({});
  const [base, setBase] = useState(null);                 // what is saved on the server right now
  const [justSaved, setJustSaved] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const clone = (o) => JSON.parse(JSON.stringify(o));
  useEffect(() => {
    const c = doc?.data.channels ? clone(doc.data.channels) : null;
    setChannels(c); setBase(c ? clone(c) : null);
  }, [doc?.sk, doc?.updated_at]); // eslint-disable-line
  const isDirty = (cid, i) => !!base && JSON.stringify((channels?.[cid] || [])[i] ?? null) !== JSON.stringify((base[cid] || [])[i] ?? null);
  const dirtyCount = channels && base ? CHANNELS.reduce((n, c) => n + (channels[c.id] || []).filter((_, i) => isDirty(c.id, i)).length, 0) : 0;
  useEffect(() => {
    let off = false;
    call(adminAeoApi.socialStatus(userId), { quiet: true }).then(d => { if (off || !d) return; const m = {}; (d.platforms || []).forEach(p => { m[p.platform] = p; }); setConn(m); });
    return () => { off = true; };
  }, [userId, call]);

  const setEntry = (key, entry) => setWs(w => ({ ...w, state: { ...w.state, post_state: { ...w.state.post_state, [key]: entry } } }));
  const ps = ws.state.post_state;

  const generate = async () => { setGen(true); await call(adminAeoApi.aiSocial(userId, prompt)); setGen(false); reload(); };
  const saveDoc = async (team = 'edited') => {
    setSaving(true); setSaveError(false); setJustSaved(false);
    const r = await call(adminAeoApi.saveContent(userId, { kind: 'social', prompt, sk: doc.sk, team, data: { channels } }), { quiet: true });
    setSaving(false);
    if (r) {
      setBase(clone(channels));
      setJustSaved(true); setTimeout(() => setJustSaved(false), 6000);
      toast({ type: 'success', message: 'Saved. The customer will see your changes.' });
      reload();
      return true;
    }
    setSaveError(true);
    toast({ type: 'error', message: 'Could not save your changes. Please try again.' });
    return false;
  };
  const verifyAll = async () => {
    if (!(await saveDoc('verified'))) return;
    for (const c of CHANNELS) for (let i = 0; i < (channels[c.id] || []).length; i++) {
      const r = await call(adminAeoApi.flag(userId, { section: 'post', key: postStateKey(prompt, 0, c.id, i, (channels[c.id] || [])[i]), team: 'verified' }), { quiet: true });
      if (r?.entry) setEntry(postStateKey(prompt, 0, c.id, i, (channels[c.id] || [])[i]), r.entry);
    }
  };

  if (!doc || !channels) {
    return (
      <Card>
        <div className={s.title}>“{prompt}”</div>
        <p className={s.note}>The customer has not created a social media calendar for this prompt. You can create one for them — it will appear on their Social Media Calendar page.</p>
        <button type="button" className={`${s.btn} ${s.primary}`} disabled={gen} onClick={generate}>{gen ? 'Creating the calendar…' : '✨ Create calendar (AI)'}</button>
      </Card>
    );
  }

  const ch = CHANNELS.find(c => c.id === channel);
  const posts = channels[channel] || [];
  const total = CHANNELS.reduce((n, c) => n + (channels[c.id] || []).length, 0);
  const approved = CHANNELS.reduce((n, c) => n + (channels[c.id] || []).filter((p, i) => ps[postStateKey(prompt, 0, c.id, i, p)]?.approved).length, 0);

  return (
    <Card>
      <div className={s.head}>
        <div><div className={s.title}>“{prompt}”</div>
          <span className={s.muted}>{approved} of {total} posts approved by the customer{doc.data.limited ? ' · free preview (1 post per channel)' : ''}</span></div>
        <div className={s.actions}>
          <button type="button" className={`${s.btn} ${dirtyCount ? s.primary : ''}`} disabled={saving || !dirtyCount} onClick={() => saveDoc('edited')}>
            {saving ? '⏳ Saving…' : dirtyCount ? `Save all changes (${dirtyCount})` : '✓ All changes saved'}</button>
          <button type="button" className={`${s.btn} ${s.good}`} disabled={saving} onClick={verifyAll}>✓ Mark calendar verified</button>
        </div>
      </div>
      <div className={s.tabs} style={{ margin: '12px 0' }}>
        {CHANNELS.map(c => {
          const list = channels[c.id] || [];
          const ok = list.filter((p, i) => ps[postStateKey(prompt, 0, c.id, i, p)]?.approved).length;
          const cn = conn[c.platform];
          return (
            <button key={c.id} type="button" className={`${s.tab} ${c.id === channel ? s.tabOn : ''}`} onClick={() => setChannel(c.id)}>
              <b style={{ fontSize: 13 }}>{c.name}{list.some((_, i) => isDirty(c.id, i)) && <span title="Unsaved changes" style={{ color: '#f59e0b', marginLeft: 6 }}>●</span>}</b>
              <span className={s.muted}>{ok}/{list.length} approved</span>
              <span style={{ fontSize: 11, fontWeight: 700, color: channelState(c, cn).color }}>{channelState(c, cn).label}</span>
            </button>
          );
        })}
      </div>
      {channelState(ch, conn[ch.platform]).key !== 'on' && <div className={s.banner} style={{ marginBottom: 12 }}>{ch.name} is not connected for this customer yet. You can prepare and approve posts now, and publish or schedule them once the customer connects it.</div>}
      {dirtyCount > 0 && <div className={s.banner} style={{ marginBottom: 12 }}>You have {dirtyCount} unsaved change{dirtyCount > 1 ? 's' : ''}. They are not visible to the customer until you save.</div>}
      {posts.some(x => x.week != null) && (
        <div className={s.tabs} style={{ margin: '0 0 12px' }}>
          {[0, 1, 2, 3].map(w => <button key={w} type="button" className={`${s.tab} ${weekSel === w ? s.tabOn : ''}`} onClick={() => setWeekSel(w)}><b style={{ fontSize: 13 }}>Week {w + 1}</b></button>)}
          <button type="button" className={`${s.tab} ${weekSel === 'all' ? s.tabOn : ''}`} onClick={() => setWeekSel('all')}><b style={{ fontSize: 13 }}>Whole month</b></button>
        </div>
      )}
      <div className={s.main}>
        {posts.map((p, i) => (weekSel !== 'all' && p.week != null && p.week !== weekSel) ? null : (
          <PostEditor key={`${channel}${i}`} siblings={posts} userId={userId} brand={brand} brandOk={ws.brand_complete !== false} site={ws.user.domain || ''} connState={conn[ch.platform]} prompt={prompt} ch={ch} i={i} post={p}
            st={ps[postStateKey(prompt, 0, ch.id, i, p)] || {}}
            onChange={np => setChannels(c => ({ ...c, [channel]: c[channel].map((x, j) => (j === i ? np : x)) }))}
            onFlag={setEntry} onSaveDoc={() => saveDoc('edited')} saving={saving}
            dirty={isDirty(channel, i)} justSaved={justSaved} saveError={saveError} />
        ))}
        {posts.length < 4 && !posts.some(x => x.week != null) && (
          <button type="button" className={s.btn} onClick={() => setChannels(c => ({ ...c, [channel]: [...(c[channel] || []), { text: '', cta: '', tags: '', visual: '' }] }))}>+ Add a post to {ch.name}</button>
        )}
      </div>
    </Card>
  );
}

function NewCalendar({ ws, userId, has, onCreated }) {
  const call = useAdminCall();
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const kws = (ws.state && ws.state.calendar_keywords) || [];
  const create = async () => {
    if (has && !window.confirm('Rebuild the calendar? This replaces the current posts, including your edits.')) return;
    setBusy(true);
    const r = await call(adminAeoApi.aiSocial(userId, CALENDAR_PROMPT));
    setBusy(false);
    if (r) { toast({ type: 'success', message: 'Calendar created. The customer can see it now.' }); onCreated(CALENDAR_PROMPT); }
  };
  return (
    <Card>
      <div className={s.title}>{has ? 'Rebuild the calendar from keywords' : 'Create the calendar from keywords'}</div>
      <p className={s.note}>We write a month of posters and reels for every channel: the posters and reels the customer's plan includes each week (Starter 3 posters a week + 2 reels a month, Growth 5 posters + 2 reels a week, Scale 7 posters + 3 reels a week; YouTube: the reels). It is built around the keywords this customer chose{kws.length ? '' : '. They have not chosen any, so we use the top 10 from their website'}. It appears on the customer's Social Media Calendar page.</p>
      {kws.length > 0 && <div className={s.chips}>{kws.map(k => <span key={k} className={s.chip}>{k}</span>)}</div>}
      <div className={s.actions}><button type="button" className={`${s.btn} ${s.primary}`} disabled={busy} onClick={create}>{busy ? 'Creating the calendar…' : has ? '↻ Rebuild calendar' : '✨ Create calendar'}</button></div>
    </Card>
  );
}

export function AdminAeoCalendarPage({ selectedUser, onSelectUser }) {
  const { ws, setWs, loading, reload } = useWorkspace(selectedUser);
  const [tick, setTick] = useState(0);
  const active = CALENDAR_PROMPT;
  const [view, setView] = useState('customer');
  const pick = (v) => { setView(v); if (v === 'team') { reload(); setTick(t => t + 1); } };
  const has = !!ws && ws.content.some(c => c.kind === 'social' && c.prompt === CALENDAR_PROMPT);
  return (
    <div>
      <SectionHeader title="Social Media Calendar" subtitle="Edit a customer's posts, create images, and see what they approved. Changes appear on the customer's screen." />
      <div className={s.layout}>
        <CustomerList selectedUser={selectedUser} onSelectUser={onSelectUser} refreshKey={tick} />
        <div className={s.main}>
          {!selectedUser && <Empty icon="📅" title="Choose a customer" body="Pick a customer to see their social media calendar." />}
          {selectedUser && (loading || !ws) && <SkeletonCard rows={4} />}
          {ws && (
            <>
              <UserHeader ws={ws} />
              <ViewTabs value={view} onChange={pick} />
              {view === 'customer' && <CustomerView ws={ws}><CalendarAeoPage /></CustomerView>}
              {view === 'team' && <>
              {ws.brand_complete === false && <div className={s.banner}>This customer has not added their <b>logo and contact phone number</b> yet (Company Profile / Social Media Calendar → Brand kit). Images and Shorts can't be created until they do, because both are printed on every one.</div>}
              <NewCalendar ws={ws} userId={ws.user.user_id} has={has} onCreated={() => { reload(); setTick(t => t + 1); }} />
              {has && <PromptCalendar key={active} ws={ws} setWs={setWs} prompt={active} reload={() => { reload(); setTick(t => t + 1); }} />}
              </>}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
