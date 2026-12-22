// Keep the designer's tasks distinct from the lower-level capabilities they draw on.
import { registry } from '../src/kernel/index.js';
import { measures } from '../src/measure/index.js';
import { treatments } from '../src/treatments/index.js';
import { EXPORT_FORMATS } from '../src/export/formats.js';
import { vocab } from '../src/vocab/index.js';
import { uiManifest } from '../src/ui/uiManifest.js';
import { PANELS } from '../src/ui/panels/index.js';
import { VIEW_PARTS } from '../src/core/scenes.js';
import { outlineEntries } from './outline-entries.js';
import { balanceEntries } from './balance-entries.js';
import { fontEntries, proposedEntries } from './font-entries.js';

export const guides = [...outlineEntries, ...balanceEntries, ...fontEntries, ...proposedEntries];
const manifest = uiManifest(PANELS);
const types = { scenes: 'Scene', panes: 'Left rail', tabs: 'Right pane', tools: 'Canvas tool', modes: 'Mode' };
const interfaces = Object.entries(types).flatMap(([type, group]) => manifest[type].map(item => {
  const { id, label, title, key, cli, reads, subpanes } = item;
  const parent = manifest.panes.find(p => p.id === item.group);
  const labels = subpanes?.map(sub => manifest.panes.find(p => p.id === sub).label);
  return {
    id: type + '/' + id, group, status: 'Interface', name: label + (labels ? ' group' : ''),
    where: [group, parent?.label, label, key].filter(Boolean).join(' → '),
    action: title, terms: id, source: 'src/ui/uiManifest.js',
    look: [labels && 'Contains ' + labels.join(', '), cli, reads && 'Agent reads via ' + reads.join(', ')].filter(Boolean).join(' · '),
  };
}));
for (const { id, label } of VIEW_PARTS) interfaces.push({
  id: 'view/' + id, group: 'View', status: 'Interface', name: label, where: 'View → ' + label,
  action: 'Show or hide this part of the canvas without changing the font.',
  look: 'scene show ' + id + ' on|off', source: 'src/core/scenes.js',
});

function opSource(name, namespace) {
  if (namespace === 'treatment' || name === 'removeOverlap') return 'src/treatments/ops.js';
  const file = name.endsWith('Intermediate') ? 'intermediate' : name === 'convertPathsToShadow' ? 'extrude' : namespace;
  return 'src/ops/' + file + '.js';
}
const aliases = Object.entries(registry.aliases());
const operations = registry.list().map(({ name }) => {
  const { namespace, summary, scope, effects, masters, example, args } = registry.describe(name);
  const names = aliases.filter(([, target]) => target === name).map(([alias]) => alias);
  const flags = [effects.structural && 'structural', effects.destructive && 'destructive'].filter(Boolean);
  const inputs = Object.keys(args.properties ?? {}).map(k => args.required?.includes(k) ? k : k + '?');
  return {
    id: 'operation/' + name, group: namespace, status: 'Operation', name, source: opSource(name, namespace),
    where: [scope, 'master scope ' + masters, ...flags].join(' · '),
    action: summary, look: [inputs.length && 'Inputs (? optional) — ' + inputs.join(', '), names.length && 'Aliases — ' + names.join(', ')].filter(Boolean).join(' · '),
    terms: [vocab.get(name)?.prefLabel, ...vocab.get(name)?.altLabel ?? []].join(' '),
    example: { op: name, args: example },
  };
});
const properties = Object.entries(measures).map(([name, m]) => {
  const term = vocab.get(name);
  return {
    id: 'measure/' + name, group: 'Measurement', status: 'Measure', name, source: 'src/measure/index.js',
    where: [...m.of, m.unit].join(' · '), action: term.definition, look: term.prefLabel, terms: term.altLabel.join(' '),
  };
});
const cuts = Object.values(treatments).map(t => ({
  id: 'treatment/' + t.id, group: 'Construction', status: 'Treatment', name: t.label, where: t.appliesTo,
  action: t.summary, look: 'Parameters — ' + Object.keys(t.params.properties).join(', '),
  terms: 'cuts ' + t.targetKind, source: 'src/treatments/' + t.id + '.js',
}));
const formats = Object.entries(EXPORT_FORMATS).map(([id, item]) => ({
  id: 'format/' + id, group: 'Production', status: 'Format', name: item.label,
  where: 'Export · ' + id, action: item.summary, source: 'src/export/formats.js',
}));
export const references = [...interfaces, ...operations, ...properties, ...cuts, ...formats];
