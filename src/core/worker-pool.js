import os from 'node:os';
import { Worker } from 'node:worker_threads';
import { ObfuscationError } from './errors.js';

export function createPool({
  limit = Math.max(1, Math.min(4, os.availableParallelism() - 1)),
  queueLimit = 32,
  timeout = 30000,
  queueTimeout = 30000,
  entry = new URL('./obfuscate-worker.js', import.meta.url),
} = {}) {
  const queue = [];
  const slots = new Set();

  function spawn() {
    const worker = new Worker(entry, { resourceLimits: { maxOldGenerationSizeMb: 256 } });
    const slot = { worker, task: null };
    slots.add(slot);
    worker.on('message', msg => {
      const task = slot.task;
      if (!task || slot.stopping) return;
      clearTimeout(task.timer);
      slot.task = null;
      worker.unref();
      if (msg.error != null) task.reject(new ObfuscationError(msg.code, msg.error, msg.position));
      else task.resolve(msg.result !== undefined ? msg.result : msg.code);
      pump();
    });
    worker.on('error', () => stop(slot, 'WORKER_FAILED'));
    worker.on('exit', () => {
      slots.delete(slot);
      clearTimeout(slot.task?.timer);
      slot.task?.reject(new ObfuscationError('WORKER_FAILED', 'Worker exited unexpectedly'));
      pump();
    });
    return slot;
  }

  function stop(slot, code) {
    if (slot.stopping) return;
    slot.stopping = true;
    clearTimeout(slot.task?.timer);
    slot.task?.reject(new ObfuscationError(code, code === 'TASK_TIMEOUT' ? 'Processing timed out' : 'Worker failed'));
    slot.task = null;
    void slot.worker.terminate();
  }

  function pump() {
    while (queue.length) {
      let slot = [...slots].find(s => !s.task && !s.stopping);
      if (!slot && slots.size >= limit) return;
      const task = queue.shift();
      clearTimeout(task.waitTimer);
      try {
        slot ??= spawn();
        slot.worker.ref();
        slot.task = task;
        task.timer = setTimeout(() => stop(slot, 'TASK_TIMEOUT'), timeout);
        slot.worker.postMessage(task.payload);
      } catch (err) {
        if (slot) stop(slot, 'WORKER_FAILED');
        else task.reject(new ObfuscationError('WORKER_FAILED', 'Cannot start worker'));
      }
    }
  }

  return payload => new Promise((resolve, reject) => {
    if (queue.length >= queueLimit) return reject(new ObfuscationError('BUSY', 'Processing queue full'));
    const task = { payload, resolve, reject };
    task.waitTimer = setTimeout(() => {
      const index = queue.indexOf(task);
      if (index < 0) return;
      queue.splice(index, 1);
      reject(new ObfuscationError('BUSY', 'Queue wait expired'));
    }, queueTimeout);
    queue.push(task);
    pump();
  });
}

export const runInWorker = createPool();
