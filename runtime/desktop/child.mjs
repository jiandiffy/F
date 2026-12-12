/** IPC keeps model output, including diagnostics, out of the SSH protocol stream. */
import path from 'node:path';
import { spawn } from 'node:child_process';

const node = path.resolve(import.meta.dirname, '../node/bin', process.platform === 'win32' ? 'node.exe' : 'node');

/**
 * @param {object} request One F operation.
 * @param {AbortSignal} signal Ask the worker to stop before terminating an unresponsive worker.
 * @param {object} handlers Host callbacks for text and browser authorization.
 * @returns {Promise<object>} Worker result after process exit.
 */
export function runWorker(request, signal, handlers = {}) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(node, [path.join(import.meta.dirname, 'worker.mjs')], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let failure, done, timer;
    function cancel() {
      if (child.connected) child.send({ kind: 'cancel' }, () => {});
      timer ??= setTimeout(() => child.kill('SIGKILL'), 8000);
    }
    child.on('error', error => { failure = error; });
    child.on('message', message => {
      if (message.type === 'delta') handlers.onDelta?.(message.text);
      if (message.type === 'url') handlers.onUrl(message.url).catch(error => { failure = error; cancel(); });
      if (message.type === 'error') failure = Error(message.message);
      if (message.type === 'done') done = message;
    });
    child.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      if (failure) reject(failure);
      else if (signal.aborted) reject(Error('已停止，请核对已执行的操作。'));
      else if (!done || code !== 0) reject(Error('F 进程意外退出，请检查安装目录并核对操作结果。'));
      else resolve(done.result);
    });
    signal.addEventListener('abort', cancel, { once: true });
    child.send(request, error => { if (error) { failure = error; cancel(); } });
  });
}
