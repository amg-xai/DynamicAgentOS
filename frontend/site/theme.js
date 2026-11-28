// Light / dark theme, shared with Mission Control: the same saved setting ("agentos.theme" on
// this origin), so switching in either app switches both. "Auto" follows the OS. Loaded in
// <head> without defer so the theme is set before the first paint (no flash).
(() => {
  const KEY = 'agentos.theme';
  const media = matchMedia('(prefers-color-scheme: light)');
  const stored = () => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'system'; } catch { return 'system'; } };
  const effective = mode => (mode === 'system' ? (media.matches ? 'light' : 'dark') : mode);
  const LABEL = { system: 'Auto', light: 'Light', dark: 'Dark' };

  const apply = (mode = stored()) => {
    const theme = effective(mode);
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.style.colorScheme = theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'light' ? '#f4f1ea' : '#101525');
    const button = document.getElementById('theme-toggle');
    if (button) {
      button.dataset.mode = mode;
      button.querySelector('.theme-toggle-label').textContent = LABEL[mode];
      button.setAttribute('aria-label', `Theme: ${LABEL[mode]} (${theme}). Change theme`);
    }
  };
  // Same cycle as Mission Control: Auto -> the other theme -> back to the first -> Auto.
  const cycle = () => {
    const mode = stored();
    const next = mode === 'system' ? (effective('system') === 'dark' ? 'light' : 'dark') : mode === 'light' ? 'dark' : 'system';
    try { next === 'system' ? localStorage.removeItem(KEY) : localStorage.setItem(KEY, next); } catch { /* private mode: not remembered */ }
    apply(next);
  };

  apply();
  media.addEventListener('change', () => stored() === 'system' && apply('system'));
  addEventListener('storage', e => { if (e.key === KEY || e.key === null) apply(); }); // changed in Mission Control
  document.addEventListener('DOMContentLoaded', () => {
    apply();
    document.getElementById('theme-toggle')?.addEventListener('click', cycle);
  });
})();
