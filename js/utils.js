// Shared helpers: validation, safe DOM building, downloads, status, geometry.

export const MAX_FILE_BYTES = 150 * 1024 * 1024; // 150 MB per PDF
export const MAX_TOTAL_BYTES = 400 * 1024 * 1024; // 400 MB across a merge
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB signature image

export const $ = (sel, root = document) => root.querySelector(sel);

/** Safe element factory: text only goes through textContent, never innerHTML. */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

// Small 16px stroke icons (1.5px, currentColor). Always decorative: the
// button that holds one carries the aria-label.
const ICON_PATHS = {
  up: 'M8 13V3M4 7l4-4 4 4',
  down: 'M8 3v10M4 9l4 4 4-4',
  close: 'M4.5 4.5l7 7M11.5 4.5l-7 7',
  minus: 'M3.5 8h9',
  plus: 'M8 3.5v9M3.5 8h9',
  grip: 'M6 4h.01M10 4h.01M6 8h.01M10 8h.01M6 12h.01M10 12h.01',
};
export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 16 16', width: '16', height: '16', 'aria-hidden': 'true', focusable: 'false', class: `ico ico-${name}` })) svg.setAttribute(k, v);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// ---------- status / progress ----------
let statusTimer = 0;
export function setStatus(message, kind = 'info') {
  const box = document.getElementById('status');
  if (!box) return;
  clearTimeout(statusTimer);
  box.className = `status ${kind}`;
  box.textContent = message;
  if (kind === 'success') statusTimer = setTimeout(() => { box.textContent = ''; }, 8000);
}
export function clearStatus() { setStatus(''); }

export function setProgress(value, label = '') {
  const wrap = document.getElementById('progress');
  const bar = document.getElementById('progress-bar');
  const text = document.getElementById('progress-text');
  if (value === null || value === undefined) { wrap.hidden = true; return; }
  wrap.hidden = false;
  bar.value = Math.max(0, Math.min(1, value));
  text.textContent = label || `${Math.round(bar.value * 100)}%`;
}

/** Yield to the event loop so long jobs stay responsive (chunked async). */
export const yieldToUI = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Run an async job with busy UI state and error reporting. */
let busy = false;
export async function runJob(label, fn) {
  if (busy) { setStatus('Another task is still running. Please wait for it to finish.', 'error'); return; }
  busy = true;
  document.body.setAttribute('aria-busy', 'true');
  setStatus(`${label}...`);
  setProgress(0, 'Starting');
  try {
    await fn();
  } catch (err) {
    console.error(err);
    setStatus(err && err.message ? err.message : String(err), 'error');
  } finally {
    busy = false;
    document.body.removeAttribute('aria-busy');
    setProgress(null);
  }
}

// ---------- file validation ----------
export async function readPdfFile(file) {
  if (!file) throw new Error('No file selected.');
  const nameOk = /\.pdf$/i.test(file.name);
  const typeOk = !file.type || file.type === 'application/pdf' || file.type === 'application/x-pdf';
  if (!nameOk && !typeOk) throw new Error(`"${file.name}" is not a PDF file.`);
  if (file.size === 0) throw new Error(`"${file.name}" is empty.`);
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" is ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_FILE_BYTES)} per file.`);
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (!hasPdfMagic(bytes)) throw new Error(`"${file.name}" does not start with a PDF header (%PDF). It may be corrupt or a different file type.`);
  return bytes;
}

/** %PDF must appear within the first 1024 bytes (the spec allows leading junk). */
export function hasPdfMagic(bytes) {
  const limit = Math.min(bytes.length - 4, 1024);
  for (let i = 0; i <= limit; i++) {
    if (bytes[i] === 0x25 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x44 && bytes[i + 3] === 0x46) return true;
  }
  return false;
}

export function isPng(bytes) {
  return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}
