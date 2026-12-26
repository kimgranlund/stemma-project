// The session's project and skill tools: project, derive, skill and writeSkill.
// project saves, opens and exports through the files service; derive keeps the
// derived italic recipes; skill reads one skill; writeSkill proposes a project skill.

import { vocab } from '../vocab/index.js';
import { asksDesigner, changesNothing, readOnlyRefusal } from './commitTools.js';
import { registry } from '../kernel/index.js';
import { quoteWord } from '../core/words.js';
import { createModelTools, listWord } from '../tools/modelTools.js';
import { skillsFor, skillText, checkWrittenSkill, textHash, lineChanges, lineDiff, LIMITS as SKILL_LIMITS, ALWAYS_ALLOWED } from '../skills/index.js';

/** The CLI line that sets a recipe exactly as it is stored, on an upright by id. */
function deriveSetLine(id, r) {
  return [
    'derive set', id, `--angle ${r.angle}`, r.styleName ? `--style ${quoteWord(r.styleName)}` : '',
    `--swap ${r.swaps?.length ? listWord(r.swaps.map((p) => p.join('=')), { pairs: true }) : 'none'}`,
    r.overlap === 'keep' ? '--overlap keep' : '--overlap remove', r.enabled === false ? '--off' : '--on',
    r.styleMapStyleName ? `--styleMapStyleName ${quoteWord(r.styleMapStyleName)}` : '', r.postscriptFontName ? `--ps ${quoteWord(r.postscriptFontName)}` : '',
  ].filter(Boolean).join(' ');
}

