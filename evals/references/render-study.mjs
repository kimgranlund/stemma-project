// A paired experiment on the chat edit path. Each arm begins in a fresh in-memory project.
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startCase } from '../agent-run.mjs';
import { createChat } from '../../src/agent/chat.js';
import { makeAttachment } from '../../src/agent/images.js';
import { createGateway, loadConfig } from '../../gateway/gateway.mjs';
import { decodeImage, encodeRGBPNG } from '../../src/reference/index.js';

import { isDeepStrictEqual as equal } from 'node:util';
import { runCommand } from '../../src/agent/cli.js';
import { registry } from '../../src/kernel/index.js';
import { createModelTools } from '../../src/tools/modelTools.js';
import { reference, drawing, overlap } from './render-score.mjs';

const fixture = ext => readFileSync(new URL('./render-study.' + ext, import.meta.url));
export const study = JSON.parse(fixture('json'));
export const arms = ['text', 'image', 'notes'];
export const pick = { model: 'claude-sonnet-5-6', effort: 'medium' };
export const operations = ['addPath', 'addStroke', 'addEllipse', 'addRectangle'];

export async function cells() {
  const bytes = fixture('png');
  if (createHash('sha256').update(bytes).digest('hex') !== study.sheet) throw Error('Study sheet changed');
  const sheet = await decodeImage(bytes);
  return Promise.all(study.tasks.map(async (_, i) => {
    const rgb = new Uint8Array(160 * 160 * 3);
    for (let y = 0; y < 160; y++) for (let x = 0; x < 160; x++) {
      const p = ((Math.floor(i / 4) * 160 + y) * sheet.width + i % 4 * 160 + x) * 4;
      rgb.set(sheet.rgba.subarray(p, p + 3), (y * 160 + x) * 3);
    }
    return encodeRGBPNG(160, 160, rgb);
  }));
}

export function brief(t, arm) {
  if (!arms.includes(arm)) throw Error('Unknown condition');
  const request = `Draw a rough original study of “${t.character}” evoking ${t.family} ${t.style}, paying particular attention to the ${t.part}. Preserve the character’s proportions and distinctive details. Use the existing blank glyph. Keep width 600. Fit ink within x 0…600 and y −180…760, baseline 0, height around 680 or smaller as proportions require. Use identical shapes in both masters. No tracing, imports or other edits.
Use exactly one edit call with why and 1–24 steps, each just {op,args}. Only addPath (closed outlines), addStroke (centerline), addEllipse or addRectangle. Coordinates are y-up. Points are [x,y] for anchors and pairs of [x,y,"o"] for cubic handles. For holes wind opposite to the surrounding contour. Use numeric coordinates and widths throughout. Do not use draw or other tools.`;
  if (arm !== 'notes') return request;
  const tags = t.traits.map(a => a.label + ' ' + a.state).join(', ');
  return request + `\nSpecimen reading (${t.review}, ${t.part}): ${tags}. ${t.reason}`;
}

export async function setup(t, arm, bytes) {
  const steps = [{ op: 'createGlyph', args: { char: t.character } }];
  const { session, shelf } = await startCase({ setup: ['edit ' + JSON.stringify(steps) + ' -- Prepare study'] });
  const images = arm === 'text' ? [] : [await makeAttachment({ bytes, width: 160, height: 160, name: 'reference.png' })];
  for (const image of images) shelf.hold(image);
  const send = chat => chat.send(brief(t, arm), {
    context: session.selectionContext()?.note ?? null, view: session.viewContext()?.note ?? null, images,
  });
  return { session, send };
}

// Capture the same first request the gateway would send. No key or network required.
export async function packet(t, arm, bytes) {
  const { session, send } = await setup(t, arm, bytes);
  let body;
  await send(createChat({ session, transport: async function* (messages) {
    body = createGateway(loadConfig()).body(structuredClone(messages), pick);
    yield { type: 'message_delta', delta: { stop_reason: 'end_turn' } };
    yield { type: 'message_stop' };
  } }));
  return { body, help: operations.map(name => session.tools.describe(name)) };
}

