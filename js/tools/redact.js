// Redact: TRUE redaction by rasterizing every page that has redaction boxes.
// Pages without redactions are copied as vector content.
import { getPDFLib, openPdfLib, openPdfjs } from '../lib.js';
import {
  $, readPdfFile, runJob, setStatus, setProgress, yieldToUI, downloadBytes,
  sanitizeFilename, baseName, stripMetadata, formatBytes,
} from '../utils.js';
import { setupDropZone, setDropZoneLabel } from '../ui.js';
import { PageStage } from '../stage.js';

const MAX_CANVAS_SIDE = 12000;
const MAX_CANVAS_AREA = 100e6;
const PAD = 1.5; // points of safety margin around search hits

export function initRedact() {
  const zone = $('#panel-redact .dropzone');
  const work = $('#redact-work');
  const countLabel = $('#redact-count');
  let srcBytes = null;
  let fileName = '';

  const stage = new PageStage($('#redact-stage'), $('#redact-pager'), {
    drawMode: true,
    label: 'Page preview. Drag to draw a redaction box.',
    onDraw: (box) => addBox(box),
    onChange: (items) => {
      const pagesWith = new Set(items.map((i) => i.page)).size;
      countLabel.textContent = `${items.length} area${items.length === 1 ? '' : 's'} marked on ${pagesWith} page${pagesWith === 1 ? '' : 's'}`;
    },
  });

  function addBox(box, focus = true) {
    return stage.addItem({ ...box, kind: 'redact', label: 'Redaction box', focus });
  }

  setupDropZone(zone, ([file]) => runJob('Loading PDF', async () => {
    const bytes = await readPdfFile(file);
    await openPdfLib(bytes); // rejects encrypted / corrupt files early
    const jsDoc = await openPdfjs(bytes);
    srcBytes = bytes;
    fileName = file.name;
    work.hidden = false;
    setDropZoneLabel(zone, file.name);
    await stage.setDocument(jsDoc);
    stage.changed();
    setStatus(`Loaded "${file.name}" (${jsDoc.numPages} pages). Drag on the page to mark areas.`, 'success');
  }));

  $('#redact-clear-page').addEventListener('click', () => { stage.clearItems(stage.page); setStatus('Cleared marks on this page.'); });
  $('#redact-clear-all').addEventListener('click', () => { stage.clearItems(); setStatus('Cleared all marks.'); });

  // ---------- search text to redact ----------
  $('#redact-search-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const query = $('#redact-search').value;
    if (!query.trim()) { setStatus('Type the text you want to find.', 'error'); return; }
    if (!stage.doc) { setStatus('Load a PDF first.', 'error'); return; }
    const matchCase = $('#redact-case').checked;
    runJob('Searching', async () => {
      const doc = stage.doc;
      const needle = matchCase ? query : query.toLocaleLowerCase();
      let hits = 0;
      const pagesHit = new Set();
      for (let n = 1; n <= doc.numPages; n++) {
        setProgress((n - 1) / doc.numPages, `Page ${n}/${doc.numPages}`);
        const page = await doc.getPage(n);
        const vp = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        for (const item of content.items) {
          if (!item.str) continue;
          const hay = matchCase ? item.str : item.str.toLocaleLowerCase();
          let from = 0;
          let idx;
          while ((idx = hay.indexOf(needle, from)) !== -1) {
            const box = itemSubBox(item, idx, needle.length, vp, content.styles[item.fontName]);
            if (box) { addBox({ ...box, page: n }, false); hits++; pagesHit.add(n); }
            from = idx + Math.max(needle.length, 1);
          }
        }
        page.cleanup();
        if (n % 5 === 0) await yieldToUI();
      }
      await stage.showPage(pagesHit.size ? Math.min(...pagesHit) : stage.page);
      if (hits) setStatus(`Marked ${hits} match(es) on ${pagesHit.size} page(s). Positions are estimated from the PDF's text layout, so check each box before applying.`, 'success');
      else setStatus(`No matches for "${query}". Scanned documents have no text layer, so draw boxes manually there.`, 'error');
    });
  });

  // Glyph advance widths are not exposed by pdf.js text content, so the
  // position of a substring inside a run is estimated by measuring the run's
  // text with the closest matching font family on a canvas.
  const measureCtx = document.createElement('canvas').getContext('2d');
  function fraction(str, upto, family) {
    measureCtx.font = `100px ${family || 'sans-serif'}`;
    const full = measureCtx.measureText(str).width;
    if (!full) return upto / (str.length || 1);
    return measureCtx.measureText(str.slice(0, upto)).width / full;
  }

  /**
   * Bounding box (display points) of characters [start, start+len) in a pdf.js
   * text item, with padding because positions are estimated.
   */
  function itemSubBox(item, start, len, vp, style) {
    const [a, b, c, d, e, f] = item.transform;
    const total = item.str.length;
    if (!total || !item.width) return null;
    const ul = Math.hypot(a, b) || 1;
    const vl = Math.hypot(c, d) || 1;
    const u = [a / ul, b / ul]; // text direction (user space)
    const v = [c / vl, d / vl]; // glyph "up"
    const fontH = vl;
    const em = fontH * 0.2;
    const family = style && style.fontFamily;
    const x0 = Math.max(0, fraction(item.str, start, family) * item.width - em) - PAD;
    const x1 = Math.min(item.width, fraction(item.str, start + len, family) * item.width + em) + PAD;
    const y0 = -0.28 * fontH - PAD;
    const y1 = 1.0 * fontH + PAD;
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([s, t]) => vp.convertToViewportPoint(
      e + u[0] * s + v[0] * t,
      f + u[1] * s + v[1] * t,
    ));
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const x = Math.max(0, Math.min(...xs));
    const y = Math.max(0, Math.min(...ys));
    const w = Math.min(vp.width, Math.max(...xs)) - x;
    const h = Math.min(vp.height, Math.max(...ys)) - y;
    return w > 0 && h > 0 ? { x, y, w, h } : null;
  }

  // ---------- apply ----------
  async function canvasToBytes(canvas, format) {
    const type = format === 'png' ? 'image/png' : 'image/jpeg';
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, 0.9));
    if (!blob) throw new Error('Could not encode the page image (the page may be too large).');
    return new Uint8Array(await blob.arrayBuffer());
  }

  $('#redact-run').addEventListener('click', () => {
    const items = stage.allItems();
    if (!srcBytes) { setStatus('Load a PDF first.', 'error'); return; }
    if (!items.length) { setStatus('Mark at least one area to redact (or use "Strip metadata only").', 'error'); return; }
    runJob('Applying redactions', async () => {
      const PDFLib = getPDFLib();
      const { PDFDocument, PDFName } = PDFLib;
      const dpi = Number($('#redact-dpi').value) || 150;
      const format = $('#redact-format').value;
      const byPage = new Map();
      for (const it of items) {
        if (!byPage.has(it.page)) byPage.set(it.page, []);
        byPage.get(it.page).push(it);
      }

      const src = await openPdfLib(srcBytes);
      const total = src.getPageCount();
      const keepIdx = [];
      for (let i = 0; i < total; i++) {
        if (byPage.has(i + 1)) continue;
        keepIdx.push(i);
        // Drop page-level references that could drag other (redacted) pages
        // into the output: annotations (/P, /Parent, /Popup links), article
        // beads, and private data.
        const node = src.getPage(i).node;
        for (const key of ['Annots', 'B', 'PieceInfo', 'Metadata', 'AA']) node.delete(PDFName.of(key));
      }

      const out = await PDFDocument.create({ updateMetadata: false });
      const copied = await out.copyPages(src, keepIdx);
      const copiedByIndex = new Map(keepIdx.map((idx, k) => [idx, copied[k]]));

      const jsDoc = stage.doc;
      let done = 0;
      for (let i = 0; i < total; i++) {
        const n = i + 1;
        const boxes = byPage.get(n);
        if (!boxes) {
          out.addPage(copiedByIndex.get(i));
          continue;
        }
        setProgress(done / byPage.size, `Rasterizing page ${n} (${done + 1}/${byPage.size})`);
        const page = await jsDoc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        let scale = dpi / 72;
        scale = Math.min(scale, MAX_CANVAS_SIDE / base.width, MAX_CANVAS_SIDE / base.height,
          Math.sqrt(MAX_CANVAS_AREA / (base.width * base.height)));
        const vp = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(vp.width);
        canvas.height = Math.ceil(vp.height);
        const ctx = canvas.getContext('2d', { alpha: false });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        ctx.fillStyle = '#000000';
        for (const bx of boxes) {
          ctx.fillRect(Math.floor(bx.x * scale), Math.floor(bx.y * scale), Math.ceil(bx.w * scale) + 1, Math.ceil(bx.h * scale) + 1);
        }
        const imgBytes = await canvasToBytes(canvas, format);
        canvas.width = 0; canvas.height = 0; // free memory
        page.cleanup();
        const img = format === 'png' ? await out.embedPng(imgBytes) : await out.embedJpg(imgBytes);
        const newPage = out.addPage([base.width, base.height]);
        newPage.drawImage(img, { x: 0, y: 0, width: base.width, height: base.height });
        done++;
        await yieldToUI();
      }

      stripMetadata(out, PDFLib);
      setProgress(0.98, 'Saving');
      const bytes = await out.save({ useObjectStreams: true });
      downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-redacted.pdf`));
      setStatus(`Redacted ${items.length} area(s) on ${byPage.size} page(s); metadata removed. Output: ${formatBytes(bytes.length)}. Open the file and verify before sharing.`, 'success');
    });
  });

  $('#redact-strip').addEventListener('click', () => {
    if (!srcBytes) { setStatus('Load a PDF first.', 'error'); return; }
    runJob('Stripping metadata', async () => {
      const PDFLib = getPDFLib();
      const doc = await openPdfLib(srcBytes);
      stripMetadata(doc, PDFLib);
      const bytes = await doc.save({ useObjectStreams: true });
      downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-clean.pdf`));
      setStatus('Removed title, author, subject, keywords, creator, producer and XMP metadata. Page content is unchanged.', 'success');
    });
  });
}
