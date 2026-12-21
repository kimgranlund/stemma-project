// The theme the person chose in the File menu: System, Light or Dark (docs/design/ui-colors.md, decision of
// 21 December 2026; Kim's option A on card 4 of docs/design/noise-ui-study.md). A view setting of this browser, never an
// undo step and never in the font: it is kept in localStorage, and only a forced theme is kept, so System follows the
// OS again. The model is noise's ui/views/look.mjs at 255a03ea (Kim Granlund's), fitted to Stemma: no material choice,
// since Flat is the only material (docs/design/ui-materials.md), and classes rather than an attribute, since
// src/colors.css already forces its modes by class.
//
// A forced theme puts .light or .dark on the root. src/colors.css and src/tokens.css then turn their media rules off
// and read the class instead (src/ui/uiColors.js MODE_CLASSES). The OS's prefers-contrast still counts: while a theme
// is forced, `contrast-more` on the root follows it, so a person who asks the OS for more contrast keeps the
// higher-contrast twin of the theme they chose.
//
// index.html puts the classes on before the first paint with the same rule as `themeClasses`, so the page never shows
// the OS's mode first; test/theme.test.js runs that script and holds the two to each other.

/** The localStorage key. Kept only while a theme is forced. */
export const THEME_KEY = 'stemma.theme.v1';
/** @typedef {'system' | 'light' | 'dark'} Theme */
/** @type {readonly Theme[]} */
export const THEMES = ['system', 'light', 'dark'];
/** The menu's words for each theme. */
export const THEME_LABELS = /** @type {Readonly<Record<Theme, string>>} */ ({ system: 'System', light: 'Light', dark: 'Dark' });
const MORE = '(prefers-contrast: more)';
const DARK = '(prefers-color-scheme: dark)';

/**
 * The theme kept in this browser; anything else, or storage that refuses, is System.
 * @param {Storage | null | undefined} storage
 * @returns {Theme}
 */
export function readTheme(storage) {
  let v = null;
  try { v = storage?.getItem(THEME_KEY) ?? null; } catch { v = null; }
  return v === 'light' || v === 'dark' ? v : 'system';
}

/**
 * Keep a theme: a forced one is written, System takes the key out.
 * @param {Storage | null | undefined} storage @param {Theme} theme
 */
export function writeTheme(storage, theme) {
  try {
    if (theme === 'system') storage?.removeItem(THEME_KEY);
    else storage?.setItem(THEME_KEY, theme);
  } catch { /* storage full or blocked: the theme just isn't kept */ }
}

/**
 * The classes on the root for a theme: none for System, else the theme, and contrast-more where the OS asks for it.
 * @param {Theme} theme @param {boolean} contrastMore what the OS's prefers-contrast answers
 * @returns {string[]}
 */
export function themeClasses(theme, contrastMore) {
  if (theme === 'system') return [];
  return contrastMore ? [theme, 'contrast-more'] : [theme];
}

/**
 * Put a theme's classes on the root and take the others off.
 * @param {Element} root @param {Theme} theme @param {boolean} contrastMore
 */
export function applyTheme(root, theme, contrastMore) {
  const want = new Set(themeClasses(theme, contrastMore));
  for (const c of ['light', 'dark', 'contrast-more']) root.classList.toggle(c, want.has(c));
}

/**
 * The theme on the page: read the kept one, apply it, and keep contrast-more in step with the OS while it is forced.
 * @param {{ root?: Element, storage?: Storage | null, media?: (query: string) => MediaQueryList, onChange?: (theme: Theme) => void }} [options]
 */
export function mountTheme({ root = document.documentElement, storage = globalThis.localStorage, media = globalThis.matchMedia?.bind(globalThis), onChange = () => {} } = {}) {
  const ac = new AbortController();
  const more = media?.(MORE) ?? null;
  const dark = media?.(DARK) ?? null;
  let theme = readTheme(storage);
  const apply = () => applyTheme(root, theme, Boolean(more?.matches));
  apply();
  more?.addEventListener('change', apply, { signal: ac.signal });
  return {
    /** The theme chosen: System, Light or Dark. */
    get: () => theme,
    /** The scheme on screen now: the forced theme, else the OS's. @returns {'light' | 'dark'} */
    shown: () => (theme === 'system' ? (dark?.matches ? 'dark' : 'light') : theme),
    /** Choose a theme: applied at once, and kept. @param {Theme} next */
    set(next) {
      if (!THEMES.includes(next)) throw new Error(`theme: ${next} is not one of ${THEMES.join(', ')}`);
      theme = next;
      writeTheme(storage, theme);
      apply();
      onChange(theme);
    },
    dispose: () => ac.abort(),
  };
}
