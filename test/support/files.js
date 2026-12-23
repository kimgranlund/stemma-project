// A session with a files service on a project store in memory, for the files and .glyphs tests.
import { createMemoryFS } from '../../src/store/fs.js';
import { createProjectStore } from '../../src/store/store.js';
import { createFileService } from '../../src/store/files.js';
import { createSampleFont } from '../../src/data/sampleFont.js';
import { createSession } from '../../src/agent/session.js';
import { runCommand } from '../../src/agent/cli.js';

export function setup({ rootFS = createMemoryFS(), clock = 1765465200000, font = createSampleFont() } = {}) {
  const store = createProjectStore(rootFS);
  const session = createSession({ font, glyph: 'n' });
  const downloads = [], told = [];
  let t = clock;
  const files = createFileService({ store, session, download: (bytes, fileName) => downloads.push({ bytes, fileName }), now: () => (t += 1000), newSessionId: () => 'test0001', tell: (message) => { if (message) told.push(message); else told.length = 0; } });
  return { store, session, files, downloads, told, rootFS, run: (line) => runCommand(session, line) };
}