export function isJpeg(bytes) {
  return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

// ---------- downloads ----------
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
export function sanitizeFilename(name, fallback = 'document.pdf', ext = '.pdf') {
  let base = String(name || '').normalize('NFKC');
  base = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_').replace(/\s+/g, ' ').trim();
  base = base.replace(/^[.\s]+|[.\s]+$/g, '');
  if (ext && base.toLowerCase().endsWith(ext)) base = base.slice(0, -ext.length);
  base = base.slice(0, 120).trim();
  if (!base || RESERVED.test(base)) base = fallback.replace(/\.[^.]+$/, '');
  return base + (ext || '');
}

export function baseName(fileName) {
  return String(fileName || 'document').replace(/\.pdf$/i, '');
}

export function downloadBytes(bytes, name, type = 'application/pdf') {
  const blob = bytes instanceof Blob ? bytes : new Blob([bytes], { type });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: name, rel: 'noopener' });
  a.hidden = true;
  document.body.append(a);
  a.click();
  a.remove();
  // Revoke after the browser has had time to start the download.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

// ---------- page ranges ----------
/**
 * Strictly parse "1-3,5,8-" into [{start,end}] (1-based, inclusive).
 * Throws with a precise message on anything unexpected.
 */
export function parseRanges(input, total) {
  const text = String(input || '').trim();
  if (!text) throw new Error('Enter at least one page or range.');
  const parts = text.split(',');
  const ranges = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) throw new Error('Empty item between commas.');
    const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
    if (!m || (!m[1] && !m[3]) || (!m[2] && (!m[1] || m[3]))) {
      throw new Error(`"${part}" is not a valid page or range. Use forms like 4, 2-7, 8- or -3.`);
    }
    const start = m[1] ? Number(m[1]) : 1;
    const end = m[2] ? (m[3] ? Number(m[3]) : total) : start;
    if (start < 1 || end < 1) throw new Error(`"${part}": pages start at 1.`);
    if (start > total || end > total) throw new Error(`"${part}": the document only has ${total} page${total === 1 ? '' : 's'}.`);
    if (start > end) throw new Error(`"${part}": the start page is after the end page.`);
    ranges.push({ start, end, label: part });
  }
  return ranges;
}

// ---------- geometry ----------
export function normRotation(angle) {
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

/**
 * Describes a pdf-lib page as it is displayed: rotation and crop box, plus a
 * mapper from display coordinates (points, origin top-left, y down, as seen in
 * the rotated preview) to PDF user space.
 */
export function pageGeometry(page) {
  const rot = normRotation(page.getRotation().angle);
  const box = page.getCropBox();
  const { x: cx, y: cy, width: cw, height: ch } = box;
  const swap = rot === 90 || rot === 270;
  const width = swap ? ch : cw;
  const height = swap ? cw : ch;
  function toPdf(dx, dy) {
    switch (rot) {
      case 90: return { x: cx + dy, y: cy + dx };
      case 180: return { x: cx + cw - dx, y: cy + dy };
      case 270: return { x: cx + cw - dy, y: cy + ch - dx };
      default: return { x: cx + dx, y: cy + ch - dy };
    }
  }
  return { rot, width, height, toPdf };
}

export function hexToRgb01(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  const n = m ? parseInt(m[1], 16) : 0;
  return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

export function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }

/** Characters outside WinAnsi cannot be drawn with the standard fonts. */
export function winAnsiSafe(text, font) {
  const out = [];
  for (const ch of String(text)) {
    try { font.encodeText(ch); out.push(ch); } catch { out.push('?'); }
  }
  return out.join('');
}

/** Strip all document-information metadata from a pdf-lib document. */
// pdf-lib writes every registered object, so the old Info dictionary and XMP
// stream objects are deleted from the context, not just unlinked.
export function stripMetadata(doc, PDFLib) {
  const { PDFName, PDFRef } = PDFLib;
  const ctx = doc.context;
  const oldInfo = ctx.trailerInfo.Info;
  if (oldInfo instanceof PDFRef) ctx.delete(oldInfo);
  ctx.trailerInfo.Info = ctx.register(ctx.obj({}));
  const metaKey = PDFName.of('Metadata');
  const xmp = doc.catalog.get(metaKey);
  if (xmp instanceof PDFRef) ctx.delete(xmp);
  doc.catalog.delete(metaKey);
  // Page-level XMP streams, if any.
  for (const page of doc.getPages()) {
    const ref = page.node.get(metaKey);
    if (ref instanceof PDFRef) ctx.delete(ref);
    page.node.delete(metaKey);
  }
  doc.catalog.delete(PDFName.of('PieceInfo'));
}
