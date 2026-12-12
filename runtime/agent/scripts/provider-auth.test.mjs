import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, stat, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { EventEmitter } from 'node:events';
import registerModelSources from '../adapters/sources.ts';
import { codebuddyCredentialUsable, codebuddyAuthFile, codebuddyStatus, providerStatus, saveDPKey, readTerminalInput } from './provider-auth.mjs';
import runtimePaths from './runtime-paths.cjs';
import profiles from './codebuddy-profile.cjs';
import { catalogModels, refreshCatalog } from './gpt-catalog.mjs';
import { withCodex } from './codex-client.mjs';
import { spawn } from 'node:child_process';

test('the GPT login source exposes GPT-6.2 Sol alongside existing models', async () => {
  const providers = new Map();
  const cache = await mkdtemp(path.join(os.tmpdir(), 'f-gpt-fallback-'));
  try {
    await registerModelSources({ registerProvider: provider => providers.set(provider.id, provider) }, { F_CACHE_DIRECTORY: cache });
  } finally { await rm(cache, { recursive: true }); }
  const gpt = providers.get('gpt');
  assert.ok(gpt.auth.oauth);
  const models = gpt.getModels();
  assert.ok(models.some(model => model.id === 'gpt-6.1-sol'));
  const currentSol = models.filter(model => model.id === 'gpt-6.2-sol');
  assert.equal(currentSol.length, 1);
  assert.equal(currentSol[0].provider, 'gpt');
  assert.equal(currentSol[0].api, 'openai-codex-responses');
  assert.equal(currentSol[0].reasoning, true);
  assert.ok(providers.get('dp').getModels().every(model => model.provider === 'dp'));
});

test('login publishes only visible models for the active account and retains the last complete list offline', async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'f-gpt-picker-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const env = { F_CACHE_DIRECTORY: root, PI_CODING_AGENT_DIR: root };
  const login = accountId => writeFile(path.join(root, 'auth.json'), JSON.stringify({
    gpt: { type: 'oauth', access: 'fixture_access', accountId, expires: Date.now() + 600000 },
  }));
  await login('account-one');
  const rows = [
    { model: 'old', hidden: true }, { model: 'plain' }, { model: 'plain' },
    { model: 'new', displayName: 'Latest', isDefault: true, inputModalities: ['text', 'image'],
      supportedReasoningEfforts: [{ reasoningEffort: 'high' }], extra: 'never-cache' },
  ];
  const run = (mode, signal, callback) => callback({ list: async (method, params) => {
    assert.equal(method, 'model/list');
    assert.equal(params.includeHidden, false);
    return rows;
  } }, 'account-one');
  const signal = AbortSignal.timeout(5000);
  const bundled = [{ id: 'old', contextWindow: 1000, maxTokens: 500, provider: 'gpt' }];
  assert.equal(await refreshCatalog(run, signal, env), 2);
  const file = path.join(root, 'chatgpt-models.json');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch(await readFile(file, 'utf8'), /fixture_access|account-one|never-cache/);
  const list = await catalogModels(bundled, env);
  assert.deepEqual(list.map(m => m.id), ['new', 'plain']);
  assert.deepEqual(list[0].input, ['text', 'image']);
  assert.equal(list[0].thinkingLevelMap.high, 'high');
  assert.equal(list[0].thinkingLevelMap.max, null);
  assert.equal(list[1].reasoning, false);
  await assert.rejects(refreshCatalog(async () => { throw Error('offline'); }, signal, env), /offline/);
  assert.deepEqual(await catalogModels(bundled, env), list);
  await login('account-two');
  assert.deepEqual(await catalogModels(bundled, env), bundled);
  await assert.rejects(refreshCatalog(run, signal, env), /账号已切换/);
  await writeFile(file, '{');
  assert.deepEqual(await catalogModels(bundled, env), bundled);
});

test('isolated App Server sends host credentials on stdin, paginates and declines server requests', async () => {
  let directory;
  const start = home => {
    directory = home;
    const source = [
      'const lines = require("node:readline").createInterface({ input: process.stdin });',
      'const send = msg => console.log(JSON.stringify(msg));',
      'let denied = false;',
      'lines.on("line", line => {',
      '  const {method, id, params, error} = JSON.parse(line);',
      '  if (method === "initialize") send({id, result:{}});',
      '  if (method === "account/login/start") {',
      '    if (params.accessToken !== "fixture" || params.chatgptAccountId !== "abc" || params.refreshToken) process.exit(2);',
      '    send({id, result:{type:params.type}});',
      '  }',
      '  if (error && id === 500) denied = true;',
      '  if (method === "model/list") {',
      '    if (!params.cursor) send({id:500,method:"item/commandExecution/requestApproval"});',
      '    send({id, result: {data:[denied ? "second" : "first"], nextCursor:params.cursor ? null : "more"}});',
      '  }',
      '});',
    ].join('\n');
    return spawn(process.execPath, ['-e', source], { cwd: home, env: { HOME: home } });
  };
  const tokens = { accessToken: 'fixture', chatgptAccountId: 'abc' };
  const rows = await withCodex('models', tokens, AbortSignal.timeout(3000), api => api.list('model/list'), start);
  assert.deepEqual(rows, ['first', 'second']);
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  const controller = new AbortController();
  await assert.rejects(withCodex('search', tokens, controller.signal, async api => {
    setTimeout(() => controller.abort(), 10);
    await api.receive();
  }, start));
  await assert.rejects(stat(directory), { code: 'ENOENT' });
});

