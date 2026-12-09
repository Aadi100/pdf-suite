// Entry point: theme, tabs, and tool initialisation.
import { setupTabs } from './ui.js';
import { setStatus } from './utils.js';
import { initMerge } from './tools/merge.js';
import { initOrganize } from './tools/organize.js';
import { initSplit } from './tools/split.js';
import { initRedact } from './tools/redact.js';
import { initSign } from './tools/sign.js';
import { initForms } from './tools/forms.js';
import { initStamp } from './tools/stamp.js';

// ---------- theme ----------
const THEME_KEY = 'pdf-suite-theme';
const toggle = document.getElementById('theme-toggle');
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const dark = theme === 'dark';
  toggle.setAttribute('aria-pressed', String(dark));
  toggle.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
}
let saved = null;
try { saved = localStorage.getItem(THEME_KEY); } catch { /* storage disabled */ }
// Light is the default; a saved choice wins.
applyTheme(saved === 'dark' ? 'dark' : 'light');
toggle.addEventListener('click', () => {
  const next = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(next);
  try { localStorage.setItem(THEME_KEY, next); } catch { /* ignore */ }
});

// ---------- tabs ----------
const TAB_KEY = 'pdf-suite-tab';
const tabs = setupTabs(document.getElementById('tablist'), {
  onChange(tab) {
    try { sessionStorage.setItem(TAB_KEY, tab.id); } catch { /* ignore */ }
    window.dispatchEvent(new Event('resize'));
  },
});
try { const t = sessionStorage.getItem(TAB_KEY); if (t) tabs.select(t); } catch { /* ignore */ }

// On narrow screens the tool list is a sideways-scrolling row. Fade the edge that has
// more tabs behind it, and keep the selected tab in view.
const toolnav = document.querySelector('.toolnav');
function updateNavFade() {
  const max = toolnav.scrollWidth - toolnav.clientWidth;
  toolnav.classList.toggle('more-start', max > 1 && toolnav.scrollLeft > 1);
  toolnav.classList.toggle('more-end', max > 1 && toolnav.scrollLeft < max - 1);
}
function revealSelectedTab() {
  const tab = document.querySelector('#tablist [aria-selected="true"]');
  if (!tab || toolnav.scrollWidth <= toolnav.clientWidth) return;
  const navBox = toolnav.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  if (box.left < navBox.left + 24 || box.right > navBox.right - 24) {
    toolnav.scrollLeft += box.left - navBox.left - (navBox.width - box.width) / 2;
  }
}
toolnav.addEventListener('scroll', updateNavFade, { passive: true });
window.addEventListener('resize', updateNavFade);
document.getElementById('tablist').addEventListener('click', () => requestAnimationFrame(() => { revealSelectedTab(); updateNavFade(); }));
revealSelectedTab();
updateNavFade();

// Prevent the browser from opening a PDF dropped outside a drop zone.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => { if (!e.target.closest?.('.dropzone')) e.preventDefault(); });

// ---------- tools ----------
const inits = [initMerge, initOrganize, initSplit, initRedact, initSign, initForms, initStamp];
for (const init of inits) {
  try { init(); } catch (err) { console.error(err); setStatus(`A tool failed to start: ${err.message}`, 'error'); }
}
if (!globalThis.PDFLib || !globalThis.JSZip) {
  setStatus('Some libraries failed to load (offline or blocked CDN). Reload the page with a network connection.', 'error');
}
