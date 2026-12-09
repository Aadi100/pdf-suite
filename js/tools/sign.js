// Sign: draw / type / upload a signature, place it on pages, drag & resize,
// then map display coordinates into PDF user space (rotation + crop box aware).
import { getPDFLib, openPdfLib, openPdfjs } from '../lib.js';
import {
  $, el, readPdfFile, runJob, setStatus, setProgress, downloadBytes, sanitizeFilename,
  baseName, pageGeometry, MAX_IMAGE_BYTES, isPng, isJpeg, formatBytes, clamp, yieldToUI,
} from '../utils.js';
import { setupDropZone, setDropZoneLabel, setupTabs } from '../ui.js';
import { PageStage } from '../stage.js';

const FONTS = [
  { id: 'script', name: 'Script', css: '"Segoe Script", "Brush Script MT", "Snell Roundhand", "Lucida Handwriting", cursive', weight: '400', style: 'normal' },
  { id: 'brush', name: 'Brush', css: '"Brush Script MT", "Brush Script Std", "Segoe Script", cursive', weight: '400', style: 'italic' },
  { id: 'hand', name: 'Handwriting', css: '"Lucida Handwriting", "Apple Chancery", "Segoe Print", cursive', weight: '400', style: 'normal' },
  { id: 'print', name: 'Print', css: '"Segoe Print", "Bradley Hand", "Comic Sans MS", cursive', weight: '400', style: 'normal' },
  { id: 'formal', name: 'Formal', css: 'Georgia, "Times New Roman", Times, serif', weight: '400', style: 'italic' },
];

