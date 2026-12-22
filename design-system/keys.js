// Each window owns its own Select tool, key listeners and disposable history.
const exercises = {
  right: ['Right', 'Choose Tab from here, press Tab, then Right. In the other sample, click Select and press Right. Watch X on the ruler.',
    'After Tab, Right moves focus to Lasso. Select stays active. After a click, Right nudges n16 from 320 to 321. Undo returns it to 320.', 'Where does Right go?'],
  shift: ['Shift + Right', 'Press Shift + Right from Select. Compare how far the shoulder travels and how many edits Undo sees.',
    'The keyboard route still focuses Lasso. The click route moves the point ten units to 330 in a single edit.', 'One edit or ten?'],
  palette: ['Palette', 'From Select, press ⌘K or Ctrl + K, then Escape and Right. Repeat in the other sample.',
    'Closing the palette returns to Select. The keyboard route moves focus to Lasso. The click route still moves the point. Commands here only show a preview.', 'What does Escape restore?'],
  space: ['Space', 'Tab to Select, then press Right and Space. After clicking Select, hold Space and drag the letter.',
    'Space activates the focused Lasso button. After a click, it lets you pan the drawing. Neither action edits the outline.', 'Activate or pan?'],
  tab: ['Tab', 'Once Select has focus, press Tab. Then try Shift + Tab.',
    'The keyboard route reaches the Bold button. The click route steps to handle h17 and back to node n16. Escape lets you leave this exercise.', 'Next control or next point?'],
  field: ['Number field', 'Click inside X in the first sample. Press Right, then Up and Tab. In the second, click Select and press Right.',
    'Right in X stays in the field. Up steps its value. Right after clicking Select moves the point directly. Compare the stored X and the number of edits.', 'Caret or curve?'],
};

export function mountKeys(root) {
  const get = q => root.querySelector(q);
  const group = get('.cases'), pair = get('.key-pair'), notice = get('.key-message');
  let current;
  const sizes = new ResizeObserver(entries => {
    for (const { target } of entries) {
      const frame = target.ownerDocument.defaultView?.frameElement;
      if (frame?.isConnected) frame.style.height = Math.ceil(target.getBoundingClientRect().height) + 'px';
    }
  });
  function theme(frame) {
    const el = frame.contentDocument?.documentElement;
    if (!el) return;
    for (const name of ['dark', 'light', 'contrast-more']) {
      el.classList.toggle(name, document.documentElement.classList.contains(name));
    }
  }
  new MutationObserver(() => Array.from(pair.children).forEach(theme))
    .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  function reset() {
    sizes.disconnect();
    pair.replaceChildren(...['tab', 'click'].map(via => {
      const frame = document.createElement('iframe');
      frame.dataset.via = via;
      frame.title = via === 'click' ? 'Click Select' : current === 'field' ? 'Edit X' : 'Tab to Select';
      frame.src = 'key-sample.html?via=' + via + '&exercise=' + current;
      frame.loading = 'lazy';
      frame.onload = () => {
        if (!frame.isConnected) return;
        theme(frame);
        sizes.observe(frame.contentDocument.body);
      };
      return frame;
    }));
  }
  function address(copy) {
    const url = new URL(location.href);
    if (copy) url.search = '';
    url.searchParams.set('keys', current);
    url.hash = 'keys';
    return url;
  }
  function show(name, save) {
    if (current === name) return;
    current = name;
    for (const button of group.children) button.setAttribute('aria-pressed', String(button.dataset.exercise === name));
    get('#keys-title').textContent = exercises[name][3];
    get('.key-prompt').textContent = exercises[name][1];
    get('.key-result').textContent = exercises[name][2];
    notice.textContent = '';
    reset();
    if (save) history.pushState(null, '', address(false));
  }
  function restore() {
    const name = new URL(location.href).searchParams.get('keys') ?? 'right';
    const valid = Object.hasOwn(exercises, name);
    show(valid ? name : 'right', false);
    notice.textContent = valid ? '' : 'Unknown exercise. Showing Right.';
  }
  for (const [key, [title]] of Object.entries(exercises)) {
    const b = document.createElement('button');
    b.dataset.exercise = key;
    b.textContent = title;
    b.onclick = () => show(key, true);
    group.append(b);
  }
  get('[data-key-reset]').onclick = () => { reset(); notice.textContent = 'Both copies reset to Bold n.'; };
  get('[data-key-copy]').onclick = async () => {
    const url = address(true).href;
    try {
      await navigator.clipboard.writeText(url);
      notice.textContent = 'Link copied. It starts with two fresh copies.';
    } catch { window.prompt('Copy exercise link', url); }
  };
  window.addEventListener('popstate', restore);
  restore();
}
