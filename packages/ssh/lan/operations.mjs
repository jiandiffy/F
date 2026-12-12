/** One receiving account per OS user. Messages remain separate across account changes. */
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, rm } from 'node:fs/promises';
import { isIPv4 } from 'node:net';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { atomicJSON } from '../../data-base/agent/store.mjs';

const usage = `f lan enable | disable | status | inbox
f lan ping <host>
f lan send <host> <message>
f lan ask <host> [--cwd <path>] <prompt>
f lan exec <host> [--cwd <path>] <program> [args...]
使用同一子网的 SSH 别名或 user@host:port。接收端开启后可用 SSH 用户权限运行程序。`;
const outputLimit = 1024 * 1024;
const ok = stdout => ({ code: 0, stdout, stderr: '' });
const key = identity => createHash('sha256').update('f-lan-v1:' + identity).digest('hex');

/**
 * @param {object} context F runtime including the local ChatGPT identity provider.
 * @returns {Promise<string>} Stable account comparison value, never an OAuth token.
 */
export async function account(context) {
  const identity = await context.getIdentity().catch(() => null);
  if (typeof identity !== 'string' || identity.length < 32) throw Error('请先在 F 登录 ChatGPT，再检查网络并重试。');
  return key(identity);
}

function directory(context) {
  return join(context.dataDir, 'applications', 'ssh', 'global', 'lan');
}

async function enabled(context) {
  try {
    const value = JSON.parse(await readFile(join(directory(context), 'enabled.json'), 'utf8'));
    if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw Error();
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw Error('无法读取接收设置，请用 f lan disable 关闭后重新开启。');
  }
}

/**
 * @param {object} context Local F runtime.
 * @returns {Promise<string>} Identity authorized on this receiver, rechecked before execution.
 */
export async function receiver(context) {
  const allowed = await enabled(context);
  if (!allowed || allowed !== await account(context)) throw Error('请在目标设备登录 ChatGPT 并运行 f lan enable。');
  return allowed;
}

async function inbox(context) {
  const folder = join(directory(context), await account(context));
  const entries = await readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const files = entries.filter(file => /^\d+-[a-f0-9-]+\.json$/.test(file)).sort().reverse().slice(0, 50);
  const messages = [];
  for (const file of files) {
    const { at, from, text } = JSON.parse(await readFile(join(folder, file), 'utf8'));
    if (!isIPv4(from) || !Number.isFinite(Date.parse(at)) || typeof text !== 'string') throw Error('收件箱中的消息格式有误。');
    messages.push(`${new Date(at).toISOString()}  ${from}\n${stripVTControlCharacters(text)}\n`);
  }
  return ok(messages.join('\n') || '暂无消息\n');
}

/**
 * @param {string} action A local CLI command with no arguments.
 * @param {object} context F runtime.
 * @returns {Promise<object>} CLI response. Disabling always works without login.
 */
export async function local(action, context) {
  const folder = directory(context);
  const file = join(folder, 'enabled.json');
  switch (action) {
    case undefined:
    case 'help':
    case '--help': return ok(usage + '\n');
    case 'enable': {
      const identity = await account(context);
      await atomicJSON(file, identity);
      return ok('已开启。允许同账号通过局域网 SSH 收发消息、调用 F 和运行本机程序。\n');
    }
    case 'disable':
      await rm(file, { force: true });
      return ok('已关闭\n');
    case 'status': {
      const allowed = await enabled(context);
      if (!allowed) return ok('已关闭\n');
      if (allowed !== await account(context)) return ok('已关闭\n');
      return ok('已开启\n');
    }
    case 'inbox': return inbox(context);
    default: throw Error(usage);
  }
}

/**
 * @param {string[]} words Action and arguments, with SSH destination removed.
 * @returns {{action:string, args:string[], cwd?:string}} Validated remote operation.
 */
export function parseRequest(words) {
  if (!Array.isArray(words) || words.length > 256 ||
      !words.every(word => typeof word === 'string' && !word.includes('\0'))) throw Error(usage);
  if (Buffer.byteLength(JSON.stringify(words)) > 65536) throw Error('请求不能超过 64 KiB。');
  const [action, ...args] = words;
  let cwd;
  if ((action === 'exec' || action === 'ask') && args[0] === '--cwd') {
    args.shift();
    cwd = args.shift();
    if (!cwd) throw Error(usage);
  }
  if (action === 'ping' && !args.length) return { action, args };
  if (args[0]?.trim() && (action === 'exec' || (['send', 'ask'].includes(action) && args.length === 1))) {
    return { action, args, cwd };
  }
  throw Error(usage);
}

function execute([program, ...args], cwd, signal) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !/KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL|^SSH_|^F_|^PI_|^NODE_OPTIONS$/i.test(name)));
  return new Promise(resolve => {
    const child = execFile(program, args, {
      shell: false, cwd, signal, env, windowsHide: true, maxBuffer: outputLimit, killSignal: 'SIGKILL',
    }, (error, stdout, stderr) => {
      if (!error) return resolve({ code: 0, stdout, stderr });
      if (Number.isInteger(error.code) && error.code > 0) return resolve({ code: error.code, stdout, stderr });
      let message = '无法启动远端程序，请检查程序路径、工作目录和权限。';
      if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') message = '程序输出超过 1 MiB，已中断。';
      if (signal.aborted) message = '远端程序已取消或超时，执行结果未确认。';
      resolve({ code: 1, stdout: '', stderr: message + '\n' });
    });
    child.stdin?.end();
  });
}

/**
 * @param {object} request Validated remote operation.
 * @param {object} context Receiving runtime with a deadline-bound signal.
 * @param {string} identity Matched and enabled account.
 * @param {string} from Peer address supplied by sshd.
 * @returns {Promise<object>} Program exit status and bounded output.
 */
export async function dispatch({ action, args, cwd = homedir() }, context, identity, from) {
  const { signal } = context;
  signal.throwIfAborted();
  if (!isAbsolute(cwd)) throw Error('请指定远端的绝对路径。');
  switch (action) {
    case 'ping': return ok('已连接，对方登录了同一 ChatGPT 账号。\n');
    case 'send': {
      const folder = join(directory(context), identity);
      const at = new Date();
      await atomicJSON(join(folder, `${at.getTime()}-${randomUUID()}.json`), { at, from, text: args[0] });
      return ok('已送达\n');
    }
    case 'ask': {
      const answer = await context.ask(args[0], cwd, signal).catch(() => {
        throw Error('远端 F 未返回结果，请检查远端工作目录、模型和登录状态。');
      });
      if (Buffer.byteLength(answer) > outputLimit) throw Error('远端 F 的回答超过 1 MiB。');
      return ok(answer + '\n');
    }
    case 'exec': return execute(args, cwd, signal);
    default: throw Error(usage);
  }
}
