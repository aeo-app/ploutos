// Exports one month of the social media calendar as a Word document (.docx): a month report, then every post
// with its poster / reel cover, per-platform posted status, caption, hashtags, scheduled date and posting time.
import {
  Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType, BorderStyle,
  AlignmentType, ShadingType, ExternalHyperlink, Footer, PageNumber, TableLayoutType,
} from 'docx';

const PURPLE = '6D28D9', GREEN = '047857', AMBER = 'B45309', GREY = '475569', BLUE = '1D4ED8';
const PAGE_W = 11906, MARGIN = 1000, CONTENT_W = PAGE_W - 2 * MARGIN;   // A4 in DXA
const LEFT_W = 3500, RIGHT_W = CONTENT_W - LEFT_W;
const IMG_MAX_W = 220, IMG_MAX_H = 300;                                  // px

const NONE = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const NO_BORDERS = { top: NONE, bottom: NONE, left: NONE, right: NONE };
const LINE = { style: BorderStyle.SINGLE, size: 4, color: 'CBD5E1' };
const BOX = { top: LINE, bottom: LINE, left: LINE, right: LINE };

const run = (text, o = {}) => new TextRun({ text: String(text == null ? '' : text), font: 'Calibri', ...o });
const para = (children, o = {}) => new Paragraph({ children: Array.isArray(children) ? children : [children], ...o });

/* ── Pictures ─────────────────────────────────────────────────────────────────────────────────────────────────── */
const sniff = (u8) => {
  const s = (i, str) => str.split('').every((c, k) => u8[i + k] === c.charCodeAt(0));
  if (u8[0] === 0x89 && s(1, 'PNG')) return 'image/png';
  if (u8[0] === 0xff && u8[1] === 0xd8) return 'image/jpeg';
  if (s(0, 'GIF8')) return 'image/gif';
  if (s(0, 'RIFF') && s(8, 'WEBP')) return 'image/webp';
  if (u8.length > 12 && s(4, 'ftyp')) return /avif|avis/.test(String.fromCharCode(...u8.slice(8, 12))) ? 'image/avif' : 'video/mp4';
  if (s(0, '<svg') || s(0, '<?xml')) return 'image/svg+xml';
  return '';
};

const loadImage = (url) => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('decode')); i.src = url; });

/** Any image blob -> { data: Uint8Array (PNG/JPEG), w, h } that Word accepts. Throws when the blob is not a picture. */
async function normalise(blob) {
  const head = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
  const kind = sniff(head) || (blob.type || '');
  if (kind.startsWith('video/')) return frameOf(blob);
  if (!kind.startsWith('image/') && !(blob.type || '').startsWith('image/')) throw new Error('not an image');
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    return draw(img, img.naturalWidth || img.width, img.naturalHeight || img.height);
  } finally { URL.revokeObjectURL(url); }
}
async function draw(el, w, h) {
  if (!w || !h) throw new Error('empty');
  const k = Math.min(1, 1400 / Math.max(w, h));                              // keeps the file small
  const c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(el, 0, 0, c.width, c.height);
  const out = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
  if (!out) throw new Error('encode');
  return { data: new Uint8Array(await out.arrayBuffer()), w: c.width, h: c.height };
}
/** A reel without a cover picture: use a frame from the video itself. */
async function frameOf(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const v = document.createElement('video'); v.muted = true; v.preload = 'auto'; v.playsInline = true; v.src = url;
    await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('video')); setTimeout(() => rej(new Error('video timeout')), 15000); });
    try { v.currentTime = Math.min(1, (v.duration || 1) / 2); await new Promise(r => { v.onseeked = r; setTimeout(r, 3000); }); } catch (_) { /* first frame */ }
    return await draw(v, v.videoWidth, v.videoHeight);
  } finally { URL.revokeObjectURL(url); }
}

/** Tries every route to the picture until one gives real image bytes. `routes` come from the page (own bucket, signed link,
 *  server-side fetch); the browser's own fetch and an <img> load are the last resorts. */
