// Split: by strict page ranges or every N pages, packaged as a ZIP.
import { getPDFLib, getJSZip, openPdfLib } from '../lib.js';
import {
  $, el, readPdfFile, runJob, setStatus, setProgress, yieldToUI, downloadBytes,
  sanitizeFilename, baseName, parseRanges, formatBytes,
} from '../utils.js';
import { setupDropZone, setDropZoneLabel } from '../ui.js';

export function initSplit() {
  const zone = $('#panel-split .dropzone');
  const form = $('#split-form');
  const rangesInput = $('#split-ranges');
  const rangesError = $('#split-ranges-error');
  const everyInput = $('#split-every');
  const preview = $('#split-preview');
  let srcBytes = null;
  let fileName = '';
  let total = 0;

  setupDropZone(zone, ([file]) => runJob('Loading PDF', async () => {
    const bytes = await readPdfFile(file);
    const doc = await openPdfLib(bytes);
    srcBytes = bytes;
    fileName = file.name;
    total = doc.getPageCount();
    $('#split-info').textContent = `"${file.name}" · ${total} pages · ${formatBytes(file.size)}`;
    setDropZoneLabel(zone, file.name);
    form.hidden = false;
    if (!rangesInput.value) rangesInput.value = total > 1 ? `1-${Math.ceil(total / 2)},${Math.ceil(total / 2) + 1}-` : '1';
    update();
    setStatus(`Loaded "${file.name}" (${total} pages).`, 'success');
  }));

  const mode = () => form.querySelector('input[name="split-mode"]:checked').value;

  function computeParts() {
    if (mode() === 'ranges') {
      return parseRanges(rangesInput.value, total);
    }
    const n = Number(everyInput.value);
    if (!Number.isInteger(n) || n < 1) throw new Error('Pages per file must be a whole number of 1 or more.');
    if (n > total) throw new Error(`Pages per file cannot exceed the page count (${total}).`);
    const parts = [];
    for (let s = 1; s <= total; s += n) {
      const e = Math.min(total, s + n - 1);
      parts.push({ start: s, end: e, label: s === e ? `${s}` : `${s}-${e}` });
    }
    return parts;
  }

  function update() {
    const isRanges = mode() === 'ranges';
    $('#split-ranges-field').hidden = !isRanges;
    $('#split-every-field').hidden = isRanges;
    try {
      const parts = computeParts();
      rangesError.textContent = '';
      rangesInput.removeAttribute('aria-invalid');
      everyInput.removeAttribute('aria-invalid');
      const chips = parts.slice(0, 60).map((p, i) => el('span', { class: 'chip rx-tag', text: `#${i + 1}: p. ${p.start === p.end ? p.start : `${p.start}–${p.end}`}` }));
      if (parts.length > 60) chips.push(el('span', { class: 'chip rx-tag', text: `+${parts.length - 60} more` }));
      preview.replaceChildren(el('span', { class: 'muted', text: `${parts.length} file(s): ` }), ...chips);
      return parts;
    } catch (err) {
      (isRanges ? rangesInput : everyInput).setAttribute('aria-invalid', 'true');
      if (isRanges) rangesError.textContent = err.message;
      preview.replaceChildren(el('span', { class: 'error', text: isRanges ? '' : err.message }));
      return null;
    }
  }

  rangesInput.addEventListener('input', update);
  everyInput.addEventListener('input', update);
  form.addEventListener('change', update);

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const parts = update();
    if (!parts) { setStatus('Fix the highlighted input first.', 'error'); (mode() === 'ranges' ? rangesInput : everyInput).focus(); return; }
    runJob('Splitting', async () => {
      const { PDFDocument } = getPDFLib();
      const JSZip = getJSZip();
      const src = await openPdfLib(srcBytes);
      const zip = new JSZip();
      const base = sanitizeFilename(baseName(fileName), 'document', '');
      const pad = String(parts.length).length;
      for (let i = 0; i < parts.length; i++) {
        const { start, end } = parts[i];
        setProgress(i / parts.length, `Part ${i + 1}/${parts.length}`);
        const out = await PDFDocument.create();
        const idx = Array.from({ length: end - start + 1 }, (_, k) => start - 1 + k);
        const copied = await out.copyPages(src, idx);
        copied.forEach((p) => out.addPage(p));
        const bytes = await out.save({ useObjectStreams: true });
        const range = start === end ? `p${start}` : `p${start}-${end}`;
        zip.file(`${base}-${String(i + 1).padStart(pad, '0')}-${range}.pdf`, bytes);
        await yieldToUI();
      }
      setProgress(0.97, 'Zipping');
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      downloadBytes(blob, sanitizeFilename(`${base}-split.zip`, 'split.zip', '.zip'), 'application/zip');
      setStatus(`Created ${parts.length} PDF(s) in a ZIP (${formatBytes(blob.size)}).`, 'success');
    });
  });
}
