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
// In forced colours (Windows High Contrast and the like, `forced-colors: active`) the browser paints the chrome in the
// OS's system colours, but the canvas's SVG marks keep their tokens. A forced theme there would draw a light theme's
// outline on the OS's black Canvas, or the reverse, so while forced colours are active the theme counts as System and
// the tokens follow the OS, as the system colours do. The choice is kept and comes back when forced colours end.
//
// index.html puts the classes on before the first paint with the same rule as `themeClasses` and `inEffect`, so the
// page never shows the OS's mode first; test/theme.test.js runs that script and holds the two to each other.

import { pageStorage } from '../core/pageStorage.js';

/** The localStorage key. Kept only while a theme is forced. */
export const THEME_KEY = 'stemma.theme.v1';
/** @typedef {'system' | 'light' | 'dark'} Theme */
/** @type {readonly Theme[]} */
export const THEMES = ['system', 'light', 'dark'];
/** The menu's words for each theme. */
export const THEME_LABELS = /** @type {Readonly<Record<Theme, string>>} */ ({ system: 'System', light: 'Light', dark: 'Dark' });
const MORE = '(prefers-contrast: more)';
const DARK = '(prefers-color-scheme: dark)';
const FORCED_COLORS = '(forced-colors: active)';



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
 * The theme in effect: the one chosen, except that forced colours make it System, since the OS's system colours then
 * paint the chrome and the canvas must follow the same scheme.
 * @param {Theme} theme @param {boolean} forcedColors what `forced-colors: active` answers
 * @returns {Theme}
 */
export function inEffect(theme, forcedColors) {
  return forcedColors ? 'system' : theme;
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
 * The theme on the page: read the kept one, apply it, and keep it in step with the OS's contrast and forced colours,
 * and with a choice made in another tab of this browser (the `storage` event, which fires only in the other tabs).
 * onChange runs when the theme chosen changes, here or in another tab, and when forced colours start or end.
 * @param {{ root?: Element, storage?: Storage | null, media?: (query: string) => MediaQueryList, events?: EventTarget | null, onChange?: (theme: Theme) => void }} [options]
 */
export function mountTheme({ root = document.documentElement, storage = pageStorage(), media = globalThis.matchMedia?.bind(globalThis), events = globalThis.window ?? null, onChange = () => {} } = {}) {
  const ac = new AbortController();
  const more = media?.(MORE) ?? null;
  const dark = media?.(DARK) ?? null;
  const forced = media?.(FORCED_COLORS) ?? null;
  let theme = readTheme(storage);
  const now = () => inEffect(theme, Boolean(forced?.matches));
  const apply = () => applyTheme(root, now(), Boolean(more?.matches));
  apply();
  more?.addEventListener('change', apply, { signal: ac.signal });
  forced?.addEventListener('change', () => { apply(); onChange(theme); }, { signal: ac.signal });
  events?.addEventListener('storage', (/** @type {any} */ e) => {
    if (e.key !== THEME_KEY && e.key !== null) return;
    if (e.storageArea && e.storageArea !== storage) return; // sessionStorage, or a storage this page does not read
    const next = readTheme(storage);
    if (next === theme) return;
    theme = next;
    apply();
    onChange(theme);
  }, { signal: ac.signal });
  return {
    /** The theme chosen: System, Light or Dark (forced colours may set it aside; see `shown`). */
    get: () => theme,
    /** Whether forced colours are on, so the theme chosen is set aside until they end. */
    forced: () => Boolean(forced?.matches),
    /** The scheme on screen now: the theme in effect, else the OS's. @returns {'light' | 'dark'} */
    shown: () => { const t = now(); return t === 'system' ? (dark?.matches ? 'dark' : 'light') : t; },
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
