// Text boxes, page numbers and watermark, all applied in one save.
import { getPDFLib, openPdfLib, openPdfjs } from '../lib.js';
import {
  $, el, readPdfFile, runJob, setStatus, setProgress, yieldToUI, downloadBytes, sanitizeFilename,
  baseName, pageGeometry, hexToRgb01, clamp, winAnsiSafe,
} from '../utils.js';
import { setupDropZone, setDropZoneLabel } from '../ui.js';
import { PageStage } from '../stage.js';

const LINE = 1.2; // line height factor
const BASELINE = 0.92; // baseline offset within the first line, in ems

export function initStamp() {
  const zone = $('#panel-stamp .dropzone');
  const work = $('#stamp-work');
  let srcBytes = null;
  let fileName = '';
  let metricsFont = null; // pdf-lib Helvetica, used to measure text exactly like the output

  const stage = new PageStage($('#stamp-stage'), $('#stamp-pager'), { label: 'Page preview with text boxes' });

  async function getMetricsFont() {
    if (metricsFont) return metricsFont;
    const { PDFDocument, StandardFonts } = getPDFLib();
    const tmp = await PDFDocument.create();
    metricsFont = await tmp.embedFont(StandardFonts.Helvetica);
    return metricsFont;
  }

  setupDropZone(zone, ([file]) => runJob('Loading PDF', async () => {
    const bytes = await readPdfFile(file);
    await openPdfLib(bytes);
    const jsDoc = await openPdfjs(bytes);
    srcBytes = bytes;
    fileName = file.name;
    work.hidden = false;
    setDropZoneLabel(zone, file.name);
    await stage.setDocument(jsDoc);
    setStatus(`Loaded "${file.name}" (${jsDoc.numPages} pages).`, 'success');
  }));

  function measure(font, text, size) {
    const lines = text.split('\n');
    const w = Math.max(...lines.map((l) => font.widthOfTextAtSize(l, size)), size * 0.5);
    return { lines, w: w + 2, h: lines.length * size * LINE };
  }

  $('#note-add').addEventListener('click', async () => {
    if (!stage.doc) { setStatus('Load a PDF first.', 'error'); return; }
    const font = await getMetricsFont();
    const raw = $('#note-text').value.replace(/\r/g, '').trim();
    if (!raw) { setStatus('Enter some text first.', 'error'); return; }
    const text = winAnsiSafe(raw, font);
    if (text !== raw) setStatus('Some characters are not supported by the standard PDF font and were replaced with "?".', 'error');
    const size = clamp(Number($('#note-size').value) || 14, 6, 96);
    const color = $('#note-color').value;
    const m = measure(font, text, size);
    const { width: pw, height: ph } = await stage.pageSize(stage.page);
    stage.addItem({
      page: stage.page, kind: 'note', label: `Text "${text.slice(0, 30)}"`, lockAspect: true,
      x: clamp((pw - m.w) / 2, 0, pw), y: clamp(ph * 0.2, 0, ph - m.h), w: m.w, h: m.h, minW: 4, minH: 4,
      text, size, color,
      onResize(it) {
        it.size = clamp(it.h / (m.lines.length * LINE), 4, 200);
        const mm = measure(font, it.text, it.size);
        it.w = mm.w; it.h = mm.h;
      },
      render(node, scale) {
        const t = el('div', { class: 'text', text: this.text });
        t.style.fontSize = `${this.size * scale}px`;
        t.style.color = this.color;
        node.append(t);
      },
    });
    if (text === raw) setStatus('Text added. Drag it into place; resize with the corner handle.');
  });

  $('#stamp-run').addEventListener('click', () => {
    if (!srcBytes) { setStatus('Load a PDF first.', 'error'); return; }
    const notes = stage.allItems();
    const pnOn = $('#pn-on').checked;
    const wmOn = $('#wm-on').checked;
    if (!notes.length && !pnOn && !wmOn) {
      setStatus('Nothing to apply. Add a text box, or turn on page numbers or a watermark.', 'error');
      return;
    }
    runJob('Applying', async () => {
      const { StandardFonts, rgb, degrees } = getPDFLib();
      const doc = await openPdfLib(srcBytes);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const pages = doc.getPages();
      const total = pages.length;

      // Watermark settings
      const wmText = winAnsiSafe(($('#wm-text').value || '').trim(), bold);
      const wmSize = clamp(Number($('#wm-size').value) || 60, 8, 200);
      const wmAngle = clamp(Number($('#wm-angle').value) || 0, -90, 90);
      const wmOpacity = clamp(Number($('#wm-opacity').value) || 0.25, 0.05, 1);
      const wmColor = hexToRgb01($('#wm-color').value);
      const wmTile = $('#wm-tile').checked;
      if (wmOn && !wmText) throw new Error('Enter watermark text or turn the watermark off.');

      // Page number settings
      const pnPos = $('#pn-pos').value;
      const pnFmt = $('#pn-format').value;
      const pnStart = Math.trunc(Number($('#pn-start').value) || 0);
      const pnSize = clamp(Number($('#pn-size').value) || 10, 6, 48);
      const pnMargin = clamp(Number($('#pn-margin').value) || 0, 0, 200);
      const skipFirst = $('#pn-skip-first').checked;
      const numbered = total - (skipFirst ? 1 : 0);

      for (let i = 0; i < total; i++) {
        const page = pages[i];
        const geo = pageGeometry(page);
        const { width: W, height: H } = geo;

        if (wmOn) {
          const tw = bold.widthOfTextAtSize(wmText, wmSize);
          const th = rad(wmAngle);
          const dir = [Math.cos(th), -Math.sin(th)]; // visual text direction (y down)
          const down = [Math.sin(th), Math.cos(th)]; // visual glyph "down"
          const centers = [];
          if (wmTile) {
            const stepX = tw * Math.abs(Math.cos(th)) + wmSize * 2.5;
            const stepY = tw * Math.abs(Math.sin(th)) + wmSize * 2.5;
            for (let cy = stepY / 2; cy < H + stepY / 2; cy += stepY) {
              for (let cx = stepX / 2; cx < W + stepX / 2; cx += stepX) centers.push([cx, cy]);
            }
          } else centers.push([W / 2, H / 2]);
          for (const [cx, cy] of centers) {
            const sx = cx - dir[0] * tw / 2 + down[0] * wmSize * 0.35;
            const sy = cy - dir[1] * tw / 2 + down[1] * wmSize * 0.35;
            const a = geo.toPdf(sx, sy);
            page.drawText(wmText, {
              x: a.x, y: a.y, size: wmSize, font: bold, color: rgb(wmColor.r, wmColor.g, wmColor.b),
              opacity: wmOpacity, rotate: degrees(geo.rot + wmAngle),
            });
          }
        }

        if (pnOn && !(skipFirst && i === 0)) {
          const n = pnStart + i - (skipFirst ? 1 : 0);
          const label = pnFmt.replaceAll('{n}', String(n)).replaceAll('{total}', String(pnStart + numbered - 1));
          const tw = font.widthOfTextAtSize(label, pnSize);
          const hpos = pnPos[1];
          const x = hpos === 'l' ? pnMargin : hpos === 'r' ? W - pnMargin - tw : (W - tw) / 2;
          const y = pnPos[0] === 't' ? pnMargin + pnSize * 0.8 : H - pnMargin;
          const a = geo.toPdf(x, y);
          page.drawText(label, { x: a.x, y: a.y, size: pnSize, font, color: rgb(0.15, 0.15, 0.15), rotate: degrees(geo.rot) });
        }

        for (const it of notes) {
          if (it.page !== i + 1) continue;
          const c = hexToRgb01(it.color);
          it.text.split('\n').forEach((line, j) => {
            if (!line) return;
            const a = geo.toPdf(it.x + 1, it.y + j * it.size * LINE + it.size * BASELINE);
            page.drawText(line, { x: a.x, y: a.y, size: it.size, font, color: rgb(c.r, c.g, c.b), rotate: degrees(geo.rot) });
          });
        }

        if (i % 20 === 0) { setProgress(i / total, `Page ${i + 1}/${total}`); await yieldToUI(); }
      }
      const bytes = await doc.save({ useObjectStreams: true });
      downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-stamped.pdf`));
      const what = [notes.length && `${notes.length} text box(es)`, pnOn && 'page numbers', wmOn && 'watermark'].filter(Boolean).join(', ');
      setStatus(`Saved with ${what}.`, 'success');
    });
  });
}

function rad(deg) { return (deg * Math.PI) / 180; }
