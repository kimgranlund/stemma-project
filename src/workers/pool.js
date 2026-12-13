// A small pool of module Web Workers. Size: hardwareConcurrency - 1, at most 4.
// Tasks queue until a worker is idle. Each task is { type, ... } and resolves
// with the worker's result.

export function defaultPoolSize() {
  const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
  return Math.max(1, Math.min(4, hc - 1));
}

const defaultFactory = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });

/**
 * onError({ message, name, stack, task, worker }): a task that failed in a worker, or a worker that crashed.
 * @param {{ size?: number, factory?: () => Worker, onError?: (info: { message: string, name?: string, stack?: string, task?: string, worker: number }) => void }} [options]
 */
export function createWorkerPool({ size = defaultPoolSize(), factory = defaultFactory, onError = () => {} } = {}) {
  const report = (info) => { try { onError(info); } catch { /* a reporter must not break the pool */ } };
  const workers = [];
  const idle = [];
  const queue = [];
  const pending = new Map();
  let nextId = 1;

  for (let i = 0; i < size; i++) {
    const w = factory();
    w.onmessage = (event) => {
      const { id, ok, result, error } = event.data;
      const job = pending.get(id);
      pending.delete(id);
      idle.push(w);
      pump();
      if (!job) return;
      if (ok) job.resolve(result);
      else {
        report({ message: error.message, name: error.name, stack: error.stack, task: job.task?.type, worker: workers.indexOf(w) + 1 });
        job.reject(Object.assign(new Error(error.message), { name: error.name }));
      }
    };
    w.onerror = (event) => {
      report({ message: event.message ?? 'worker error', name: 'WorkerError', stack: event.filename ? `at ${event.filename}:${event.lineno}:${event.colno}` : undefined, task: [...pending.values()].find((j) => j.worker === w)?.task?.type, worker: workers.indexOf(w) + 1 });
      for (const [id, job] of pending) if (job.worker === w) { pending.delete(id); job.reject(new Error(event.message ?? 'worker error')); }
    };
    workers.push(w);
    idle.push(w);
  }

  function pump() {
    while (idle.length && queue.length) {
      const w = idle.shift();
      const job = queue.shift();
      job.worker = w;
      pending.set(job.id, job);
      w.postMessage({ id: job.id, task: job.task }, job.transfer ?? []);
    }
  }

  return {
    size,
    run(task, transfer = []) {
      return new Promise((resolve, reject) => {
        queue.push({ id: nextId++, task, transfer, resolve, reject });
        pump();
      });
    },
    get busy() { return pending.size; },
    get queued() { return queue.length; },
    terminate() { for (const w of workers) w.terminate?.(); workers.length = 0; idle.length = 0; },
  };
}
