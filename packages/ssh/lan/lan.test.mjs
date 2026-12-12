/** Tests use isolated storage, synthetic account IDs, and paired local pipes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { runLan } from './index.mjs';
import { incomingPeer, parseTarget, pinAddress } from './transport.mjs';
import { request, respond } from './protocol.mjs';
import { account, parseRequest } from './operations.mjs';

const lan = { eth0: [{ address: '192.168.3.4', netmask: '255.255.255.0', internal: false }] };
const peer = '192.168.3.5';
const identity = 'a'.repeat(64);
async function runtime(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'f-lan-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return { dataDir, getIdentity: async () => identity, ask: async (prompt, cwd) => cwd + ' ' + prompt };
}

async function exchange(context, words, caller = context, intercept) {
  const client = new PassThrough();
  const server = new PassThrough();
  const signal = AbortSignal.timeout(5000);
  const frames = [];
  client.on('data', data => frames.push(JSON.parse(data)));
  server.on('data', data => frames.push(JSON.parse(data)));
  const service = respond({ input: client, output: server, signal }, context, peer);
  try {
    return await request({ input: server, output: client, signal }, caller, words, await account(caller));
  } finally {
    client.end();
    await service;
    server.end();
    intercept?.(frames);
    assert.doesNotMatch(JSON.stringify(frames), new RegExp(identity));
  }
}

test('local CLI defaults to disabled and can disable after logout', async t => {
  const context = await runtime(t);
  assert.deepEqual(await runLan(['status'], context), { code: 0, stdout: '已关闭\n', stderr: '' });
  assert.equal((await runLan(['enable'], context)).code, 0);
  assert.equal((await runLan(['status'], context)).stdout, '已开启\n');
  context.getIdentity = async () => 'b'.repeat(64);
  assert.equal((await runLan(['status'], context)).stdout, '已关闭\n');
  await assert.rejects(exchange(context, ['ping']), /enable/);
  context.getIdentity = async () => { throw Error('private service details'); };
  assert.deepEqual(await runLan(['enable'], context), { code: 1, stdout: '', stderr: '请先在 F 登录 ChatGPT，再检查网络并重试。\n' });
  assert.equal((await runLan(['disable'], context)).code, 0);
  assert.equal((await runLan(['status'], context)).stdout, '已关闭\n');
});

test('requires a private IPv4 peer on the receiving network, not a public, self or routed IP', () => {
  assert.equal(incomingPeer(peer + ' 2345 192.168.3.4 22', lan), peer);
  for (const rejected of [undefined, 'bad', '192.168.3.4', '192.168.4.2', '127.0.0.1', '8.8.8.8', '::1']) {
    assert.throws(() => incomingPeer(rejected + ' 2345 192.168.3.4 22', lan));
    assert.throws(() => pinAddress('hostname host\nport 22\n', [rejected], lan));
  }
  assert.throws(() => incomingPeer(peer + ' 2345 192.168.3.9 22', lan));
});

test('pins the LAN address, preserves the host key name, and refuses SSH option injection', () => {
  const args = parseTarget('test@office:2200');
  for (const arg of ['-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oProxyCommand=none', '-oClearAllForwardings=yes']) {
    assert.ok(args.includes(arg));
  }
  assert.deepEqual(args.slice(-6), ['-l', 'test', '-p', '2200', '--', 'office']);
  assert.deepEqual(pinAddress('hostname node.local\nport 2200\n', ['8.8.8.8', peer], lan),
    ['-oHostName=' + peer, '-oHostKeyAlias=[node.local]:2200']);
  assert.deepEqual(pinAddress('hostname node.local\nport 22\nhostkeyalias example\n', [peer], lan), ['-oHostName=' + peer]);
  for (const bad of ['-V', '-oProxyCommand=malicious', 'a@-X', 'a@@b', 'x;echo', 'x:0', 'x:65536', 'x x', 'a\n']) {
    assert.throws(() => parseTarget(bad));
  }
});

test('disabled or mismatched accounts never receive private request arguments', async t => {
  const context = await runtime(t);
  const secret = 'private prompt';
  const noPrompt = frames => assert.ok(!JSON.stringify(frames).includes(secret));
  await assert.rejects(exchange(context, ['ask', secret], context, noPrompt), /enable/);
  await runLan(['enable'], context);
  const stranger = { ...context, getIdentity: async () => 'b'.repeat(64) };
  await assert.rejects(exchange(context, ['ask', secret], stranger, noPrompt), /工作区/);
  let reads = 0;
  const switched = { ...context, getIdentity: async () => ++reads === 1 ? identity : 'c'.repeat(64) };
  await assert.rejects(exchange(context, ['ask', secret], switched, noPrompt), /工作区/);
});

test('a receiver that disabled access during the handshake does not execute the request', async t => {
  const context = await runtime(t);
  await runLan(['enable'], context);
  let reads = 0;
  let calls = 0;
  context.ask = async () => { calls++; return 'unexpected'; };
  const caller = { ...context, getIdentity: async () => {
    if (++reads === 2) await runLan(['disable'], context);
    return identity;
  } };
  await assert.rejects(exchange(context, ['ask', 'x'], caller), /enable/);
  assert.equal(calls, 0);
});

test('the sender and receiver match, messages persist across reads, and inboxes stay separate', async t => {
  const context = await runtime(t);
  await runLan(['enable'], context);
  assert.equal((await exchange(context, ['ping'])).code, 0);
  const text = '你好\n$HOME & echo "message"';
  assert.equal((await exchange(context, ['send', text])).stdout, '已送达\n');
  await runLan(['disable'], context);
  const first = await runLan(['inbox'], context);
  assert.ok(first.stdout.includes(peer + '\n' + text));
  assert.deepEqual(await runLan(['inbox'], context), first);
  context.getIdentity = async () => 'b'.repeat(64);
  assert.equal((await runLan(['inbox'], context)).stdout, '暂无消息\n');
});

test('ask receives a remote absolute cwd and program arguments stay literal with a nonzero exit', async t => {
  const context = await runtime(t);
  await runLan(['enable'], context);
  const cwd = context.dataDir;
  const result = await exchange(context, ['ask', '--cwd', cwd, 'hello']);
  assert.deepEqual(result, { code: 0, stdout: cwd + ' hello\n', stderr: '' });
  const text = 'a b; $HOME | foo & x\n中文';
  const script = 'process.stdout.write(process.argv[1]);process.stderr.write("note");process.exitCode=19';
  const command = await exchange(context, ['exec', '--cwd', cwd, process.execPath, '-e', script, text]);
  assert.deepEqual(command, { code: 19, stdout: text, stderr: 'note' });
  await assert.rejects(exchange(context, ['ask', '--cwd', '.', 'hello']), /绝对路径/);
});

test('rejects unknown actions, oversized data, malformed payloads and local-only commands on the wire', async t => {
  const context = await runtime(t);
  await runLan(['enable'], context);
  for (const words of [['serve'], ['disable'], ['ask', ''], ['exec', 2], ['send', 'a\0'], ['send', 'a'.repeat(65536)]]) {
    assert.throws(() => parseRequest(words));
  }
  await assert.rejects(exchange(context, ['enable']), /f lan/);
  const bad = await exchange(context, ['exec', 'f-no-such-program-unknown']);
  assert.equal(bad.code, 1);
  const noisy = await exchange(context, ['exec', process.execPath, '-e', 'process.stdout.write("x".repeat(1100000))']);
  assert.equal(noisy.code, 1);
  assert.match(noisy.stderr, /1 MiB/);
  const cancelled = await runLan(['ping', 'example'], { ...context, signal: AbortSignal.abort() });
  assert.match(cancelled.stderr, /取消/);
});

test('serve handles a full CLI round trip over separate process pipes and exits', { timeout: 10000 }, async t => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const context = await runtime(t);
  await runLan(['enable'], context);
  const source = `
    import os from 'node:os';
    import { syncBuiltinESMExports } from 'node:module';
    os.networkInterfaces = () => (${JSON.stringify(lan)});
    syncBuiltinESMExports();
    const { runLan } = await import(${JSON.stringify(new URL('./index.mjs', import.meta.url).href)});
    const result = await runLan(['serve'], {dataDir: process.argv[1], getIdentity: async () => 'a'.repeat(64)});
    process.exitCode = result.code;
    process.stderr.write(result.stderr);
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source, context.dataDir], {
    env: { ...process.env, SSH_CONNECTION: peer + ' 44800 192.168.3.4 22' }, windowsHide: true, timeout: 8000,
  });
  const done = once(child, 'close');
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    const result = await request({ input: child.stdout, output: child.stdin, signal: AbortSignal.timeout(5000) },
      context, ['send', '来自另一台电脑'], await account(context));
    assert.equal(result.code, 0);
    child.stdin.end();
    assert.deepEqual(await done, [0, null], stderr);
    assert.match((await runLan(['inbox'], context)).stdout, /来自另一台电脑/);
  } finally {
    if (child.exitCode === null) child.kill();
    await done;
  }
});

test('system OpenSSH parses both command lines without connecting or loading user configuration', async t => {
  const { execFileSync } = await import('node:child_process');
  const { existsSync } = await import('node:fs');
  let ssh = '/usr/bin/ssh';
  if (process.platform === 'win32') ssh = join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe');
  if (!existsSync(ssh)) return t.skip('OpenSSH client not installed');
  const args = parseTarget('example@192.168.3.5:2200');
  const print = options => execFileSync(ssh, ['-G', '-F', 'none', ...options], { encoding: 'utf8', windowsHide: true });
  const config = print(args);
  const pinned = pinAddress(config, [peer], lan);
  const final = print([...pinned, ...args, 'f lan serve']);
  assert.match(final, /^hostname 192\.168\.3\.5$/m);
  assert.match(final, /^port 2200$/m);
  assert.match(final, /^stricthostkeychecking (true|yes)$/m);
  assert.match(final, /^batchmode (true|yes)$/m);
  assert.throws(() => pinAddress(config + '\ncontrolpath /tmp/private.sock\n', [peer], lan));
  assert.throws(() => pinAddress(config + '\nproxyjump somewhere\n', [peer], lan));
});

test('serve rejects forged client responses and never invokes F', async t => {
  const context = await runtime(t);
  await runLan(['enable'], context);
  const input = new PassThrough();
  const output = new PassThrough();
  const frames = [];
  let called = false;
  context.ask = async () => { called = true; return ''; };
  output.on('data', data => {
    const frame = JSON.parse(data);
    frames.push(frame);
    if (frame.server) input.write(JSON.stringify({ words: ['ask', 'private'], proof: 'f'.repeat(64) }) + '\n');
  });
  const service = respond({ input, output, signal: AbortSignal.timeout(1000) }, context, peer);
  input.write(JSON.stringify({ client: 'a'.repeat(64) }) + '\n');
  await service;
  assert.equal(called, false);
  assert.match(frames[1].error, /账号/);
});

test('receiver cancels an active F request if its SSH input closes', async t => {
  const context = await runtime(t);
  await runLan(['enable'], context);
  const client = new PassThrough();
  const server = new PassThrough();
  let cancelled = false;
  context.ask = async (prompt, cwd, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => { cancelled = true; reject(signal.reason); }, { once: true });
    client.end();
  });
  const signal = AbortSignal.timeout(3000);
  const service = respond({ input: client, output: server, signal }, context, peer);
  const active = request({ input: server, output: client, signal }, context, ['ask', 'test'], await account(context));
  await assert.rejects(active, /未返回结果/);
  await service;
  assert.equal(cancelled, true);
});
