// Fill forms: detect AcroForm fields with pdf-lib, generate a matching HTML form,
// write values back, optionally flatten.
import { getPDFLib, openPdfLib } from '../lib.js';
import {
  $, el, readPdfFile, runJob, setStatus, setProgress, downloadBytes, sanitizeFilename, baseName,
} from '../utils.js';
import { setupDropZone, setDropZoneLabel } from '../ui.js';

export function initForms() {
  const zone = $('#panel-forms .dropzone');
  const form = $('#forms-form');
  const host = $('#forms-fields');
  const info = $('#forms-info');
  let srcBytes = null;
  let fileName = '';
  /** @type {{name:string,type:string,control:HTMLElement}[]} */
  let model = [];

  function kindOf(field) {
    const L = getPDFLib();
    if (field instanceof L.PDFTextField) return 'text';
    if (field instanceof L.PDFCheckBox) return 'checkbox';
    if (field instanceof L.PDFRadioGroup) return 'radio';
    if (field instanceof L.PDFDropdown) return 'dropdown';
    if (field instanceof L.PDFOptionList) return 'list';
    if (field instanceof L.PDFSignature) return 'signature';
    if (field instanceof L.PDFButton) return 'button';
    return 'unknown';
  }

  function labelOf(field) {
    const { PDFName } = getPDFLib();
    try {
      const tu = field.acroField.dict.lookup(PDFName.of('TU'));
      const text = tu && typeof tu.decodeText === 'function' ? tu.decodeText().trim() : '';
      if (text) return text;
    } catch { /* fall through */ }
    const name = field.getName();
    // Make machine names a bit friendlier: last segment, without [0] indices.
    const last = name.split('.').pop().replace(/\[\d+\]/g, '').replace(/[_-]+/g, ' ').trim();
    return last || name;
  }

  setupDropZone(zone, ([file]) => runJob('Reading form', async () => {
    const bytes = await readPdfFile(file);
    const doc = await openPdfLib(bytes);
    const pdfForm = doc.getForm();
    const fields = pdfForm.getFields();
    srcBytes = bytes;
    fileName = file.name;
    setDropZoneLabel(zone, file.name);
    model = [];
    const nodes = [];
    let skipped = 0;
    fields.forEach((field, i) => {
      const kind = kindOf(field);
      const name = field.getName();
      const id = `ff-${i}`;
      const label = labelOf(field);
      const ro = field.isReadOnly();
      const hint = label !== name ? name : null;
      let node = null;
      let control = null;
      if (kind === 'text') {
        const multiline = field.isMultiline();
        const max = field.getMaxLength();
        control = el(multiline ? 'textarea' : 'input', {
          id, type: multiline ? null : 'text', rows: multiline ? '3' : null,
          maxlength: max ? String(max) : null, disabled: ro, autocomplete: 'off',
        });
        control.value = field.getText() || '';
        node = el('div', { class: `field${ro ? ' ro' : ''}` }, el('label', { for: id, text: label }), control,
          hint ? el('small', { class: 'help', text: hint }) : null);
      } else if (kind === 'checkbox') {
        control = el('input', { id, type: 'checkbox', disabled: ro });
        control.checked = field.isChecked();
        node = el('label', { class: `check${ro ? ' ro' : ''}`, title: name }, control, label);
      } else if (kind === 'radio') {
        const opts = field.getOptions();
        const sel = field.getSelected();
        const fs = el('fieldset', { class: ro ? 'ro' : '' }, el('legend', { text: label }));
        const none = el('input', { type: 'radio', name: id, value: '', disabled: ro });
        none.checked = !sel;
        fs.append(el('label', { class: 'check' }, none, el('em', { text: '(none)' })));
        for (const o of opts) {
          const r = el('input', { type: 'radio', name: id, value: o, disabled: ro });
          r.checked = o === sel;
          fs.append(el('label', { class: 'check' }, r, o));
        }
        control = fs;
        node = fs;
      } else if (kind === 'dropdown' || kind === 'list') {
        const opts = field.getOptions();
        const sel = field.getSelected();
        const multi = kind === 'list' && field.isMultiselect();
        control = el('select', { id, disabled: ro, multiple: multi });
        if (!multi) control.append(el('option', { value: '', text: '(none)' }));
        for (const o of opts) {
          const opt = el('option', { value: o, text: o });
          opt.selected = sel.includes(o);
          control.append(opt);
        }
        node = el('div', { class: `field${ro ? ' ro' : ''}` }, el('label', { for: id, text: label }), control,
          hint ? el('small', { class: 'help', text: hint }) : null);
      } else {
        skipped++;
        return;
      }
      model.push({ name, type: kind, control, readOnly: ro });
      nodes.push(node);
    });
    host.replaceChildren(...nodes);
    form.hidden = false;
    const hasXfa = !!doc.catalog.lookup(getPDFLib().PDFName.of('AcroForm'))?.get?.(getPDFLib().PDFName.of('XFA'));
    if (!model.length) {
      info.textContent = 'No fillable AcroForm fields were found in this PDF.';
      setStatus(hasXfa
        ? 'This PDF uses an XFA form, which is not supported. Try "Print to PDF" in a full PDF reader first.'
        : 'No fillable fields found. To add text to a non-fillable PDF, use the "Text, numbers & watermark" tool.', 'error');
      return;
    }
    info.textContent = `${model.length} field(s) found${skipped ? ` (${skipped} signature/button field(s) skipped)` : ''}${hasXfa ? '. This PDF also contains XFA data, which will be removed so the AcroForm values display correctly.' : '.'}`;
    setStatus(`Found ${model.length} fillable field(s).`, 'success');
    host.querySelector('input, textarea, select')?.focus();
  }));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    runJob('Filling form', async () => {
      const doc = await openPdfLib(srcBytes);
      const pdfForm = doc.getForm();
      const problems = [];
      model.forEach((m, i) => {
        if (m.readOnly) return;
        try {
          if (m.type === 'text') {
            pdfForm.getTextField(m.name).setText(m.control.value || undefined);
          } else if (m.type === 'checkbox') {
            const f = pdfForm.getCheckBox(m.name);
            if (m.control.checked) f.check(); else f.uncheck();
          } else if (m.type === 'radio') {
            const f = pdfForm.getRadioGroup(m.name);
            const v = m.control.querySelector('input:checked')?.value || '';
            if (v) f.select(v); else f.clear();
          } else if (m.type === 'dropdown') {
            const f = pdfForm.getDropdown(m.name);
            if (m.control.value) f.select(m.control.value); else f.clear();
          } else if (m.type === 'list') {
            const f = pdfForm.getOptionList(m.name);
            const vals = [...m.control.selectedOptions].map((o) => o.value).filter(Boolean);
            if (vals.length) f.select(vals); else f.clear();
          }
        } catch (err) {
          problems.push(`${m.name}: ${err.message}`);
        }
        if (i % 50 === 0) setProgress(i / model.length, 'Writing values');
      });
      try { pdfForm.deleteXFA(); } catch { /* not present */ }
      if ($('#forms-flatten').checked) {
        try { pdfForm.flatten(); } catch (err) { throw new Error(`Could not flatten this form: ${err.message}`); }
      }
      let bytes;
      try {
        bytes = await doc.save({ useObjectStreams: true });
      } catch (err) {
        if (/WinAnsi|cannot encode/i.test(err.message)) {
          throw new Error('Some values contain characters the form\'s standard font cannot display (e.g. non-Latin scripts or emoji). Remove them and try again.');
        }
        throw err;
      }
      downloadBytes(bytes, sanitizeFilename(`${baseName(fileName)}-filled.pdf`));
      if (problems.length) setStatus(`Saved, but ${problems.length} field(s) could not be set: ${problems.join('; ')}`, 'error');
      else setStatus(`Saved filled form${$('#forms-flatten').checked ? ' (flattened)' : ''}.`, 'success');
    });
  });
}