/** shared: the session's state and helpers, built by createSession in session.js. */
export function projectTools(shared) {
  const { s, emit } = shared;

  /** What writeSkill draft returns: plain text, so nothing is escaped, and capped well under the result limit. */
  function skillDraft(name) {
    const mt = createModelTools(registry);
    const since = s.log.map((e) => e.tool).lastIndexOf('open') + 1;
    const direct = new Set(s.log.filter((e) => e.tool === 'edit' && e.direct).map((e) => e.proposal));
    // A direct edit commits its own proposal at once: that commit is not a step of its own.
    const lines = s.log.slice(since).filter((e) => !(e.tool === 'commit' && direct.has(e.proposal))).map(recordLine).filter(Boolean);
    const shown = [];
    let chars = 0;
    for (const l of lines.reverse()) {
      const cut = l.length > 400 ? `${l.slice(0, 400)}...` : l;
      if (shown.length >= 40 || chars + cut.length > 6000) break;
      shown.unshift(cut); chars += cut.length;
    }
    const left = lines.length - shown.length;
    const out = [
      '<skill-draft>',
      'A skill is one Markdown file: frontmatter between --- lines, then the steps.',
      '---',
      'name: lower-case-words      (the file name; not a command or tool name; at most 40 characters)',
      'description: One sentence on what it does and when to use it (at most 250 characters).',
      'tags: [conceptId, ...]      (vocabulary concept ids; describe(<word>) finds them; never invent one)',
      'triggers: ["phrase a designer says", ...]   (optional, up to 12)',
      `tools: [...]                (the tools its steps call; ${ALWAYS_ALLOWED.join(', ')} are always allowed)`,
      'ops: [...]                  (optional: the operations edit may use; needs edit in tools)',
      'scope: case=lower           (optional glyph filter, advice only)',
      '---',
      `Body: numbered steps, rules and an example, at most ${SKILL_LIMITS.body} characters. Address things by selector`,
      'or measure, never by point id or index; a number the designer gave once is a default the skill states or asks for.',
      '',
      `Tools: ${mt.names().filter((n) => !ALWAYS_ALLOWED.includes(n) && n !== 'writeSkill').map((n) => `${n} (${mt.effect(n)})`).join(', ')}.`,
      `Operations for ops: ${registry.names().join(', ')}.`,
      `Skills now: ${s.skills.list().map((k) => `${k.name} (${k.source})`).join(', ') || 'none'}.`,
      '',
      `What was done since the project opened (${lines.length ? `${shown.length} of ${lines.length} entries, oldest first${left ? `; ${left} earlier ones left out` : ''}` : 'nothing yet'}):`,
      ...shown,
      ...(s.undoStack.length || s.redoStack.length ? ['', `Undo steps: ${s.undoStack.map((e) => e.label).join('; ') || 'none'}.`, ...(s.redoStack.length ? [`Undone since (left out of the skill unless asked): ${s.redoStack.map((e) => e.label).join('; ')}.`] : [])] : []),
    ];
    if (name) {
      const k = s.skills.get(name);
      const file = s.projectSkills.find((f) => f.path.replace(/^.*\//, '') === `${name}.md`);
      if (!k && !file) out.push('', `No skill called ${name} yet.`);
      else out.push('', `Current text of ${name} (${file ? 'project' : 'built-in'}):`, file ? file.text.trimEnd() : builtinText(name).trimEnd());
    }
    out.push('', 'Next: writeSkill check with the text, fix each problem, then writeSkill create (or update) with a why. It comes back as a proposal only the designer can save.', '</skill-draft>');
    return out.join('\n');
  }

  /** The built-in text of a skill, rebuilt from its record, for an update's diff. */
  function builtinText(name) {
    const k = skillsFor({ project: [] }).get(name);
    if (!k) return null;
    const list = (xs) => `[${xs.map((x) => (/[,\s"']/.test(x) ? JSON.stringify(x) : x)).join(', ')}]`;
    return ['---', `name: ${k.name}`, `description: ${JSON.stringify(k.description)}`, `tags: ${list(k.tags.map((t) => vocab.uid(t) ?? t))}`,
      ...(k.triggers.length ? [`triggers: ${list(k.triggers)}`] : []), `tools: ${list(k.tools)}`,
      ...(k.ops.length ? [`ops: ${list(k.ops)}`] : []), ...(k.scope ? [`scope: ${k.scope}`] : []), '---', k.body, ''].join('\n');
  }

  /** One line of the session's record for a skill draft, or null for entries that are not work. */
  function recordLine(e) {
    const json = (x) => JSON.stringify(x);
    switch (e.tool) {
      case 'find': return `find ${e.selector}    (${e.count} matches, ${e.handle})`;
      case 'edit': return `edit ${json(e.steps)}${e.direct ? '' : ' --propose'} -- ${e.why ?? ''}`;
      case 'gesture': return `(canvas) ${e.label}: ${json(e.steps)}`;
      case 'apply': return e.placed ? `apply ${e.treatment}${e.selector ? ` '${e.selector}'` : ''} ${Object.entries(e.params ?? {}).map(([k, v]) => `--${k} ${typeof v === 'string' ? v : json(v)}`).join(' ')}    (${e.placed} placed, ${e.result})` : `apply ${e.treatment}    (nothing placed)`;
      case 'draw': return `draw ${e.glyph}${e.skeleton === 'given' ? ' --skeleton ...' : ''}`;
      case 'commit': return e.rejected ? `reject ${e.proposal}` : `accept ${e.proposal}`;
      case 'checkpoint': return `checkpoint ${json(e.name)}`;
      case 'derive': return e.line;
      default: return null;
    }
  }

  return {
    /**
     * The project's files, through the files service the page or a test attached. This is the one
     * session method behind every file act (rubric S4): the model tool project, the CLI's save, open,
     * new, projects, delete, storage, checkpoint, checkpoints, restore and export, and the File menu
     * all call it, so the same act takes the same path whoever asks.
     * { action: save | copy | list | open | new | delete | storage | free | export | accept | checkpoint | checkpoints | restore, ... }
     * by says how it is asked: 'person' for a typed line, a menu or a button, which has the designer's steps only when the
     * running caller has them (asksDesigner), so a line the agent runs gets what its tool call gets. The agent (the default) cannot drop unsaved changes, delete a project, free
     * storage or accept an export (id: its $p), and its export is always a proposal: those steps cannot be undone, or write outside the
     * editor, so they are the person's.
     * @param {{ action?: string, id?: string, project?: string, discard?: boolean, format?: string, name?: string, why?: string, only?: string | null, keepOverlaps?: boolean, omitSkipped?: boolean, autohint?: boolean, masters?: boolean, propose?: boolean, direct?: boolean, permanently?: boolean, master?: string, unitsPerEm?: number | string, chars?: string }} [req]
     * @param {{ by?: 'agent' | 'person' }} [who]
     */
    async project({ action, id, project, discard, format = 'zip', name, why, only, keepOverlaps, omitSkipped, autohint, masters, propose, direct, permanently, master, unitsPerEm, chars } = {}, { by = 'agent' } = {}) {
      const f = shared.api.files;
      if (!f) throw new Error(`${action ?? 'project'}: saving and opening are not available here: no project store is attached to this session.`);
      // Taken before any wait: the person's restore follows the running caller (a replayed agent act stays the agent's).
      // A tool call is the agent's unless a door runs it as an MCP client or a web page (src/doors/), whose rows are stricter.
      const { caller: running, turn, hold, replay } = shared.whoNow();
      const person = by === 'person' && !asksDesigner(running);
      const caller = person || running !== 'person' ? running : 'agent';
      // A caller that changes nothing (a CI run) reads the store and exports; every other file act writes the
      // font, its folder or the session's project, and is refused whoever's spelling the line uses.
      const readOnly = changesNothing(running);
      if (readOnly && !['list', 'storage', 'checkpoints', 'export'].includes(String(action))) {
        const what = { save: 'save the project', copy: 'save a copy', open: 'open another project', new: 'start a new family', delete: 'delete a project', free: 'free storage', accept: 'accept an export', checkpoint: 'make a checkpoint', restore: 'restore a checkpoint' }[String(action)];
        if (what) throw readOnlyRefusal('project', running, what);
      }
      if (readOnly && action === 'export' && propose) throw readOnlyRefusal('project', running, 'hold an export as a proposal (leave out --propose: its export writes the files into the --out folder)');
      // Opening, starting or copying a project replaces the session's font, undo and proposals: the designer's step for a guest.
      if (!person && (caller === 'mcp' || caller === 'web') && (action === 'open' || action === 'new' || action === 'copy')) {
        throw new Error(`project: ${caller === 'web' ? 'a web page' : 'an MCP client'} works on the project that is open; ${{ open: 'opening another', new: 'starting a new one', copy: 'copying it' }[action]} is the designer's step.`);
      }
      // Dropping unsaved changes cannot be undone, so it is the person's step, like accepting an export.
      if (discard && !person) throw new Error(`project: the agent cannot drop unsaved changes. Save first (action save), or ask the person to run "${action === 'new' ? `new ${name ?? 'NAME'}` : `open ${project ?? 'NAME'}`} --discard".`);
      if (action === 'accept' && !person) throw new Error('project: accepting an export writes a file outside the editor, so only the person accepts it (the Accept button, or "accept $p3").');
      if ((action === 'delete' || action === 'free') && !person) throw new Error(`project: ${action === 'delete' ? 'deleting a project' : 'freeing storage'} is the person's step; ask them to run "${action === 'delete' ? `delete ${project ?? 'NAME'}` : 'storage free'}".`);
      switch (action) {
        case 'save': return f.save();
        case 'copy': return f.saveAs({ familyName: name });
        case 'list': return f.list();
        case 'open': return f.open({ project, ...(discard ? { discard } : {}) });
        case 'new': {
          // The model often sends empty fields for "use the default"; a person's typed empty value is passed on, so newFamily can say what is wrong.
          const given = (/** @type {unknown} */ v) => (person ? v != null : !!v);
          return f.newFamily({ familyName: name, ...(given(master) ? { master } : {}), ...(given(unitsPerEm) ? { unitsPerEm } : {}), ...(given(chars) ? { chars } : {}), ...(discard ? { discard } : {}) });
        }
        case 'delete': return f.remove({ project, permanently: !!permanently });
        case 'storage': return f.storage();
        case 'free': return f.freeStorage();
        case 'export': return f.export({
          format, only, keepOverlaps, omitSkipped, autohint,
          ...(masters ? { masters } : {}),
          // The agent's export waits for the person; the person's can be direct (the File menu) or a proposal (--propose).
          // A CI run's export is judged on its own row, which writes the files with no proposal (src/core/policy.js).
          ...(readOnly ? { caller: running } : person ? { caller: 'person', propose: !!propose, ...(direct ? { direct } : {}) } : { caller, propose: true }),
        });
        case 'accept': return f.accept(id);
        case 'checkpoint': return f.checkpoint({ name, why });
        case 'checkpoints': return f.checkpoints();
        case 'restore': return f.restore({ checkpoint: name, caller, turn, hold, replay });
        default: throw new Error(`project: action is save, copy, list, open, new, delete, storage, free, export, accept, checkpoint, checkpoints or restore, not ${action}`);
      }
    },
    /**
     * Derived italic recipes (issue #85), through the files service: list, set, clear and preview.
     * A recipe is a font setting that only export reads; no drawing changes. Set and clear are one
     * undo step each (issue #60), and also answer with `restore`, the command that puts the recipe
     * back as it was, for a replayed script.
     * The CLI runs through here too, so a typed line gets the same restore and record.
     * @param {{ action?: string, target?: string, angle?: number | string, styleName?: string, swaps?: string[], overlap?: string, enabled?: boolean, glyph?: string, styleMapStyleName?: string, postscriptFontName?: string }} [req]
     */
    derive({ action = 'list', target, angle, styleName, swaps, overlap, enabled, glyph, styleMapStyleName, postscriptFontName } = {}) {
      const f = shared.api.files;
      if (!f) throw new Error('derive: no project store is attached to this session.');
      const given = { styleName, swaps, overlap, enabled, styleMapStyleName, postscriptFontName };
      const fields = Object.fromEntries(Object.entries(given).filter(([, v]) => v != null));
      if (action === 'list') return f.derive({ action });
      if (action === 'preview') {
        // The SVGs are for the Italic pane; the model reads the points.
        const { svg, ...r } = f.derive({ action, target, angle, glyph: glyph ?? s.glyph, ...fields });
        return r;
      }
      if (action !== 'set' && action !== 'clear') throw new Error(`derive: action is list, set, clear or preview, not ${action}`);
      const before = f.derive({ action: 'list' }).uprights;
      const r = action === 'set' ? f.derive({ action, target, angle, ...fields }) : f.derive({ action, target });
      if (action === 'clear' && r.cleared == null) return r; // nothing changed, so nothing to restore or record
      // The id, not the style name: an instance can share a master's style name.
      const up = before.find((u) => u.id === target) ?? before.find((u) => u.styleName.toLowerCase() === String(target).toLowerCase());
      const was = up?.recipe ?? null;
      const restore = !was ? `derive clear ${up.id}` : deriveSetLine(up.id, was);
      const line = action === 'set' ? deriveSetLine(up.id, r.recipe) : `derive clear ${up.id}`;
      s.log.push({ tool: 'derive', action, target: up.id, line });
      emit('derive');
      return { ...r, restore };
    },
    /**
     * Skills (src/skills): with a name, the skill's text (steps, rules, the tools it allows);
     * with a query, the skills that match it; with neither, every skill. Read-only. The chat
     * makes a loaded skill active for the rest of the request (src/agent/chat.js).
     * @param {string} name
     * @param {{ query?: string }} [opts]
     */
    skill(name, { query } = {}) {
      const set = s.skills;
      if (name) {
        const k = set.get(name);
        if (!k) {
          const near = set.match(String(name).replace(/-/g, ' ')).slice(0, 3).map((x) => x.name);
          throw new Error(`No skill called "${name}".${near.length ? ` Did you mean ${near.join(', ')}?` : ''} Skills: ${set.list().map((x) => x.name).join(', ') || 'none'}.`);
        }
        return skillText(k);
      }
      const list = query ? set.match(query) : set.list();
      const out = { count: list.length, skills: list.map(({ name: n, description, tags, triggers, tools: tl, ops, effect, source, overrides }) => ({ name: n, description, tags, triggers, tools: tl, ...(ops.length ? { ops } : {}), effect, source, ...(overrides ? { overrides } : {}) })) };
      if (!query && (set.problems.length || set.warnings.length)) out.problems = [...set.problems, ...set.warnings];
      return out;
    },
    /**
     * Write a project skill (.stemma/skills/<name>.md), always as a proposal the
     * person accepts (files.accept): the agent never makes its own instructions
     * active. draft and check are read-only.
     *   draft [name]          the format, the tools and operations, the skills, and the record of
     *                          this session's work; with a name, that skill's current text
     *   check { text }        validate a draft as a save would
     *   create|update { text, why }   delete { name, why }   hold a proposal ($pN)
     * @param {string} action
     * @param {{ text?: string, name?: string, why?: string }} [opts]
     */
    writeSkill(action, { text, name, why } = {}) {
      // A skill proposal is a file the designer accepts; a caller that changes nothing (a CI run) has nobody to accept it.
      if (['create', 'update', 'delete'].includes(action) && changesNothing(shared.callerNow())) throw readOnlyRefusal('writeSkill', shared.callerNow(), `${action} a skill file`);
      const set = s.skills;
      const projectFile = (n) => s.projectSkills.find((f) => f.path.replace(/^.*\//, '') === `${n}.md`) ?? null;
      if (action === 'draft') return skillDraft(name);
      if (action === 'check') {
        if (typeof text !== 'string' || !text.trim()) throw new Error('writeSkill check: give text, the whole skill file (frontmatter and body).');
        const r = checkWrittenSkill(text, { words: s.words });
        if (r.problems.length) throw new Error(`The skill has ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}:\n- ${r.problems.join('\n- ')}`);
        const { body, ...rec } = r.record;
        return { ok: true, ...rec, bodyChars: body.length, existing: set.get(rec.name)?.source ?? null, warnings: r.warnings };
      }
      if (!['create', 'update', 'delete'].includes(action)) throw new Error(`writeSkill: action is draft, check, create, update or delete, not ${action}`);
      if (!why || !String(why).trim()) throw new Error(`writeSkill ${action}: give why, one line in the designer's words; it labels the proposal.`);
      let rec = null, skillName = name;
      if (action !== 'delete') {
        if (typeof text !== 'string' || !text.trim()) throw new Error(`writeSkill ${action}: give text, the whole skill file (frontmatter and body).`);
        const r = checkWrittenSkill(text, { words: s.words });
        if (r.problems.length) throw new Error(`Nothing was proposed. The skill has ${r.problems.length} problem${r.problems.length === 1 ? '' : 's'}:\n- ${r.problems.join('\n- ')}`);
        rec = r.record;
        skillName = rec.name;
      } else if (!skillName) throw new Error('writeSkill delete: give name, the project skill to delete.');
      const file = projectFile(skillName);
      const builtIn = set.get(skillName)?.source === 'built-in' || set.get(skillName)?.overrides === 'built-in';
      if (action === 'create' && file) throw new Error(`There is already a project skill called ${skillName}. Use update to change it, or pick another name.`);
      if (action === 'create' && builtIn) throw new Error(`${skillName} is a built-in skill. Use update to replace it with a project copy, or pick another name.`);
      if (action === 'update' && !file && !builtIn) throw new Error(`No skill called ${skillName} to update. Use create. Skills: ${set.list().map((k) => k.name).join(', ')}.`);
      if (action === 'delete' && !file) throw new Error(builtIn ? `${skillName} is a built-in skill; only project skills can be deleted. Update it to replace it with a project copy.` : `No project skill called ${skillName}. Project skills: ${s.projectSkills.map((f) => f.path.replace(/^.*\//, '').replace(/\.md$/, '')).join(', ') || 'none'}.`);
      const other = [...s.exports.values()].find((p) => p.kind === 'skill' && p.name === skillName);
      const before = file?.text ?? (action === 'update' ? builtinText(skillName) : null);
      const newText = action === 'delete' ? null : (text.endsWith('\n') ? text : `${text}\n`);
      const replaces = file ? 'project' : builtIn ? 'built-in' : null;
      const id = shared.nextId('$p');
      const p = {
        id, kind: 'skill', action, name: skillName, path: `skills/${skillName}.md`, why: String(why).trim(),
        text: newText, before, baseHash: textHash(file?.text ?? null), replaces,
        record: rec ? { description: rec.description, tags: rec.tags, tools: rec.tools, ops: rec.ops, effect: rec.effect, scope: rec.scope, triggers: rec.triggers } : null,
        lines: lineChanges(before, newText ?? ''),
        diff: action === 'update' ? lineDiff(before, newText) : null,
        notes: [
          ...(other ? [`${other.id} also changes ${skillName}; accepting one makes the other stale.`] : []),
          ...(action === 'delete' && builtIn ? [`Deleting this project copy brings back the built-in ${skillName}.`] : []),
          ...(action === 'update' && !file ? [`This project copy will replace the built-in ${skillName} in this project.`] : []),
        ],
      };
      s.exports.set(id, { ...p, caller: shared.callerNow() });
      s.log.push({ tool: 'writeSkill', proposal: id, action, name: skillName, by: shared.callerNow() });
      emit('proposal');
      return {
        proposal: id, action, name: skillName, why: p.why, replaces, ...(p.record ?? {}), lines: p.lines,
        ...(p.notes.length ? { notes: p.notes } : {}),
        accept: `Only the designer can save it: the Save skill button, or accept ${id}. It is not active until then.`,
      };
    },
  };
}
