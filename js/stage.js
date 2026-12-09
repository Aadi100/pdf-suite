// Page preview with an overlay of draggable / resizable items.
// All item geometry is stored in *display points* (PDF points as seen in the
// rotated preview, origin top-left), so it is independent of zoom level and
// can be mapped to PDF space with pageGeometry().toPdf().
import { el, clamp, icon } from './utils.js';

let nextId = 1;

export class PageStage {
  constructor(host, pagerHost, { drawMode = false, onDraw = null, onChange = null, label = 'Page preview' } = {}) {
    this.host = host;
    this.drawMode = drawMode;
    this.onDraw = onDraw;
    this.onChange = onChange;
    this.doc = null;
    this.page = 1;
    this.zoom = 1;
    this.scale = 1;
    this.items = new Map();
    this.renderTask = null;
    this.sizes = new Map(); // page -> {width,height} in display points

    this.stage = el('div', { class: `stage${drawMode ? ' draw-mode' : ''}`, role: 'group', 'aria-label': label });
    this.canvas = el('canvas', { 'aria-hidden': 'true' });
    this.overlay = el('div', { class: 'overlay' });
    this.stage.append(this.canvas, this.overlay);
    host.replaceChildren(this.stage);

    this.buildPager(pagerHost);
    if (drawMode) this.enableDrawing();

    let t = 0;
    this.resizeObs = new ResizeObserver(() => {
      clearTimeout(t);
      t = setTimeout(() => { if (this.doc) this.showPage(this.page); }, 150);
    });
    this.resizeObs.observe(host);
  }

  buildPager(pagerHost) {
    this.prevBtn = el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': 'Previous page', text: 'Prev' });
    this.nextBtn = el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': 'Next page', text: 'Next' });
    this.pageInput = el('input', { type: 'number', min: '1', value: '1', 'aria-label': 'Page number', class: 'page-input' });
    this.totalLabel = el('span', { class: 'page-label', text: 'of 0' });
    const zoomOut = el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': 'Zoom out' }, icon('minus'));
    const zoomIn = el('button', { type: 'button', class: 'btn btn-sm', 'aria-label': 'Zoom in' }, icon('plus'));
    this.zoomLabel = el('span', { class: 'muted mono zoom-label', 'aria-live': 'polite', text: '100%' });
    this.prevBtn.addEventListener('click', () => this.showPage(this.page - 1));
    this.nextBtn.addEventListener('click', () => this.showPage(this.page + 1));
    this.pageInput.addEventListener('change', () => this.showPage(Number(this.pageInput.value) || 1));
    zoomOut.addEventListener('click', () => { this.zoom = clamp(this.zoom / 1.25, 0.4, 4); this.showPage(this.page); });
    zoomIn.addEventListener('click', () => { this.zoom = clamp(this.zoom * 1.25, 0.4, 4); this.showPage(this.page); });
    pagerHost.replaceChildren(this.prevBtn, el('span', { text: 'Page' }), this.pageInput, this.totalLabel, this.nextBtn,
      el('span', { class: 'spacer' }), zoomOut, this.zoomLabel, zoomIn);
  }

  async setDocument(pdfjsDoc) {
    if (this.doc && this.doc !== pdfjsDoc) {
      try { await this.doc.destroy(); } catch { /* ignore */ }
    }
    this.doc = pdfjsDoc;
    for (const it of this.items.values()) if (it.onRemove) it.onRemove(it);
    this.items.clear();
    this.sizes.clear();
    this.page = 1;
    this.zoom = 1;
    this.pageInput.max = String(pdfjsDoc.numPages);
    this.totalLabel.textContent = `of ${pdfjsDoc.numPages}`;
    await this.showPage(1);
  }

  get pageCount() { return this.doc ? this.doc.numPages : 0; }

  async pageSize(n) {
    if (this.sizes.has(n)) return this.sizes.get(n);
    const p = await this.doc.getPage(n);
    const vp = p.getViewport({ scale: 1 });
    const size = { width: vp.width, height: vp.height };
    this.sizes.set(n, size);
    return size;
  }

