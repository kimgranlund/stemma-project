// The page's localStorage, read so that nothing breaks where it cannot be: a sandboxed frame or blocked cookies make
// the getter itself throw, a worker or Node has none. Every caller that keeps a view setting (the theme, the layout,
// the scenes, the chat's model pick) takes its default from here and treats null as nothing kept.

/**
 * This page's localStorage, or null where reading it throws, where there is none, or where something not a Storage
 * stands in its place.
 * @returns {Storage | null}
 */
export function pageStorage() {
  try {
    const s = globalThis.localStorage;
    return typeof s?.getItem === 'function' ? s : null;
  } catch { return null; }
}
