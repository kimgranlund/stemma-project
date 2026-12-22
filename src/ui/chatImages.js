// Images in the chat composer (docs/design/chat-images.md): paste an image into
// the message box, drop one on the composer, or pick one with the Image button.
// Each waits as a thumbnail chip, like the selection chip, with a remove button,
// and goes with the next message. A Solid component over the draft from
// src/agent/images.js; the chat panel takes the draft's images when it sends.

import { render } from '../vendor/solid/web/web.js';
import { For, createSignal, createRoot } from '../vendor/solid/solid-js/solid.js';
import { tpl } from './panels/solid.js';
import { prepareImage, IMAGE_LIMITS } from '../agent/images.js';

/** Image files in a paste or a drop, in order; text and other files are left to the browser. */
export function imageFiles(dataTransfer) {
  if (!dataTransfer) return [];
  const files = [...(dataTransfer.files ?? [])];
  const fromItems = [...(dataTransfer.items ?? [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
  // An empty type is left to prepareImage, which reads the type from the bytes.
  return (files.length ? files : fromItems).filter((f) => !f.type || /^image\//.test(f.type));
}

/** The chip's words: the file's name, or what it is, and the size it will be sent at. */
export function chipLabel(att) {
  const what = att.name || (att.mediaType === 'image/png' ? 'Pasted image' : 'Image');
  return `${what} · ${att.width}×${att.height}`;
}

/** The chip's tooltip: what is sent and what it costs. */
export function chipTitle(att) {
  const kb = Math.max(1, Math.round(att.bytes.length / 1024));
  const was = att.from && (att.from.width !== att.width || att.from.height !== att.height) ? `, shrunk from ${att.from.width}×${att.from.height}` : '';
  return `Sent with your next message as ${att.mediaType.slice(6).toUpperCase()}, ${kb} KB${was}; about ${att.tokens.toLocaleString('en')} tokens`;
}

/**
 * Mount the chip row into row, and listen for pastes on input and drops on the composer form.
 * pick: the Image button, which opens a file picker. onError(message): a file that could not be added.
 * @param {{ session: any, draft: ReturnType<typeof import('../agent/images.js').createImageDraft>, row: HTMLElement, input: HTMLTextAreaElement,
 *   form: HTMLFormElement, pick?: HTMLButtonElement | null, onError?: (message: string) => void, prepare?: typeof prepareImage }} opts
 * @returns {{ dispose: () => void, addFiles: (files: File[]) => Promise<void> }}
 */
export function mountChatImages({ session, draft, row, input, form, pick = null, onError = () => {}, prepare = prepareImage }) {
  return createRoot((disposeRoot) => {
    const ac = new AbortController();
    const on = { signal: ac.signal };
    const [items, setItems] = createSignal(draft.list());
    const [busy, setBusy] = createSignal(0);
    // Project skills can replace a built-in while an image is waiting. Offer
    // the shortcut only for the built-in and never reinterpret a command.
    const canOffer = () => draft.size > 0 && !session.state.turnRunning
      && session.skills.get('draw-companion')?.source === 'built-in' && !/^\s*[/>]/.test(input.value);
    const [offer, setOffer] = createSignal(canOffer());
    const refreshOffer = () => setOffer(canOffer());
    ac.signal.addEventListener('abort', session.subscribe(refreshOffer), { once: true });
    input.addEventListener('input', refreshOffer, on);
    function drawCompanion() {
      if (!canOffer() || busy()) return;
      const prompt = '/draw-companion Propose the current blank glyph in this style.';
      input.value = input.value ? prompt + '\n' + input.value : prompt;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
      input.scrollTop = 0; // Keep the command visible above a longer draft.
    }
    const urls = new Map(); // hash -> object URL of the thumbnail
    const url = (att) => {
      if (!urls.has(att.hash)) urls.set(att.hash, URL.createObjectURL(new Blob([att.bytes], { type: att.mediaType })));
      return urls.get(att.hash);
    };
    const stopDraft = draft.subscribe((list) => {
      setItems(list);
      refreshOffer();
      // A thumbnail no longer waiting lets its URL go.
      for (const [hash, u] of urls) if (!list.some((a) => a.hash === hash)) { URL.revokeObjectURL(u); urls.delete(hash); }
      row.hidden = !list.length && !busy();
    });

    async function addFiles(files) {
      if (!files.length) return;
      const room = IMAGE_LIMITS.perMessage - draft.size;
      if (files.length > room) onError(`A message can carry ${IMAGE_LIMITS.perMessage} images; ${room ? `the first ${room} were added` : 'remove one first'}.`);
      setBusy((n) => n + 1);
      row.hidden = false;
      try {
        for (const f of files.slice(0, Math.max(0, room))) {
          try { draft.add(await prepare(f)); } catch (err) { onError(String(err?.message ?? err)); }
        }
      } finally {
        setBusy((n) => n - 1);
        row.hidden = !draft.size && !busy();
      }
    }

    input.addEventListener('paste', (e) => {
      // A paste with an image is the image (a file copied in Finder also carries its name as text);
      // a paste of text alone stays text.
      const files = imageFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      addFiles(files);
    }, on);
    form.addEventListener('dragover', (e) => {
      if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
      e.preventDefault();
      form.classList.add('drop-target');
    }, on);
    form.addEventListener('dragleave', (e) => { if (!form.contains(/** @type {Node} */ (e.relatedTarget))) form.classList.remove('drop-target'); }, on);
    form.addEventListener('drop', (e) => {
      form.classList.remove('drop-target');
      if (![...(e.dataTransfer?.types ?? [])].includes('Files')) return;
      // Any file dropped here is ours: left to the browser, it would open the file and leave the page.
      e.preventDefault();
      const files = imageFiles(e.dataTransfer);
      if (files.length) addFiles(files);
      else onError('Only images can go with a message: JPEG, PNG, GIF or WebP.');
    }, on);
    if (pick) {
      const chooser = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', multiple: true, hidden: true });
      pick.after(chooser);
      pick.addEventListener('click', () => chooser.click(), on);
      chooser.addEventListener('change', () => { addFiles([...(chooser.files ?? [])]); chooser.value = ''; }, on);
    }

    row.textContent = '';
    row.hidden = !draft.size;
    const stopRender = render(() => tpl`<${For} each=${items}>${(att) => tpl`
      <span class="context-chip image-chip" title=${chipTitle(att)}>
        <img class="image-thumb" src=${url(att)} alt="" />
        <span class="context-label">${chipLabel(att)}</span>
        <button type="button" class="context-remove" aria-label=${`Remove ${chipLabel(att)} from the message`} title="Leave this image out of the message"
          onClick=${() => { draft.remove(att.hash); input.focus(); }}><span class="icon icon-x" aria-hidden="true"></span></button>
      </span>`}</${For}>
      ${() => offer() && !busy() ? tpl`<button type="button" class="chip" title="Draft a proposal for the current blank glyph using the attached images"
        onClick=${drawCompanion}>Draw companion</button>` : null}
      ${() => (busy() ? tpl`<span class="muted small image-busy">Preparing image…</span>` : null)}`, row);

    return {
      addFiles,
      dispose() {
        ac.abort(); stopDraft(); stopRender();
        for (const u of urls.values()) URL.revokeObjectURL(u);
        disposeRoot();
      },
    };
  });
}
