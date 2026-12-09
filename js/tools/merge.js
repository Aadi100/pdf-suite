// Merge: combine several PDFs in a user-defined order.
import { getPDFLib, openPdfLib } from '../lib.js';
import {
  $, el, icon, formatBytes, readPdfFile, runJob, setStatus, setProgress, yieldToUI,
  downloadBytes, sanitizeFilename, MAX_TOTAL_BYTES,
} from '../utils.js';
import { setupDropZone } from '../ui.js';

export function initMerge() {
  const list = $('#merge-list');
  const runBtn = $('#merge-run');
  const clearBtn = $('#merge-clear');
  const nameInput = $('#merge-name');
  /** @type {{id:number,name:string,size:number,bytes:Uint8Array,pages:number}[]} */
  let files = [];
  let seq = 0;
  let dragIndex = -1;

  setupDropZone($('#panel-merge .dropzone'), (picked) => runJob('Reading files', async () => {
    let total = files.reduce((s, f) => s + f.size, 0);
    const errors = [];
    for (let i = 0; i < picked.length; i++) {
      const file = picked[i];
      setProgress(i / picked.length, `Reading ${i + 1}/${picked.length}`);
      try {
        if (total + file.size > MAX_TOTAL_BYTES) throw new Error(`Adding "${file.name}" would exceed the ${formatBytes(MAX_TOTAL_BYTES)} total limit.`);
        const bytes = await readPdfFile(file);
        const doc = await openPdfLib(bytes); // validates + counts pages
        files.push({ id: ++seq, name: file.name, size: file.size, bytes, pages: doc.getPageCount() });
        total += file.size;
      } catch (err) {
        errors.push(`${file.name}: ${err.message}`);
      }
      await yieldToUI();
    }
    render();
    if (errors.length) setStatus(`Skipped ${errors.length} file(s). ${errors.join(' ')}`, 'error');
    else setStatus(`${files.length} file(s) ready to merge.`, 'success');
  }));

  function move(from, to) {
    if (to < 0 || to >= files.length || from === to) return;
    const [f] = files.splice(from, 1);
    files.splice(to, 0, f);
    render();
    list.querySelectorAll('li')[to]?.querySelector('.grip')?.focus();
    setStatus(`Moved "${f.name}" to position ${to + 1}.`);
  }

  function render() {
    const items = files.map((f, i) => {
      const li = el('li', { draggable: 'true', dataset: { index: String(i) } },
        el('span', {
          class: 'grip', tabindex: '0', role: 'button',
          'aria-label': `Reorder ${f.name}. Use Up and Down arrow keys.`,
          onkeydown: (e) => {
            if (e.key === 'ArrowUp') { e.preventDefault(); move(i, i - 1); }
            if (e.key === 'ArrowDown') { e.preventDefault(); move(i, i + 1); }
          },
        }, icon('grip')),
        el('span', { class: 'index mono', text: String(i + 1) }),
        el('span', { class: 'name', title: f.name, text: f.name }),
        el('span', { class: 'meta mono', text: `${f.pages} page${f.pages === 1 ? '' : 's'} · ${formatBytes(f.size)}` }),
        el('span', { class: 'ctrls' },
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `Move ${f.name} up`, disabled: i === 0, onclick: () => move(i, i - 1) }, icon('up')),
          el('button', { type: 'button', class: 'icon-btn', 'aria-label': `Move ${f.name} down`, disabled: i === files.length - 1, onclick: () => move(i, i + 1) }, icon('down')),
          el('button', {
            type: 'button', class: 'icon-btn', 'aria-label': `Remove ${f.name}`,
            onclick: () => { files.splice(i, 1); render(); setStatus(`Removed "${f.name}".`); },
          }, icon('close'))));
      li.addEventListener('dragstart', (e) => { dragIndex = i; li.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(i)); });
      li.addEventListener('dragend', () => { dragIndex = -1; li.classList.remove('dragging'); });
      li.addEventListener('dragover', (e) => { if (dragIndex < 0) return; e.preventDefault(); e.stopPropagation(); li.classList.add('drop-target'); });
      li.addEventListener('dragleave', () => li.classList.remove('drop-target'));
      li.addEventListener('drop', (e) => {
        if (dragIndex < 0) return;
        e.preventDefault(); e.stopPropagation();
        li.classList.remove('drop-target');
        move(dragIndex, i);
      });
      return li;
    });
    list.replaceChildren(...items);
    runBtn.disabled = files.length < 2;
    clearBtn.disabled = files.length === 0;
    const pages = files.reduce((s, f) => s + f.pages, 0);
    runBtn.textContent = files.length >= 2 ? `Merge ${files.length} files (${pages} pages) & download` : 'Merge & download';
  }

  clearBtn.addEventListener('click', () => { files = []; render(); setStatus('List cleared.'); });

  runBtn.addEventListener('click', () => runJob('Merging', async () => {
    const { PDFDocument } = getPDFLib();
    const out = await PDFDocument.create();
    for (let i = 0; i < files.length; i++) {
      setProgress(i / files.length, `File ${i + 1}/${files.length}`);
      const src = await openPdfLib(files[i].bytes);
      const pages = await out.copyPages(src, src.getPageIndices());
      for (const p of pages) out.addPage(p);
      await yieldToUI();
    }
    setProgress(0.95, 'Saving');
    const bytes = await out.save({ useObjectStreams: true });
    downloadBytes(bytes, sanitizeFilename(nameInput.value, 'merged.pdf'));
    setStatus(`Merged ${files.length} files into ${out.getPageCount()} pages (${formatBytes(bytes.length)}).`, 'success');
  }));

  render();
}
