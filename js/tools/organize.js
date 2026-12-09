// Organize: reorder (drag/keyboard), rotate, delete, extract, insert blank pages.
import { getPDFLib, openPdfLib, openPdfjs } from '../lib.js';
import {
  $, el, readPdfFile, runJob, setStatus, setProgress, yieldToUI, downloadBytes,
  sanitizeFilename, baseName, normRotation,
} from '../utils.js';
import { setupDropZone, setDropZoneLabel } from '../ui.js';

const THUMB_WIDTH = 150;

export function initOrganize() {
  const zone = $('#panel-organize .dropzone');
  const grid = $('#org-grid');
  const toolbar = $('#org-toolbar');
  const info = $('#org-info');
  grid.setAttribute('role', 'listbox');
  grid.setAttribute('aria-multiselectable', 'true');

  let srcBytes = null;
  let fileName = 'document.pdf';
  let pdfjsDoc = null;
  let baseRot = []; // original rotation per source page
  let baseSize = []; // display size per source page
  /** @type {{id:number, src:number|null, rot:number, w?:number, h?:number}[]} */
  let pages = [];
  let selected = new Set();
  let seq = 0;
  let dragId = null;
  let focusId = null;
  const thumbCache = new Map(); // src index -> canvas
  let observer = null;

  setupDropZone(zone, ([file]) => runJob('Loading PDF', async () => {
    const bytes = await readPdfFile(file);
    const doc = await openPdfLib(bytes); // checks encryption/corruption
    const jsDoc = await openPdfjs(bytes);
    if (pdfjsDoc) pdfjsDoc.destroy();
    srcBytes = bytes;
    fileName = file.name;
    pdfjsDoc = jsDoc;
    thumbCache.clear();
    baseRot = doc.getPages().map((p) => normRotation(p.getRotation().angle));
    baseSize = doc.getPages().map((p) => {
      const { width, height } = p.getSize();
      return { width, height };
    });
    reset();
    setDropZoneLabel(zone, file.name);
    toolbar.hidden = false;
    setStatus(`Loaded "${file.name}" with ${pages.length} pages.`, 'success');
  }));

  function reset() {
    pages = baseRot.map((_, i) => ({ id: ++seq, src: i, rot: 0 }));
    selected = new Set();
    render();
  }

  function getThumb(src) {
    if (thumbCache.has(src)) return thumbCache.get(src);
    const promise = (async () => {
      const page = await pdfjsDoc.getPage(src + 1);
      // Render without the page's own rotation; we rotate the canvas via CSS.
      const vp1 = page.getViewport({ scale: 1, rotation: 0 });
      const scale = (THUMB_WIDTH * Math.min(window.devicePixelRatio || 1, 2)) / Math.max(vp1.width, vp1.height);
      const vp = page.getViewport({ scale, rotation: 0 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
      page.cleanup();
      return canvas;
    })();
    thumbCache.set(src, promise);
    return promise;
  }

  function render() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        observer.unobserve(entry.target);
        const frame = entry.target;
        const p = pages.find((x) => String(x.id) === frame.dataset.pid);
        if (!p || p.src === null) continue;
        getThumb(p.src).then((source) => {
          const c = document.createElement('canvas');
          c.width = source.width; c.height = source.height;
          c.getContext('2d').drawImage(source, 0, 0);
          c.setAttribute('aria-hidden', 'true');
          applyRotation(c, p);
          frame.replaceChildren(c);
        }).catch((err) => { frame.replaceChildren(el('span', { class: 'muted', text: 'Preview failed' })); console.error(err); });
      }
    }, { rootMargin: '300px' });

    const total = pages.length;
    const nodes = pages.map((p, i) => {
      const isSel = selected.has(p.id);
      const frame = el('div', { class: 'frame', dataset: { pid: String(p.id) } });
      if (p.src === null) {
        const blank = el('div', { class: 'blank', 'aria-hidden': 'true' });
        frame.append(blank);
      } else {
        frame.append(el('span', { class: 'muted', text: 'Loading…' }));
        observer.observe(frame);
      }
      const angle = effectiveRotation(p);
      const desc = p.src === null ? 'blank page' : `original page ${p.src + 1}`;
      const li = el('li', {
        class: 'thumb', role: 'option', tabindex: p.id === focusId || (focusId === null && i === 0) ? '0' : '-1',
        'aria-selected': String(isSel), draggable: 'true', dataset: { pid: String(p.id) },
        'aria-label': `Position ${i + 1} of ${total}, ${desc}${angle ? `, rotated ${angle} degrees` : ''}`,
      },
      el('span', { class: 'sel-mark', 'aria-hidden': 'true' }),
      frame,
      el('span', { class: 'label mono', 'aria-hidden': 'true', text: `${i + 1}${p.src === null ? ' (blank)' : p.src !== i ? ` (was ${p.src + 1})` : ''}` }));
      bindCard(li, p);
      return li;
    });
    grid.replaceChildren(...nodes);
    info.textContent = `${pages.length} pages · ${selected.size} selected`;
  }

  function effectiveRotation(p) {
    return normRotation((p.src === null ? 0 : baseRot[p.src]) + p.rot);
  }
  function applyRotation(node, p) {
    node.style.transform = `rotate(${effectiveRotation(p)}deg)`;
    // Scale down when sideways so it stays inside the frame.
    const a = effectiveRotation(p);
    if (a === 90 || a === 270) node.style.transform += ' scale(0.75)';
  }

  function focusCard(id) {
    focusId = id;
    const card = grid.querySelector(`[data-pid="${id}"].thumb`);
    if (card) {
      grid.querySelectorAll('.thumb').forEach((c) => { c.tabIndex = -1; });
      card.tabIndex = 0;
      card.focus();
    }
  }

  function toggle(p) {
    if (selected.has(p.id)) selected.delete(p.id); else selected.add(p.id);
    const card = grid.querySelector(`[data-pid="${p.id}"].thumb`);
    card?.setAttribute('aria-selected', String(selected.has(p.id)));
    info.textContent = `${pages.length} pages · ${selected.size} selected`;
  }

  function movePage(id, to) {
    const from = pages.findIndex((x) => x.id === id);
    if (from < 0 || to < 0 || to >= pages.length || from === to) return;
    const [p] = pages.splice(from, 1);
    pages.splice(to, 0, p);
    focusId = id;
    render();
    focusCard(id);
    setStatus(`Moved page to position ${to + 1}.`);
  }

  function bindCard(li, p) {
    li.addEventListener('click', (e) => {
      if (e.shiftKey && focusId !== null) {
        const a = pages.findIndex((x) => x.id === focusId);
        const b = pages.findIndex((x) => x.id === p.id);
        for (let k = Math.min(a, b); k <= Math.max(a, b); k++) selected.add(pages[k].id);
        render();
      } else toggle(p);
      focusCard(p.id);
    });
    li.addEventListener('keydown', (e) => {
      const idx = pages.findIndex((x) => x.id === p.id);
      const cols = Math.max(1, Math.round(grid.clientWidth / (li.offsetWidth + 16)));
      if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(p); return; }
      if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowUp')) { e.preventDefault(); movePage(p.id, idx - 1); return; }
      if (e.altKey && (e.key === 'ArrowRight' || e.key === 'ArrowDown')) { e.preventDefault(); movePage(p.id, idx + 1); return; }
      const nav = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols, Home: -Infinity, End: Infinity }[e.key];
      if (nav !== undefined) {
        e.preventDefault();
        const j = Math.max(0, Math.min(pages.length - 1, idx + nav));
        focusCard(pages[j].id);
        return;
      }
      if (e.key === 'r' || e.key === 'R') { e.preventDefault(); rotate([p.id], e.shiftKey ? -90 : 90); }
      if (e.key === 'Delete') { e.preventDefault(); remove(selected.size ? [...selected] : [p.id]); }
    });
    li.addEventListener('dragstart', (e) => {
      dragId = p.id;
      li.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(p.id));
    });
    li.addEventListener('dragend', () => { dragId = null; li.classList.remove('dragging'); });
    li.addEventListener('dragover', (e) => {
      if (dragId === null) return;
      e.preventDefault();
      e.stopPropagation();
      const r = li.getBoundingClientRect();
      const after = e.clientX > r.left + r.width / 2;
      li.classList.toggle('drop-after', after);
      li.classList.toggle('drop-before', !after);
    });
    li.addEventListener('dragleave', () => li.classList.remove('drop-after', 'drop-before'));
    li.addEventListener('drop', (e) => {
      if (dragId === null) return;
      e.preventDefault();
      e.stopPropagation();
      const after = li.classList.contains('drop-after');
      li.classList.remove('drop-after', 'drop-before');
      const from = pages.findIndex((x) => x.id === dragId);
      let to = pages.findIndex((x) => x.id === p.id) + (after ? 1 : 0);
      if (from < to) to -= 1;
      movePage(dragId, to);
    });
  }

  function requireSelection() {
    if (!selected.size) { setStatus('Select one or more pages first (click a thumbnail or press Space).', 'error'); return null; }
    return [...selected];
  }

  function rotate(ids, delta) {
    for (const p of pages) if (ids.includes(p.id)) p.rot = normRotation(p.rot + delta);
    render();
    if (focusId !== null) focusCard(focusId);
    setStatus(`Rotated ${ids.length} page(s).`);
  }

  function remove(ids) {
    if (ids.length >= pages.length) { setStatus('A PDF needs at least one page, so not every page can be deleted.', 'error'); return; }
    pages = pages.filter((p) => !ids.includes(p.id));
    ids.forEach((id) => selected.delete(id));
    focusId = null;
    render();
    setStatus(`Deleted ${ids.length} page(s). Use Reset to start over.`);
  }

  $('#org-select-all').addEventListener('click', () => { selected = new Set(pages.map((p) => p.id)); render(); });
  $('#org-select-none').addEventListener('click', () => { selected.clear(); render(); });
  $('#org-rot-left').addEventListener('click', () => { const ids = requireSelection(); if (ids) rotate(ids, -90); });
  $('#org-rot-right').addEventListener('click', () => { const ids = requireSelection(); if (ids) rotate(ids, 90); });
  $('#org-delete').addEventListener('click', () => { const ids = requireSelection(); if (ids) remove(ids); });
  // Tap alternative to drag-and-drop: move the selected pages one place as a block.
  function moveSelected(dir) {
    const ids = requireSelection(); if (!ids) return;
    const idx = pages.map((p, i) => (selected.has(p.id) ? i : -1)).filter((i) => i >= 0);
    if ((dir < 0 && idx[0] === 0) || (dir > 0 && idx[idx.length - 1] === pages.length - 1)) {
      setStatus(dir < 0 ? 'The selected pages are already at the start.' : 'The selected pages are already at the end.');
      return;
    }
    const order = dir < 0 ? idx : idx.reverse();
    for (const i of order) [pages[i], pages[i + dir]] = [pages[i + dir], pages[i]];
    render();
    const first = Math.min(...order) + dir;
    setStatus(`Moved ${ids.length} page(s) to position ${first + 1}.`);
  }
  $('#org-move-prev').addEventListener('click', () => moveSelected(-1));
  $('#org-move-next').addEventListener('click', () => moveSelected(1));
  $('#org-reset').addEventListener('click', () => { reset(); setStatus('Restored the original page order.'); });
  $('#org-blank').addEventListener('click', () => {
    // Insert after the last selected page (or at the end), sized like its neighbour.
    let at = pages.length;
    if (selected.size) at = Math.max(...pages.map((p, i) => (selected.has(p.id) ? i : -1))) + 1;
    const ref = pages[Math.max(0, at - 1)];
    let w = 595.28; let h = 841.89; // A4
    if (ref && ref.src !== null) {
      ({ width: w, height: h } = baseSize[ref.src]);
      const a = effectiveRotation(ref);
      if (a === 90 || a === 270) [w, h] = [h, w];
    } else if (ref && ref.w) { w = ref.w; h = ref.h; }
    const blank = { id: ++seq, src: null, rot: 0, w, h };
    pages.splice(at, 0, blank);
    render();
    focusCard(blank.id);
    setStatus(`Inserted a blank page at position ${at + 1}.`);
  });

  async function build(list) {
    const { PDFDocument, degrees } = getPDFLib();
    const src = await openPdfLib(srcBytes);
    const out = await PDFDocument.create();
    const srcIdx = list.filter((p) => p.src !== null).map((p) => p.src);
    const copied = await out.copyPages(src, srcIdx);
    let k = 0;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (p.src === null) {
        out.addPage([p.w, p.h]);
      } else {
        const page = out.addPage(copied[k++]);
        page.setRotation(degrees(normRotation(baseRot[p.src] + p.rot)));
      }
      if (i % 25 === 0) { setProgress(i / list.length, `Page ${i + 1}/${list.length}`); await yieldToUI(); }
    }
    // Keep the document title etc. from the source.
    const title = src.getTitle(); if (title) out.setTitle(title);
    return out.save({ useObjectStreams: true });
  }

  $('#org-save').addEventListener('click', () => runJob('Saving', async () => {
    if (!srcBytes) throw new Error('Load a PDF first.');
    const bytes = await build(pages);
    downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-organized.pdf`));
    setStatus(`Saved ${pages.length} pages.`, 'success');
  }));
  $('#org-extract').addEventListener('click', () => {
    const ids = requireSelection(); if (!ids) return;
    runJob('Extracting', async () => {
      const list = pages.filter((p) => selected.has(p.id));
      const bytes = await build(list);
      downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-extract.pdf`));
      setStatus(`Extracted ${list.length} page(s) into a new PDF.`, 'success');
    });
  });
}