test('CodeBuddy rejects expired sessions and keeps refreshable regional accounts', () => {
  const now = Date.now();
  assert.equal(codebuddyCredentialUsable({}), false);
  assert.equal(codebuddyCredentialUsable({ auth: { accessToken: 'fixture', expiresAt: now - 1 } }, now), false);
  assert.equal(codebuddyCredentialUsable({ auth: { accessToken: 'fixture', expiresAt: now + 60000 } }, now), true);
  assert.equal(codebuddyCredentialUsable({ auth: { accessToken: 'fixture', expiresAt: now - 1,
    refreshToken: 'fixture-refresh', refreshExpiresAt: now + 60000 } }, now), true);
  assert.equal(codebuddyCredentialUsable({ auth: { accessToken: 'fixture', expiresAt: now - 1,
    refreshToken: 'fixture-refresh', refreshExpiresAt: now - 1 } }, now), false);
});

test('CBC and CBI do not read each other’s login or a personal account', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'f-auth-region-'));
  try {
    const file = codebuddyAuthFile('cbc', home); await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify({ auth: { accessToken: 'fixture', expiresAt: Date.now() + 60000 } }));
    assert.equal(codebuddyStatus('cbc', { home }), true);
    assert.equal(codebuddyStatus('cbi', { home }), false);
    assert.equal((await providerStatus('cbi', { home })).authenticated, false);
    await writeFile(codebuddyAuthFile('cbi', home), '{broken');
    assert.equal(codebuddyStatus('cbi', { home }), false);
  } finally { await rm(home, { recursive: true }); }
});

test('DP saves a validated key privately, preserves GPT, and rejects failed validation without changing the file', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'f-dp-login-'));
  const env = { ...process.env, PI_CODING_AGENT_DIR: path.join(root, 'agent'), F_USER_DATA_DIRECTORY: root };
  const file = path.join(env.PI_CODING_AGENT_DIR, 'auth.json');
  try {
    await mkdir(path.dirname(file));
    await writeFile(file, JSON.stringify({ gpt: { type: 'oauth', access: 'fixture-access', refresh: 'fixture-refresh', expires: Date.now() + 86400000 } }));
    let requested;
    const fetcher = async (url, options) => { requested = { url, options }; return { ok: true, body: { cancel: async () => {} } }; };
    assert.equal(await saveDPKey('sk-test-fixture', { env, fetcher }), file);
    assert.equal(requested.url, 'https://api.deepseek.com/models');
    assert.equal(requested.options.headers.Authorization, 'Bearer sk-test-fixture');
    const value = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(value.dp.key, 'sk-test-fixture'); assert.equal(value.gpt.access, 'fixture-access');
    assert.equal((await stat(file)).mode & 0o777, 0o600);
    assert.equal((await providerStatus('dp', { env, fetcher })).authenticated, true);
    assert.equal((await providerStatus('dp', { env, fetcher: async () => ({ status: 401 }) })).authenticated, false);
    const before = await readFile(file, 'utf8');
    await assert.rejects(saveDPKey('sk-rejected-fixture', { env, fetcher: async () => ({ ok: false, status: 401 }) }), /无效/);
    assert.equal(await readFile(file, 'utf8'), before);
    await assert.rejects(saveDPKey('sk-offline-fixture', { env, fetcher: async () => { throw Error('offline'); } }), /网络/);
    assert.equal(await readFile(file, 'utf8'), before);
  } finally { await rm(root, { recursive: true }); }
});

test('terminal API-key entry never echoes a secret and restores terminal mode after submit or cancellation', async () => {
  class TTY extends EventEmitter { isTTY = true; isRaw = false; setRawMode(value) { this.isRaw = value; } resume() {} pause() {} }
  const input = new TTY(); let output = '';
  const stream = { write(value) { output += value; } };
  const entered = readTerminalInput('API key', { secret: true, input, output: stream });
  input.emit('data', Buffer.from('sk-secret-fixture\r')); assert.equal(await entered, 'sk-secret-fixture');
  assert.equal(output.includes('sk-secret-fixture'), false); assert.equal(input.isRaw, false);
  const cancelled = readTerminalInput('API key', { secret: true, input, output: stream });
  input.emit('data', Buffer.from('sk-cancel-fixture\u0003'));
  await assert.rejects(cancelled, /取消/); assert.equal(input.isRaw, false); assert.equal(output.includes('sk-cancel-fixture'), false);
});

test('bundle caches stay outside signed resources and profile creation never copies account data', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'f-bundle-path-'));
  try {
    const paths = runtimePaths.paths({ F_DISTRIBUTION: 'dmg', F_USER_DATA_DIRECTORY: path.join(home, 'data') }, home);
    assert.equal(paths.cache, path.join(home, 'Library/Caches/F'));
    assert.equal(paths.auth, path.join(home, 'data/agent/auth.json'));
    const directory = profiles.ensureProfile('cbi', { paths });
    const product = JSON.parse(await readFile(path.join(directory, 'product.json'), 'utf8'));
    assert.equal(product.authentication.id, 'fy-pi-cbi'); assert.equal(product.auth, undefined);
    assert.equal((await stat(path.join(directory, 'product.json'))).mode & 0o777, 0o600);
    await writeFile(path.join(directory, 'product.json'), '{"custom":true}');
    profiles.ensureProfile('cbi', { paths });
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'product.json'), 'utf8')), { custom: true });
  } finally { await rm(home, { recursive: true }); }
});
