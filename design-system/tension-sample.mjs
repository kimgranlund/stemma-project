// Make the original guide font in a fresh folder for a CLI exercise.
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNodeFS } from '../bin/host.mjs';
import { createSampleFont } from '../src/data/sampleFont.js';
import { saveProject } from '../src/store/project.js';

const folder = await mkdtemp(join(tmpdir(), 'stemma-tension-'));
const { root } = await saveProject(createNodeFS(folder), createSampleFont());
console.log(join(folder, root));