// Responses from an offline designer enter the same stream parser and dispatcher as a live edit.
export function simulate(input, model = 'proxy') {
  let first = true;
  return async function* () {
    const edit = first && input;
    first = false;
    yield { type: 'message_start', message: { model } };
    if (edit) {
      yield { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'study', name: 'edit', input: {} } };
      yield { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) } };
      yield { type: 'content_block_stop', index: 0 };
    }
    yield { type: 'message_delta', delta: { stop_reason: edit ? 'tool_use' : 'end_turn' } };
    yield { type: 'message_stop' };
  };
}

function allowed(input) {
  return typeof input?.why === 'string' && input.why.trim() && !input.propose &&
    Array.isArray(input.steps) && input.steps.length >= 1 && input.steps.length <= 24 &&
    input.steps.every(step => operations.includes(step?.op) && step.args &&
      Object.keys(step).every(k => k === 'op' || k === 'args') &&
      (step.op !== 'addPath' || step.args.closed === true));
}

// Undo increments the revision. Compare everything else, including IDs, metadata and sibling glyphs.
function snapshot(session) {
  const copy = structuredClone(session.font);
  delete copy.rev;
  return copy;
}

export async function attempt(t, arm, bytes, transport, model = 'proxy') {
  const { session, send } = await setup(t, arm, bytes);
  const before = snapshot(session);
  const name = session.state.glyph;
  const errors = [], rounds = [], calls = [];
  const tools = createModelTools(registry);
  let dispatched = false;
  const chat = createChat({
    session, transport, limits: { maxRounds: 2, warnRounds: 0 },
    tools: { ...tools, async dispatch(s, tool, input, opts) {
      if (dispatched || tool !== 'edit' || !allowed(input)) return { isError: true, content: 'Outside study brief', cli: null };
      dispatched = true;
      return tools.dispatch(s, tool, input, opts);
    } },
    onEvent(e) {
      if (e.type === 'usage') rounds.push(e);
      if (e.type === 'step' && e.label?.includes('declined;')) errors.push('Fallback');
      if (e.type === 'error' || e.type === 'refusal') errors.push(e.message);
      if (e.type === 'tool') {
        calls.push({ tool: e.name, input: e.input, cli: e.cli });
        if (e.isError) errors.push(e.result);
      }
    },
  });
  const ok = await send(chat);
  if (!ok || calls.length !== 1 || !calls[0].cli || !dispatched) errors.push('Expected one edit');
  if (!equal(rounds.map(r => r.stopReason), ['tool_use', 'end_turn']) ||
      rounds.some(r => r.model !== model)) errors.push('Wrong or missing model or stop reason');
  const after = snapshot(session);
  const layers = Object.values(after.glyphs[name].layers);
  const paths = layers.map(l => l.paths);
  for (const layer of layers) {
    layer.paths = [];
    layer.seq = 0;
  }
  const spill = !equal(before, after);
  if (spill) errors.push('Unintended changes');
  let iou = 0, mask;
  try {
    if (paths.length !== 2 || !equal(...paths)) throw Error('Master mismatch');
    const ref = await reference(bytes);
    const masks = paths.map(drawing);
    mask = masks[0];
    iou = (overlap(ref, mask) + overlap(ref, masks[1])) / 2;
    if (!errors.length) {
      const fresh = (await setup(t, arm, bytes)).session;
      await runCommand(fresh, calls[0].cli);
      if (!equal(fresh.font.glyphs[name].layers, session.font.glyphs[name].layers)) errors.push('Replay mismatch');
    }
  } catch (e) { errors.push(e.message); }
  const single = session.state.undoStack.length === 1;
  if (single) await runCommand(session, 'undo');
  const undone = single && equal(before, snapshot(session)) && !session.state.undoStack.length;
  if (!undone) errors.push('Expected one undo restoring start');
  return { id: t.id, arm, rounds, calls, errors, spill, undone, score: errors.length ? 0 : iou, mask };
}
