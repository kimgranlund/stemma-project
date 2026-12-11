// Module worker entry. Imports the same modules as the main thread, so a
// selector or measure behaves the same wherever it runs.

import { handleTask } from './tasks.js';

self.onmessage = (event) => {
  const { id, task } = event.data;
  try {
    self.postMessage({ id, ok: true, result: handleTask(task) });
  } catch (err) {
    self.postMessage({ id, ok: false, error: { message: err.message, name: err.name, stack: err.stack } });
  }
};
