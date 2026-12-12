/** One isolated Codex App Server per operation. Only F's access token crosses stdin. */
import { spawn } from 'node:child_process';
import { constants, accessSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import network from './network.cjs';

function executable() {
  const applications = ['/Applications', path.join(homedir(), 'Applications')];
  const paths = applications.flatMap(dir => [
    path.join(dir, 'ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'),
    path.join(dir, 'Codex.app/Contents/Resources/codex'),
  ]);
  for (const file of [...paths, '/opt/homebrew/bin/codex', '/usr/local/bin/codex']) {
    try { accessSync(file, constants.X_OK); return file; }
    catch (error) { if (!['ENOENT', 'EACCES', 'ENOTDIR'].includes(error.code)) throw error; }
  }
  throw Error('请安装或更新 Codex CLI。');
}

function launch(home, mode) {
  const env = { HOME: home, CODEX_HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: 'en_US.UTF-8' };
  const routed = network.networkEnv('gpt');
  for (const key of ['HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY']) if (routed[key]) env[key] = routed[key];
  const config = ['shell_tool', 'shell_snapshot', 'plugins', 'memories', 'multi_agent_v2', 'view_image']
    .flatMap(feature => ['--disable', feature]);
  config.push(mode === 'apps' ? '--enable' : '--disable', 'apps',
    mode === 'image' ? '--enable' : '--disable', 'image_generation',
    '-c', mode === 'search' ? 'web_search="live"' : 'web_search="disabled"',
    '-c', 'cli_auth_credentials_store="file"');
  return spawn(executable(), ['app-server', '--listen', 'stdio://', ...config],
    { cwd: home, env, stdio: ['pipe', 'pipe', 'ignore'] });
}

async function* responses(child, signal) {
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity, signal });
  try {
    for await (const line of stream) {
      signal.throwIfAborted();
      if (line.length > 48 * 1024 * 1024) throw Error('Codex 返回内容过大。');
      let message;
      try { message = JSON.parse(line); }
      catch (error) { throw Error('无法读取 Codex 响应。'); }
      if (message?.method && message.id != null) {
        // No server-initiated approval, tool execution or credential handoff.
        child.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Unsupported request' } }) + '\n');
        if (message.method === 'account/chatgptAuthTokens/refresh') throw Error('请在 F 中重新登录 ChatGPT。');
        continue;
      }
      yield message;
    }
  } finally { stream.close(); }
  signal.throwIfAborted();
  throw Error('Codex 连接已断开。');
}

function client(child, home, signal) {
  const messages = responses(child, signal);
  let serial = 0;
  const send = message => {
    signal.throwIfAborted();
    child.stdin.write(JSON.stringify(message) + '\n');
  };
  const receive = async () => (await messages.next()).value;
  const request = async (method, params, onEvent) => {
    const id = ++serial;
    send({ method, params, id });
    while (true) {
      const reply = await receive();
      if (reply.id !== id) { onEvent?.(reply); continue; }
      if (reply.error || reply.result == null) throw Error('Codex 请求失败（' + method + '）。');
      return reply.result;
    }
  };
  const list = async (method, params = {}) => {
    const rows = [], seen = new Set();
    let cursor;
    do {
      if (seen.has(cursor) || seen.size >= 64) throw Error('Codex 列表分页异常。');
      seen.add(cursor);
      const page = await request(method, { ...params, cursor });
      if (!Array.isArray(page.data)) throw Error('Codex 列表格式无效。');
      rows.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    return rows;
  };
  return { home, request, list, receive, send, close: () => messages.return() };
}

/**
 * Run a serial App Server exchange with no project files or inherited login.
 * @param {string} mode Requested feature.
 * @param {object} tokens F-managed short-lived ChatGPT credentials.
 * @param {AbortSignal} signal Caller cancellation and deadline.
 * @param {Function} run Operation to complete before deleting the temporary home.
 * @returns {Promise<unknown>} Operation result.
 */
export async function withCodex(mode, tokens, signal, run, start = launch) {
  signal.throwIfAborted();
  const home = await mkdtemp(path.join(tmpdir(), 'f-codex-'));
  try {
    const child = start(home, mode);
    const stop = () => child.kill('SIGTERM');
    const closed = new Promise(resolve => child.once('close', resolve));
    child.once('error', stop);
    child.stdin.on('error', stop);
    signal.addEventListener('abort', stop, { once: true });
    const api = client(child, home, signal);
    try {
      await api.request('initialize', { clientInfo: { name: 'f_desktop', title: 'F', version: '1.0.0' },
        capabilities: { experimentalApi: true, requestAttestation: false } });
      api.send({ method: 'initialized', params: {} });
      const login = await api.request('account/login/start', { type: 'chatgptAuthTokens',
        accessToken: tokens.accessToken, chatgptAccountId: tokens.chatgptAccountId });
      if (login.type !== 'chatgptAuthTokens') throw Error('Codex 未接受 F 的 ChatGPT 登录。');
      return await run(api);
    } finally {
      signal.removeEventListener('abort', stop);
      child.stdin.end();
      const timer = setTimeout(stop, 600);
      const force = setTimeout(() => child.kill('SIGKILL'), 2000);
      await closed;
      clearTimeout(timer); clearTimeout(force);
      await api.close();
    }
  } finally { await rm(home, { recursive: true, force: true, maxRetries: 3 }); }
}
