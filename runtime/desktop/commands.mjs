/** Shared Node entry for the system CLI and the isolated desktop worker. */
import path from 'node:path';
import os from 'node:os';
import { mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import paths from '../agent/scripts/runtime-paths.cjs';
import { boardDirectory } from './board-path.mjs';
import { runWorker } from './child.mjs';
import { runLan } from '../../packages/ssh/lan/index.mjs';

const { root, data, agent, cache, runtimeRoot } = paths.paths();
const bin = path.join(root, 'runtime/node/bin');
Object.assign(process.env, {
  HOME: os.homedir(), F_USER_DATA_DIRECTORY: data, PI_CODING_AGENT_DIR: agent,
  F_CACHE_DIRECTORY: cache, F_SOURCE_ROOT: root,
  PATH: [bin, path.join(runtimeRoot, 'bin'), process.env.PATH].join(path.delimiter),
});
mkdirSync(agent, { recursive: true, mode: 0o700 });

async function prompt(text, cwd, signal, options = {}) {
  const { ask } = await import('../agent/portable/index.mjs');
  const boardDir = options.boardDir || boardDirectory(data, cwd, randomUUID());
  mkdirSync(boardDir, { recursive: true, mode: 0o700 });
  return ask(text, cwd, signal, { ...options, boardDir });
}

/**
 * @param {object} request One operation from CLI or the desktop host.
 * @param {AbortSignal} signal Cancellation for the operation and its children.
 * @param {object} handlers Browser and streaming callbacks for this invocation.
 * @returns {Promise<object|void>} Output for the requested operation.
 */
export async function execute(request, signal, handlers) {
  signal.throwIfAborted();
  switch (request.kind) {
    case 'lan':
      return runLan(request.args, {
        signal, dataDir: data,
        async getIdentity() {
          const { getIdentity } = await import('../agent/portable/auth.mjs');
          return getIdentity();
        },
        async ask(text, cwd, abort) { return (await runWorker({ kind: 'ask', project: cwd, text }, abort)).text; },
      });
    case 'ask':
      return prompt(request.text, request.project, signal, {
        boardDir: request.boardDir, sessionFile: request.sessionFile, onDelta: handlers.onDelta,
      });
    case 'login': {
      const { login } = await import('../agent/portable/auth.mjs');
      return login({ signal, onUrl: handlers.onUrl });
    }
    default: throw Error('未知的 F 操作。');
  }
}