async function getPicture(src, routes) {
  if (!src) return null;
  const attempts = [
    ...(src.startsWith('data:') ? [async () => (await fetch(src)).blob()] : []),
    ...routes.map(r => () => r(src)),
    async () => { const r = await fetch(src, { mode: 'cors' }); if (!r.ok) throw new Error('http'); return r.blob(); },
    async () => { const img = new Image(); img.crossOrigin = 'anonymous'; await new Promise((ok, no) => { img.onload = ok; img.onerror = no; img.src = src; }); return { __img: img }; },
  ];
  for (const f of attempts) {
    for (let tries = 0; tries < 2; tries++) {                              // one retry for a flaky connection
      try {
        const got = await f();
        if (!got) break;
        if (got.__img) return await draw(got.__img, got.__img.naturalWidth, got.__img.naturalHeight);
        return await normalise(got);
      } catch (_) { /* try again / next route */ }
    }
  }
  return null;
}

async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

/* ── Document pieces ──────────────────────────────────────────────────────────────────────────────────────────── */
const cell = (children, w, o = {}) => new TableCell({ children, width: { size: w, type: WidthType.DXA }, borders: NO_BORDERS, margins: { top: 60, bottom: 60, left: 100, right: 100 }, ...o });
const bold = (t, color) => run(t, { bold: true, color });

function reportTable(r) {
  const heads = ['Platform', 'Planned', 'Posters', 'Reels', 'Posted', 'Scheduled', 'Not posted', 'Not created'];
  const w0 = 1900, w = Math.floor((CONTENT_W - w0) / 7), widths = [w0, ...Array(7).fill(w)];
  const mk = (vals, o = {}) => new TableRow({ cantSplit: true, children: vals.map((v, i) => new TableCell({
    width: { size: widths[i], type: WidthType.DXA }, borders: BOX, margins: { top: 50, bottom: 50, left: 90, right: 90 }, shading: o.fill ? { type: ShadingType.CLEAR, fill: o.fill, color: 'auto' } : undefined,
    children: [para(run(v, { bold: !!o.bold || i === 0, size: 20, color: o.color }), { alignment: i === 0 ? AlignmentType.LEFT : AlignmentType.CENTER })],
  })) });
  const num = (x) => [x.planned, x.posters, x.reels, x.published, x.scheduled, x.notPosted, x.notCreated].map(String);
  return new Table({
    width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED,
    rows: [mk(heads, { bold: true, fill: 'F5F3FF' }), ...r.rows.map(x => mk([x.name, ...num(x)])), mk(['Total', ...num(r.total)], { bold: true, fill: 'F8FAFC' })],
  });
}

function entryBlock(e, pic) {
  const left = [];
  if (pic) {
    const k = Math.min(IMG_MAX_W / pic.w, IMG_MAX_H / pic.h, 1);
    left.push(para(new ImageRun({ data: pic.data, type: 'jpg', transformation: { width: Math.max(20, Math.round(pic.w * k)), height: Math.max(20, Math.round(pic.h * k)) } }), { spacing: { after: 60 } }));
  } else {
    left.push(para(run(e.reel ? (e.mediaUrl ? 'Reel created — cover picture could not be loaded' : 'Reel not created yet') : (e.mediaUrl ? 'Poster could not be loaded' : 'Poster not created yet'), { italics: true, color: GREY, size: 20 }), { spacing: { after: 60 } }));
  }
  if (e.reel && e.mediaUrl) left.push(para([run('Watch the reel: ', { size: 18, color: GREY }), new ExternalHyperlink({ link: e.mediaUrl, children: [run('open video', { size: 18, color: BLUE, underline: {} })] })], { spacing: { after: 60 } }));
  (e.platformStatus || []).forEach(s => left.push(para([run(s.posted ? '✔ ' : '✘ ', { bold: true, color: s.posted ? GREEN : AMBER, size: 19 }), bold(`${s.name}: `), run(s.label, { color: s.posted ? GREEN : AMBER, size: 19 })], { spacing: { after: 30 } })));

  const right = [];
  if (e.heading) right.push(para(run(e.heading, { bold: true, size: 24 }), { spacing: { after: 80 } }));
  e.captions.forEach(c => {
    if (e.captions.length > 1) right.push(para(run(c.platform, { bold: true, color: '3730A3', size: 20 }), { spacing: { before: 60, after: 20 } }));
    String(c.text || '').split('\n').forEach(line => right.push(para(run(line, { size: 21 }), { spacing: { after: line ? 40 : 0 } })));
    if (c.tags) right.push(para(run(c.tags, { color: BLUE, size: 20 }), { spacing: { after: 80 } }));
  });

  return [
    para([run(`${e.dateLabel}`, { bold: true, size: 26 }), run(`  ·  ${e.timeLabel}`, { bold: true, size: 26, color: PURPLE })], { keepNext: true, spacing: { before: 240, after: 20 }, border: { top: LINE } }),
    para(run(`${e.reel ? 'Reel' : 'Poster'}  ·  ${e.status}${e.timeNote ? `  ·  ${e.timeNote}` : ''}  ·  ${e.platforms.join(', ')}`, { color: GREY, size: 19 }), { keepNext: true, spacing: { after: 80 } }),
    new Table({ width: { size: CONTENT_W, type: WidthType.DXA }, columnWidths: [LEFT_W, RIGHT_W], layout: TableLayoutType.FIXED, borders: { ...NO_BORDERS, insideHorizontal: NONE, insideVertical: NONE },
      rows: [new TableRow({ children: [cell(left, LEFT_W), cell(right, RIGHT_W)] })] }),
  ];
}

