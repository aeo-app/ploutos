// Exports one month of the social media calendar as a PDF: every poster, reel (cover picture + link),
// caption, hashtags, scheduled date and posting time. Pages are drawn in the browser with html2canvas so
// any language and emoji in a caption render correctly, then packed onto A4 pages with jsPDF.
import { aeoApi } from '../api/aeoApi';

const PAGE_W = 794;            // CSS px of an A4 page at 96 dpi
const MARGIN = 36;
const CONTENT_W = PAGE_W - MARGIN * 2;

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const lines = (s) => esc(s).replace(/\n/g, '<br>');
const FONT = "-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,'Noto Sans','Noto Color Emoji',sans-serif";

/** The picture as a data: URL (fetched through our API so the bucket's CORS settings never block it). '' when unavailable. */
async function toDataUrl(src) {
  if (!src) return '';
  if (src.startsWith('data:')) return src;
  let blob = null;
  try { blob = await aeoApi.downloadBlob(src); } catch (_) { blob = null; }
  if (!blob) { try { const r = await fetch(src); if (r.ok) blob = await r.blob(); } catch (_) { blob = null; } }
  if (!blob || !/^image\//.test(blob.type || 'image/png')) return '';
  return new Promise(res => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => res(''); fr.readAsDataURL(blob); });
}

const wrap = (inner, extra = '') => `<div style="box-sizing:border-box;width:${CONTENT_W}px;font-family:${FONT};color:#0f172a;${extra}">${inner}</div>`;

function headerHtml({ company, range, count }) {
  return wrap(`
    <div style="border-bottom:3px solid #6d28d9;padding-bottom:12px;margin-bottom:6px">
      <div style="font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:#6d28d9;font-weight:700">Social media calendar</div>
      <div style="font-size:26px;font-weight:800;margin-top:4px">${esc(company)}</div>
      <div style="font-size:14px;color:#475569;margin-top:2px">${esc(range)} · ${count} scheduled ${count === 1 ? 'post' : 'posts'} · all times in your local time zone</div>
    </div>`);
}
function reportHtml(r) {
  const th = (h) => `<th style="text-align:left;padding:6px 8px;border-bottom:1px solid #cbd5e1;font-size:11.5px;color:#475569">${h}</th>`;
  const td = (v, b) => `<td style="padding:6px 8px;font-size:12.5px;${b ? 'font-weight:700;' : ''}">${esc(v)}</td>`;
  const row = (name, o, b) => `<tr style="${b ? 'border-top:2px solid #cbd5e1;' : ''}">${td(name, true)}${[o.planned, o.posters, o.reels, o.published, o.scheduled, o.notPosted, o.notCreated].map(v => td(v, b)).join('')}</tr>`;
  return wrap(`<div style="border:1px solid #e2e8f0;border-radius:10px;padding:12px 14px;margin:6px 0">
    <div style="font-weight:800;font-size:14px;margin-bottom:6px">Month report</div>
    <table style="width:100%;border-collapse:collapse"><thead><tr>${['Platform', 'Planned', 'Posters', 'Reels', 'Posted', 'Scheduled', 'Not posted', 'Not created'].map(th).join('')}</tr></thead>
    <tbody>${r.rows.map(x => row(x.name, x)).join('')}${row('Total', r.total, true)}</tbody></table>
    <div style="font-size:10.5px;color:#64748b;margin-top:6px">Posted = published. Not posted = neither published nor scheduled. Not created = no poster or reel made yet.</div></div>`);
}
const weekHtml = (label, range) => wrap(`<div style="background:#f5f3ff;border-left:4px solid #6d28d9;padding:8px 12px;font-weight:700;font-size:15px;border-radius:4px">${esc(label)} <span style="font-weight:500;color:#475569;font-size:13px">· ${esc(range)}</span></div>`);

