// UI wiring shared by all tools: drop zones and ARIA tablists.

/** Wire a .dropzone element (containing a file input) to a handler. */
export function setupDropZone(zone, onFiles) {
  const input = zone.querySelector('input[type="file"]');
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = ''; // allow re-selecting the same file
    if (files.length) onFiles(files);
  });
  zone.addEventListener('dragover', (e) => {
    if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    zone.classList.add('dragover');
  });
  zone.addEventListener('dragleave', (e) => {
    if (!zone.contains(e.relatedTarget)) zone.classList.remove('dragover');
  });
  zone.addEventListener('drop', (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    zone.classList.remove('dragover');
    const files = [...e.dataTransfer.files];
    onFiles(input.multiple ? files : files.slice(0, 1));
  });
}

export function setDropZoneLabel(zone, fileName) {
  const label = zone.querySelector('.dropzone-label');
  label.replaceChildren();
  const strong = document.createElement('strong');
  strong.textContent = 'Replace file';
  label.append(strong, document.createTextNode(` (current: ${fileName})`));
  zone.classList.add('loaded');
}

/** Accessible tabs with roving tabindex and arrow-key navigation. */
export function setupTabs(tablist, { onChange } = {}) {
  const tabs = [...tablist.querySelectorAll('[role="tab"]')];
  function select(tab, focus = true) {
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = document.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
    if (onChange) onChange(tab);
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(tab));
    tab.addEventListener('keydown', (e) => {
      let j = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') j = (i + 1) % tabs.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') j = (i - 1 + tabs.length) % tabs.length;
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j !== null) { e.preventDefault(); select(tabs[j]); }
    });
  });
  return { select: (id) => { const t = tabs.find((x) => x.id === id); if (t) select(t, false); } };
}
