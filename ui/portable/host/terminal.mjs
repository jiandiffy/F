/** Launch a real interactive system terminal with a native argument vector. */
import path from 'node:path';
import { spawn } from 'node:child_process';
import { parseTarget } from '../../../packages/ssh/lan/transport.mjs';

/**
 * @param {string} cwd Local project.
 * @param {string} [target] Optional system SSH destination.
 * @returns {Promise<void>} Resolves when the terminal process starts.
 */
export async function terminal(cwd, target) {
  const windows = process.platform === 'win32';
  const ssh = windows ? path.join(process.env.SystemRoot, 'System32/OpenSSH/ssh.exe') : '/usr/bin/ssh';
  const args = [];
  if (target !== undefined) {
    if (typeof target !== 'string') throw Error('SSH 地址无效。');
    parseTarget(target);
    const [host, port] = target.split(':');
    if (port) args.push('-p', port);
    args.push('--', host);
  }
  let file;
  if (windows) {
    file = target ? ssh : path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    if (!target) args.push('-NoLogo');
  } else {
    file = '/usr/bin/x-terminal-emulator';
    if (target) args.unshift('-e', ssh);
  }
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd, detached: true, stdio: 'ignore', shell: false });
    child.once('error', cause => reject(Error('未能打开系统终端，请检查终端和 OpenSSH 安装。', { cause })));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}