function entryHtml(e, media) {
  const chips = e.platforms.map(p => `<span style="display:inline-block;background:#eef2ff;color:#3730a3;border-radius:999px;padding:2px 9px;font-size:11px;font-weight:600;margin:0 4px 4px 0">${esc(p)}</span>`).join('');
  const kind = e.reel ? 'Reel' : 'Poster';
  const picture = media
    ? `<div style="position:relative;width:200px"><img src="${media}" style="display:block;width:200px;max-height:260px;object-fit:contain;border-radius:8px;border:1px solid #e2e8f0;background:#f8fafc"/>${e.reel ? '<div style="position:absolute;left:8px;bottom:8px;background:rgba(15,23,42,.8);color:#fff;font-size:11px;font-weight:700;border-radius:4px;padding:2px 7px">▶ REEL</div>' : ''}</div>`
    : `<div style="width:200px;height:130px;border:1px dashed #cbd5e1;border-radius:8px;display:flex;align-items:center;justify-content:center;text-align:center;color:#64748b;font-size:12px;padding:10px;box-sizing:border-box">${e.reel ? (e.mediaUrl ? 'Reel created — cover picture not available' : 'Reel not created yet') : (e.mediaUrl ? 'Poster could not be loaded' : 'Poster not created yet')}</div>`;
  const ps = (e.platformStatus || []).map(s => `<div style="display:flex;gap:6px;align-items:flex-start;margin-top:4px;font-size:11px;line-height:1.35"><span style="flex:0 0 auto;font-weight:800;color:${s.posted ? '#047857' : '#b45309'}">${s.posted ? '✔' : '✘'}</span><span><b>${esc(s.name)}</b>: <span style="color:${s.posted ? '#047857' : '#b45309'}">${esc(s.label)}</span></span></div>`).join('');
  const status = ps ? `<div style="margin-top:8px;width:200px;border-top:1px solid #e2e8f0;padding-top:4px">${ps}</div>` : '';
  const link = e.reel && e.mediaUrl ? `<div style="margin-top:6px;font-size:10.5px;color:#1d4ed8;word-break:break-all;width:200px">Watch: ${esc(e.mediaUrl)}</div>` : '';
  const captions = e.captions.map(c => `
    <div style="margin-bottom:8px">
      ${e.captions.length > 1 ? `<div style="font-size:11px;font-weight:700;color:#3730a3;margin-bottom:2px">${esc(c.platform)}</div>` : ''}
      <div style="font-size:12.5px;line-height:1.5;white-space:normal">${lines(c.text)}</div>
      ${c.tags ? `<div style="font-size:12px;color:#1d4ed8;margin-top:3px;line-height:1.45">${esc(c.tags)}</div>` : ''}
    </div>`).join('');
  return wrap(`
    <div style="border:1px solid #e2e8f0;border-radius:10px;padding:14px;background:#fff">
      <div style="display:flex;justify-content:space-between;gap:12px;align-items:flex-start;margin-bottom:10px">
        <div>
          <div style="font-size:15px;font-weight:800">${esc(e.dateLabel)} <span style="color:#6d28d9">· ${esc(e.timeLabel)}</span></div>
          <div style="font-size:11.5px;color:#475569;margin-top:2px">${esc(kind)} · ${esc(e.status)}${e.timeNote ? ` · ${esc(e.timeNote)}` : ''}</div>
        </div>
        <div style="text-align:right">${chips}</div>
      </div>
      <div style="display:flex;gap:16px;align-items:flex-start">
        <div style="flex:0 0 200px">${picture}${link}${status}</div>
        <div style="flex:1;min-width:0">
          ${e.heading ? `<div style="font-size:14px;font-weight:700;margin-bottom:6px">${esc(e.heading)}</div>` : ''}
          ${captions}
        </div>
      </div>
    </div>`);
}

async function render(html, h2c) {
  const host = document.createElement('div');
  host.style.cssText = `position:fixed;left:-10000px;top:0;width:${CONTENT_W}px;background:#fff`;
  host.innerHTML = html;
  document.body.appendChild(host);
  try {
    const imgs = [...host.querySelectorAll('img')];
    await Promise.all(imgs.map(i => (i.complete ? null : new Promise(r => { i.onload = r; i.onerror = r; }))));
    return await h2c(host.firstElementChild || host, { scale: 2, backgroundColor: '#ffffff', useCORS: true, logging: false });
  } finally { host.remove(); }
}

/**
 * entries: [{ week (1-4), weekRange, dateLabel, timeLabel, timeNote, status, reel, platforms[], heading,
 *             captions: [{ platform, text, tags }], mediaUrl (poster image or reel video), thumbUrl (picture to draw) }]
 */
export async function exportCalendarPdf({ company, range, report, entries, fileName, onProgress }) {
  const [{ default: html2canvas }, { jsPDF }] = await Promise.all([import('html2canvas'), import('jspdf')]);
  const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
  const pw = pdf.internal.pageSize.getWidth(), ph = pdf.internal.pageSize.getHeight();
  const k = (pw - 2 * (MARGIN * 0.75)) / CONTENT_W;     // px -> pt so the content fits the page width
  const left = MARGIN * 0.75, bottom = ph - MARGIN * 0.75;
  let y = left, first = true;
  const place = (canvas, isHeading) => {
    const h = (canvas.height / 2) * k;
    if (!first && y + h + (isHeading ? 120 : 0) > bottom) { pdf.addPage(); y = left; }
    // A block taller than a page is scaled down to fit (never happens for normal captions).
    const fit = h > bottom - left ? (bottom - left) / h : 1;
    pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', left, y, (canvas.width / 2) * k * fit, h * fit);
    y += h * fit + 8; first = false;
  };
  place(await render(headerHtml({ company, range, count: entries.length }), html2canvas));
  if (report && report.rows && report.rows.length) place(await render(reportHtml(report), html2canvas));
  let lastWeek = 0;
  for (let n = 0; n < entries.length; n++) {
    const e = entries[n];
    if (e.week !== lastWeek) { lastWeek = e.week; place(await render(weekHtml(`Week ${e.week}`, e.weekRange), html2canvas), true); }
    const media = await toDataUrl(e.thumbUrl);
    place(await render(entryHtml(e, media), html2canvas));
    if (onProgress) onProgress(n + 1, entries.length);
  }
  const total = pdf.getNumberOfPages();
  pdf.setFontSize(8); pdf.setTextColor(120);
  for (let i = 1; i <= total; i++) { pdf.setPage(i); pdf.text(`${company} · Social media calendar · Page ${i} of ${total}`, pw / 2, ph - 14, { align: 'center' }); }
  pdf.save(fileName);
  return total;
}