  async showPage(n) {
    if (!this.doc) return;
    n = clamp(Math.round(n) || 1, 1, this.doc.numPages);
    this.page = n;
    this.pageInput.value = String(n);
    this.prevBtn.disabled = n <= 1;
    this.nextBtn.disabled = n >= this.doc.numPages;

    const pdfPage = await this.doc.getPage(n);
    const base = pdfPage.getViewport({ scale: 1 });
    this.sizes.set(n, { width: base.width, height: base.height });
    const avail = Math.max(200, this.host.clientWidth - 32);
    this.scale = clamp(avail / base.width, 0.2, 2) * this.zoom;
    this.zoomLabel.textContent = `${Math.round(this.zoom * 100)}%`;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const vp = pdfPage.getViewport({ scale: this.scale * dpr });

    if (this.renderTask) { try { this.renderTask.cancel(); } catch { /* ignore */ } }
    const canvas = this.canvas;
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    const cssW = Math.floor(vp.width / dpr);
    const cssH = Math.floor(vp.height / dpr);
    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    this.stage.style.width = `${cssW}px`;
    this.stage.style.height = `${cssH}px`;
    this.layoutItems();
    this.renderTask = pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport: vp });
    try {
      await this.renderTask.promise;
    } catch (err) {
      if (err && err.name !== 'RenderingCancelledException') throw err;
    }
  }

  // ---------- items ----------
  addItem(item) {
    const id = item.id || `i${nextId++}`;
    const full = { resizable: true, lockAspect: false, minW: 8, minH: 6, ...item, id };
    this.items.set(id, full);
    this.layoutItems();
    this.changed();
    const node = this.overlay.querySelector(`[data-id="${id}"]`);
    if (node && item.focus !== false) node.focus();
    return full;
  }

  removeItem(id) {
    const it = this.items.get(id);
    if (it && it.onRemove) it.onRemove(it);
    this.items.delete(id);
    this.layoutItems();
    this.changed();
  }

  clearItems(page = null) {
    for (const [id, it] of this.items) {
      if (page !== null && it.page !== page) continue;
      if (it.onRemove) it.onRemove(it);
      this.items.delete(id);
    }
    this.layoutItems();
    this.changed();
  }

  allItems() { return [...this.items.values()]; }

  changed() { if (this.onChange) this.onChange(this.allItems()); }

  layoutItems() {
    const s = this.scale;
    const nodes = [];
    for (const it of this.items.values()) {
      if (it.page !== this.page) continue;
      const node = el('div', {
        class: `item ${it.kind || ''}`,
        tabindex: '0',
        role: 'button',
        'aria-label': `${it.label || 'Item'}. Arrow keys move${it.resizable ? ', Alt+arrows resize' : ''}, Delete removes.`,
        dataset: { id: it.id },
      });
      node.style.left = `${it.x * s}px`;
      node.style.top = `${it.y * s}px`;
      node.style.width = `${it.w * s}px`;
      node.style.height = `${it.h * s}px`;
      if (it.render) it.render(node, s);
      const del = el('button', { type: 'button', class: 'del', 'aria-label': `Remove ${it.label || 'item'}` }, icon('close'));
      del.addEventListener('click', (e) => { e.stopPropagation(); this.removeItem(it.id); });
      del.addEventListener('pointerdown', (e) => e.stopPropagation());
      node.append(del);
      if (it.resizable) node.append(el('span', { class: 'handle', 'aria-hidden': 'true' }));
      this.bindItem(node, it);
      nodes.push(node);
    }
    this.overlay.replaceChildren(...nodes);
  }

  bounds() {
    return this.sizes.get(this.page) || { width: 1e6, height: 1e6 };
  }

  bindItem(node, it) {
    node.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      node.focus();
      const resizing = e.target.classList.contains('handle');
      const start = { px: e.clientX, py: e.clientY, x: it.x, y: it.y, w: it.w, h: it.h };
      const ratio = it.w / it.h;
      const { width: pw, height: ph } = this.bounds();
      node.setPointerCapture(e.pointerId);
      const move = (ev) => {
        const dx = (ev.clientX - start.px) / this.scale;
        const dy = (ev.clientY - start.py) / this.scale;
        if (resizing) {
          let w = clamp(start.w + dx, it.minW, pw - it.x);
          let h = it.lockAspect ? w / ratio : clamp(start.h + dy, it.minH, ph - it.y);
          if (it.lockAspect && it.y + h > ph) { h = ph - it.y; w = h * ratio; }
          it.w = w; it.h = h;
          if (it.onResize) it.onResize(it);
        } else {
          it.x = clamp(start.x + dx, 0, Math.max(0, pw - it.w));
          it.y = clamp(start.y + dy, 0, Math.max(0, ph - it.h));
        }
        node.style.left = `${it.x * this.scale}px`;
        node.style.top = `${it.y * this.scale}px`;
        node.style.width = `${it.w * this.scale}px`;
        node.style.height = `${it.h * this.scale}px`;
        if (resizing && it.render) {
          // Re-render inner content (e.g. text size) while keeping controls.
          const keep = [...node.querySelectorAll('.del, .handle')];
          node.replaceChildren();
          it.render(node, this.scale);
          node.append(...keep);
        }
      };
      const up = () => {
        node.removeEventListener('pointermove', move);
        node.removeEventListener('pointerup', up);
        node.removeEventListener('pointercancel', up);
        this.changed();
      };
      node.addEventListener('pointermove', move);
      node.addEventListener('pointerup', up);
      node.addEventListener('pointercancel', up);
    });

    node.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 10 : 1;
      const { width: pw, height: ph } = this.bounds();
      let handled = true;
      if (e.key === 'Delete' || e.key === 'Backspace') { this.removeItem(it.id); return; }
      const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (!d) handled = false;
      else if (e.altKey && it.resizable) {
        const ratio = it.w / it.h;
        it.w = clamp(it.w + d[0] + (it.lockAspect ? d[1] * ratio : 0), it.minW, pw - it.x);
        it.h = it.lockAspect ? it.w / ratio : clamp(it.h + d[1], it.minH, ph - it.y);
        if (it.onResize) it.onResize(it);
      } else {
        it.x = clamp(it.x + d[0], 0, Math.max(0, pw - it.w));
        it.y = clamp(it.y + d[1], 0, Math.max(0, ph - it.h));
      }
      if (handled) {
        e.preventDefault();
        this.layoutItems();
        this.overlay.querySelector(`[data-id="${it.id}"]`)?.focus();
        this.changed();
      }
    });
  }

  // ---------- rectangle drawing (redaction) ----------
  enableDrawing() {
    this.overlay.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target !== this.overlay || !this.doc) return;
      e.preventDefault();
      const rect = this.overlay.getBoundingClientRect();
      const sx = (e.clientX - rect.left) / this.scale;
      const sy = (e.clientY - rect.top) / this.scale;
      const draft = el('div', { class: 'item draft', 'aria-hidden': 'true' });
      this.overlay.append(draft);
      this.overlay.setPointerCapture(e.pointerId);
      const { width: pw, height: ph } = this.bounds();
      let box = { x: sx, y: sy, w: 0, h: 0 };
      const move = (ev) => {
        const cx = clamp((ev.clientX - rect.left) / this.scale, 0, pw);
        const cy = clamp((ev.clientY - rect.top) / this.scale, 0, ph);
        box = { x: Math.min(sx, cx), y: Math.min(sy, cy), w: Math.abs(cx - sx), h: Math.abs(cy - sy) };
        draft.style.left = `${box.x * this.scale}px`;
        draft.style.top = `${box.y * this.scale}px`;
        draft.style.width = `${box.w * this.scale}px`;
        draft.style.height = `${box.h * this.scale}px`;
      };
      const up = () => {
        this.overlay.removeEventListener('pointermove', move);
        this.overlay.removeEventListener('pointerup', up);
        this.overlay.removeEventListener('pointercancel', up);
        draft.remove();
        if (box.w >= 3 && box.h >= 3 && this.onDraw) this.onDraw({ ...box, page: this.page });
      };
      this.overlay.addEventListener('pointermove', move);
      this.overlay.addEventListener('pointerup', up);
      this.overlay.addEventListener('pointercancel', up);
    });
  }

  async destroy() {
    this.resizeObs.disconnect();
    if (this.doc) { try { await this.doc.destroy(); } catch { /* ignore */ } }
    this.doc = null;
  }
}