export function initSign() {
  const zone = $('#panel-sign .dropzone');
  const work = $('#sign-work');
  const runBtn = $('#sig-run');
  const countLabel = $('#sig-count');
  let srcBytes = null;
  let fileName = '';
  let source = 'draw';

  const stage = new PageStage($('#sign-stage'), $('#sign-pager'), {
    label: 'Page preview with placed signatures',
    onChange: (items) => {
      runBtn.disabled = items.length === 0;
      countLabel.textContent = items.length ? `${items.length} signature(s) placed` : 'No signatures placed';
    },
  });

  setupTabs($('#sig-tabs'), { onChange: (tab) => { source = tab.id.replace('sigtab-', ''); } });

  setupDropZone(zone, ([file]) => runJob('Loading PDF', async () => {
    const bytes = await readPdfFile(file);
    await openPdfLib(bytes);
    const jsDoc = await openPdfjs(bytes);
    srcBytes = bytes;
    fileName = file.name;
    work.hidden = false;
    setDropZoneLabel(zone, file.name);
    await stage.setDocument(jsDoc);
    stage.changed();
    setStatus(`Loaded "${file.name}". Create your signature, then place it.`, 'success');
  }));

  // ---------- draw pad ----------
  const pad = $('#sig-pad');
  const pctx = pad.getContext('2d');
  let drawing = false;
  let last = null;
  let hasInk = false;
  function padPoint(e) {
    const r = pad.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * pad.width, y: ((e.clientY - r.top) / r.height) * pad.height, p: e.pressure || 0.5 };
  }
  pad.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    drawing = true;
    pad.setPointerCapture(e.pointerId);
    last = padPoint(e);
    pctx.beginPath();
    pctx.arc(last.x, last.y, Number($('#sig-width').value) / 2, 0, Math.PI * 2);
    pctx.fillStyle = $('#sig-ink').value;
    pctx.fill();
    hasInk = true;
  });
  pad.addEventListener('pointermove', (e) => {
    if (!drawing) return;
    const pt = padPoint(e);
    const base = Number($('#sig-width').value);
    pctx.strokeStyle = $('#sig-ink').value;
    pctx.lineCap = 'round';
    pctx.lineJoin = 'round';
    pctx.lineWidth = e.pointerType === 'pen' ? base * (0.5 + pt.p) : base;
    pctx.beginPath();
    pctx.moveTo(last.x, last.y);
    const mid = { x: (last.x + pt.x) / 2, y: (last.y + pt.y) / 2 };
    pctx.quadraticCurveTo(last.x, last.y, mid.x, mid.y);
    pctx.lineTo(pt.x, pt.y);
    pctx.stroke();
    last = pt;
  });
  const stop = () => { drawing = false; };
  pad.addEventListener('pointerup', stop);
  pad.addEventListener('pointercancel', stop);
  $('#sig-clear').addEventListener('click', () => { pctx.clearRect(0, 0, pad.width, pad.height); hasInk = false; });

  // ---------- typed ----------
  const fontBox = $('#sig-fonts');
  const sigText = $('#sig-text');
  for (const [i, f] of FONTS.entries()) {
    const sample = el('span', { class: 'font-sample', text: 'Your Name' });
    sample.style.fontFamily = f.css;
    sample.style.fontStyle = f.style;
    sample.style.fontSize = '1.5rem';
    const input = el('input', { type: 'radio', name: 'sig-font', value: f.id, checked: i === 0, 'aria-label': `${f.name} style` });
    fontBox.append(el('label', {}, input, sample));
  }
  sigText.addEventListener('input', () => {
    const t = sigText.value.trim() || 'Your Name';
    fontBox.querySelectorAll('.font-sample').forEach((s) => { s.textContent = t; });
  });

  function renderTyped() {
    const text = sigText.value.trim();
    if (!text) throw new Error('Type your name first.');
    const f = FONTS.find((x) => x.id === (fontBox.querySelector('input:checked')?.value)) || FONTS[0];
    const size = 120;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d');
    const font = `${f.style} ${f.weight} ${size}px ${f.css}`;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width + size);
    c.width = Math.min(w, 4000);
    c.height = Math.ceil(size * 1.8);
    ctx.font = font;
    ctx.fillStyle = $('#sig-type-ink').value;
    ctx.textBaseline = 'middle';
    ctx.fillText(text, size / 2, c.height / 2);
    return c;
  }

  // ---------- upload ----------
  const upInput = $('#sig-upload');
  const upPreview = $('#sig-upload-preview');
  let uploaded = null; // canvas
  async function loadUpload() {
    const file = upInput.files[0];
    if (!file) return;
    try {
      if (!['image/png', 'image/jpeg'].includes(file.type)) throw new Error('Signature image must be PNG or JPEG.');
      if (file.size > MAX_IMAGE_BYTES) throw new Error(`Image is ${formatBytes(file.size)}; the limit is ${formatBytes(MAX_IMAGE_BYTES)}.`);
      const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      if (!isPng(head) && !isJpeg(head)) throw new Error('The file content is not a valid PNG or JPEG image.');
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * scale));
      c.height = Math.max(1, Math.round(bmp.height * scale));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      bmp.close();
      if ($('#sig-knockout').checked) knockoutWhite(ctx, c.width, c.height);
      uploaded = c;
      const pctx2 = upPreview.getContext('2d');
      pctx2.clearRect(0, 0, upPreview.width, upPreview.height);
      const s = Math.min(upPreview.width / c.width, upPreview.height / c.height);
      pctx2.drawImage(c, (upPreview.width - c.width * s) / 2, (upPreview.height - c.height * s) / 2, c.width * s, c.height * s);
      setStatus('Signature image loaded.');
    } catch (err) {
      uploaded = null;
      upInput.value = '';
      setStatus(err.message || 'Could not read that image.', 'error');
    }
  }
  upInput.addEventListener('change', loadUpload);
  $('#sig-knockout').addEventListener('change', loadUpload);

  function knockoutWhite(ctx, w, h) {
    const data = ctx.getImageData(0, 0, w, h);
    const px = data.data;
    for (let i = 0; i < px.length; i += 4) {
      const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      if (lum > 235) px[i + 3] = 0;
      else if (lum > 200) px[i + 3] = Math.round(px[i + 3] * (235 - lum) / 35);
    }
    ctx.putImageData(data, 0, 0);
  }

  /** Crop to non-transparent pixels, with a small margin. */
  function trim(canvas) {
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const { width: w, height: h } = canvas;
    const px = ctx.getImageData(0, 0, w, h).data;
    let x0 = w; let y0 = h; let x1 = -1; let y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (px[(y * w + x) * 4 + 3] > 8) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return null;
    const m = 6;
    x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m);
    x1 = Math.min(w - 1, x1 + m); y1 = Math.min(h - 1, y1 + m);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  async function currentSignature() {
    let canvas;
    if (source === 'draw') {
      if (!hasInk) throw new Error('Draw your signature in the pad first.');
      canvas = pad;
    } else if (source === 'type') {
      canvas = renderTyped();
    } else {
      if (!uploaded) throw new Error('Upload a signature image first.');
      canvas = uploaded;
    }
    const trimmed = trim(canvas);
    if (!trimmed) throw new Error('The signature is empty.');
    const blob = await new Promise((r) => trimmed.toBlob(r, 'image/png'));
    if (!blob) throw new Error('Could not encode the signature image.');
    return { bytes: new Uint8Array(await blob.arrayBuffer()), blob, w: trimmed.width, h: trimmed.height };
  }

  function formatDate(fmt) {
    const d = new Date();
    const dd = String(d.getDate()).padStart(2, '0');
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const yyyy = d.getFullYear();
    switch (fmt) {
      case 'long': return `${d.getDate()} ${d.toLocaleString('en-GB', { month: 'long' })} ${yyyy}`;
      case 'us': return `${mm}/${dd}/${yyyy}`;
      case 'eu': return `${dd}/${mm}/${yyyy}`;
      default: return `${yyyy}-${mm}-${dd}`;
    }
  }
  // Show real example dates in the format picker.
  {
    const sel = $('#sig-date-format');
    for (const opt of sel.options) opt.textContent = formatDate(opt.value);
  }

  const dateSize = (it) => clamp(it.h * 0.22, 7, 14);

  $('#sig-place').addEventListener('click', async () => {
    if (!stage.doc) { setStatus('Load a PDF first.', 'error'); return; }
    try {
      const sig = await currentSignature();
      const url = URL.createObjectURL(sig.blob);
      const { width: pw, height: ph } = await stage.pageSize(stage.page);
      let w = Math.min(180, pw * 0.4);
      let h = w * (sig.h / sig.w);
      if (h > ph * 0.3) { h = ph * 0.3; w = h * (sig.w / sig.h); }
      const date = $('#sig-date').checked ? formatDate($('#sig-date-format').value) : null;
      stage.addItem({
        page: stage.page, kind: 'sig', label: 'Signature', lockAspect: true, minW: 20, minH: 8,
        x: (pw - w) / 2, y: Math.min(ph - h - 20, ph * 0.7), w, h,
        bytes: sig.bytes, date, url,
        render(node, scale) {
          const img = el('img', { src: url, alt: '' });
          node.append(img);
          if (this.date) {
            const d = el('span', { class: 'date', text: this.date });
            d.style.fontSize = `${dateSize(this) * scale}px`;
            node.append(d);
          }
        },
        onRemove() { URL.revokeObjectURL(url); },
      });
      setStatus('Signature placed. Drag to move, use the corner handle to resize.');
    } catch (err) {
      setStatus(err.message, 'error');
    }
  });

  runBtn.addEventListener('click', () => runJob('Signing', async () => {
    const { degrees, StandardFonts, rgb } = getPDFLib();
    const doc = await openPdfLib(srcBytes);
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const items = stage.allItems();
    const cache = new Map();
    for (const [k, it] of items.entries()) {
      setProgress(k / items.length, `Signature ${k + 1}/${items.length}`);
      let img = cache.get(it.bytes);
      if (!img) { img = await doc.embedPng(it.bytes); cache.set(it.bytes, img); }
      const page = doc.getPage(it.page - 1);
      const geo = pageGeometry(page);
      // Anchor = visual bottom-left corner; rotate by the page rotation so the
      // image appears upright in viewers.
      const a = geo.toPdf(it.x, it.y + it.h);
      page.drawImage(img, { x: a.x, y: a.y, width: it.w, height: it.h, rotate: degrees(geo.rot) });
      if (it.date) {
        const size = dateSize(it);
        const b = geo.toPdf(it.x, it.y + it.h + size);
        page.drawText(it.date, { x: b.x, y: b.y, size, font, color: rgb(0.2, 0.2, 0.2), rotate: degrees(geo.rot) });
      }
      await yieldToUI();
    }
    const bytes = await doc.save({ useObjectStreams: true });
    downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-signed.pdf`));
    setStatus(`Saved PDF with ${items.length} signature(s).`, 'success');
  }));
}