/**
 * entries: [{ week (1-4), weekRange, dateLabel, timeLabel, timeNote, status, reel, platforms[], heading, platformStatus[{name,posted,label}],
 *             captions[{platform,text,tags}], mediaUrl, thumbUrl }]
 * routes: functions (url) => Promise<Blob> to try, in order, before the browser's own fetch.
 * Returns { pages: n/a, missing: number of pictures that could not be loaded }.
 */
export async function exportCalendarDocx({ company, range, report, entries, routes = [], fileName, onProgress }) {
  let done = 0, missing = 0;
  const pics = await pool(entries, 4, async (e) => {
    let pic = await getPicture(e.thumbUrl, routes);
    if (!pic && e.reel && e.mediaUrl) pic = await getPicture(e.mediaUrl, routes);            // no cover: try a frame of the video
    if (!pic && e.thumbUrl) missing += 1;
    if (onProgress) onProgress(++done, entries.length);
    return pic;
  });

  const kids = [
    para(run('SOCIAL MEDIA CALENDAR', { bold: true, color: PURPLE, size: 20 })),
    para(run(company, { bold: true, size: 48 }), { spacing: { after: 40 } }),
    para(run(`${range}  ·  ${entries.length} ${entries.length === 1 ? 'post' : 'posts'}  ·  times are in your local time zone`, { color: GREY, size: 22 }), { spacing: { after: 200 }, border: { bottom: { style: BorderStyle.SINGLE, size: 18, color: PURPLE, space: 6 } } }),
  ];
  if (report && report.rows && report.rows.length) {
    kids.push(para(run('Month report', { bold: true, size: 30 }), { spacing: { before: 120, after: 100 }, keepNext: true }), reportTable(report),
      para(run('Posted = published. Not posted = neither published nor scheduled. Not created = no poster or reel made yet. Each platform counts separately.', { color: GREY, size: 17, italics: true }), { spacing: { before: 60, after: 120 } }));
  }
  let lastWeek = 0;
  entries.forEach((e, i) => {
    if (e.week !== lastWeek) {
      lastWeek = e.week;
      kids.push(para([run(`Week ${e.week}`, { bold: true, size: 30, color: PURPLE }), run(`   ${e.weekRange}`, { color: GREY, size: 22 })], { pageBreakBefore: e.week > 1, keepNext: true, spacing: { before: 200, after: 60 }, shading: { type: ShadingType.CLEAR, fill: 'F5F3FF', color: 'auto' } }));
    }
    kids.push(...entryBlock(e, pics[i]));
  });

  const doc = new Document({
    creator: company, title: `${company} — social media calendar`,
    styles: { default: { document: { run: { font: 'Calibri', size: 21 } } } },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: 16838 }, margin: { top: 900, bottom: 900, left: MARGIN, right: MARGIN } } },
      footers: { default: new Footer({ children: [para([run(`${company} · Social media calendar · Page `, { size: 16, color: '94A3B8' }), new TextRun({ children: [PageNumber.CURRENT], size: 16, color: '94A3B8', font: 'Calibri' })], { alignment: AlignmentType.CENTER })] }) },
      children: kids,
    }],
  });
  const blob = await Packer.toBlob(doc);
  const a = document.createElement('a'); const href = URL.createObjectURL(blob);
  a.href = href; a.download = fileName; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 5000);
  return { missing };
}
