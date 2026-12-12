/** Keyless Pi worker tests with temporary F credentials and sessions. */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get, Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { AssistantMessageEventStream, getCurrentTools } from '@earendil-works/pi-ai';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { ask, getIdentity, login } from './index.mjs';
import { instruction, refusal } from '../../../packages/agent-bus/agent/control.mjs';

async function fixture(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'f-portable-'));
  const previous = { ...process.env };
  const agent = path.join(dir, 'agent');
  await mkdir(agent);
  Object.assign(process.env, {
    HOME: dir, USERPROFILE: dir, F_USER_DATA_DIRECTORY: dir, PI_CODING_AGENT_DIR: agent,
    F_CACHE_DIRECTORY: path.join(dir, 'cache'), PI_OAUTH_CALLBACK_HOST: '127.0.0.1',
  });
  t.after(async () => {
    for (const key of Object.keys(process.env)) if (!(key in previous)) delete process.env[key];
    Object.assign(process.env, previous);
    await rm(dir, { recursive: true, force: true, maxRetries: 4 });
  });
  const save = async (access, accountId = 'workspace') => writeFile(path.join(agent, 'auth.json'), JSON.stringify({
    gpt: { type: 'oauth', expires: Date.now() + 3600000, accountId, access, refresh: 'fixture' },
  }));
  return { dir, agent, save };
}

test('LAN identity uses a signed OpenAI token, matches one user and workspace and rejects tampering', async t => {
  const { save, dir } = await fixture(t);
  const { privateKey, publicKey } = await generateKeyPair('RS256');
  const token = (user, account = 'workspace', expiry = '1h') =>
    new SignJWT({ 'https://api.openai.com/auth': { chatgpt_account_id: account } })
      .setProtectedHeader({ alg: 'RS256', kid: 'fixture' }).setSubject(user).setExpirationTime(expiry)
      .setAudience('https://api.openai.com/v1').setIssuer('https://auth.openai.com').sign(privateKey);
  const key = await exportJWK(publicKey);
  const request = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), 'https://auth.openai.com/.well-known/jwks.json');
    assert.equal(options.headers.has('Authorization'), false);
    return Response.json({ keys: [{ ...key, kid: 'fixture' }] });
  });
  await assert.rejects(getIdentity(), /ChatGPT/);
  const access = await token('alice');
  await save(access);
  const id = await getIdentity();
  assert.match(id, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(await readFile(path.join(dir, 'cache/openai-signing-keys.json'), 'utf8'), /alice|workspace|refresh/);
  await save(await token('alice', 'workspace', '2h'));
  assert.equal(await getIdentity(), id);
  await save(await token('bob'));
  assert.notEqual(await getIdentity(), id);
  await save(await token('alice', 'other'), 'other');
  assert.notEqual(await getIdentity(), id);
  await save(access, 'other');
  await assert.rejects(getIdentity(), /ChatGPT/);
  await save(await token('alice', 'workspace', 1));
  await assert.rejects(getIdentity(), /ChatGPT/);
  await save(access.slice(0, -20) + 'tamper');
  await assert.rejects(getIdentity(), /ChatGPT/);
  assert.equal(request.mock.callCount(), 1);
});

test('Pi finishes browser sign-in through a loopback callback and stores OAuth locally', async t => {
  const { agent } = await fixture(t);
  const listen = Server.prototype.listen;
  let callback;
  t.mock.method(Server.prototype, 'listen', function (port, host, ready) {
    assert.equal(port, 1455);
    assert.equal(host, '127.0.0.1');
    return listen.call(this, 0, host, () => {
      callback = new URL('http://127.0.0.1:' + this.address().port + '/auth/callback');
      ready();
    });
  });
  const claims = { 'https://api.openai.com/auth': { chatgpt_account_id: 'workspace' } };
  const access = 'fixture.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.fixture';
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    assert.equal(String(url), 'https://auth.openai.com/oauth/token');
    assert.equal(new URLSearchParams(request.body).get('code'), 'fixture');
    return Response.json({ access_token: access, refresh_token: 'fixture', expires_in: 3600 });
  });
  await login({ signal: AbortSignal.timeout(5000), onUrl(url) {
    callback.searchParams.set('state', new URL(url).searchParams.get('state'));
    callback.searchParams.set('code', 'fixture');
    return new Promise((resolve, reject) => {
      get(callback, response => { response.resume(); resolve(); }).on('error', reject);
    });
  } });
  const auth = JSON.parse(await readFile(path.join(agent, 'auth.json'), 'utf8'));
  assert.equal(auth.gpt.type, 'oauth');
  assert.equal(auth.gpt.accountId, 'workspace');
});

test('browser sign-in emits only the OpenAI URL and cancellation releases the callback server', async t => {
  await fixture(t);
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network call'); });
  const controller = new AbortController();
  let url;
  await assert.rejects(login({ signal: controller.signal, onUrl(value) {
    url = new URL(value);
    controller.abort();
  } }), { name: 'AbortError' });
  assert.equal(url.origin, 'https://auth.openai.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'http://localhost:1455/auth/callback');
});

function answer(model, text) {
  const stream = new AssistantMessageEventStream();
  const message = {
    role: 'assistant', content: [{ type: 'text', text }], model: model.id, api: model.api,
    provider: model.provider, timestamp: Date.now(), stopReason: 'stop',
    usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  };
  stream.push({ type: 'start', partial: message });
  stream.push({ type: 'text_delta', contentIndex: 0, delta: text, partial: message });
  stream.push({ type: 'done', reason: 'stop', message });
  stream.end();
  return stream;
}

test('Pi and F stream a reply, persist the active conversation and resume with its board', async t => {
  const { save, dir } = await fixture(t);
  await save('fixture');
  const requests = [];
  t.mock.method(globalThis, 'fetch', async () => { throw Error('Unexpected network call'); });
  t.mock.method(ModelRuntime.prototype, 'streamSimple', (model, context) => {
    requests.push({ model, context });
    return answer(model, '完成');
  });
  const boardDir = path.join(dir, 'boards', '项目', 'conversations', 'one');
  const chunks = [];
  const result = await ask('第一问', dir, undefined, { boardDir, onDelta: value => chunks.push(value) });
  assert.deepEqual(chunks, ['完成']);
  assert.equal(result.text, '完成');
  assert.equal(requests[0].model.provider, 'gpt');
  assert.equal(requests[0].model.id, 'gpt-6.2-sol');
  const tools = getCurrentTools(requests[0].context.messages).map(item => item.name);
  assert.ok(tools.includes('bus'));
  assert.ok(tools.includes(process.platform === 'win32' ? 'powershell' : 'bash'));
  const next = await ask('第二问', dir, undefined, { boardDir, sessionFile: result.sessionFile });
  assert.equal(next.sessionFile, result.sessionFile);
  assert.match(JSON.stringify(requests[1].context.messages), /第一问/);
  assert.match(await readFile(next.sessionFile, 'utf8'), /第二问/);
  await assert.rejects(ask('错项目', boardDir, undefined, { sessionFile: next.sessionFile }), /对话/);
  await assert.rejects(ask('已取消', dir, AbortSignal.abort()), { name: 'AbortError' });
  assert.equal(requests.length, 2);
  const stop = new AbortController();
  await assert.rejects(ask('停止测试', dir, stop.signal, { boardDir, onDelta: () => stop.abort() }),
    { name: 'AbortError' });
  assert.equal(requests.length, 3);
  await assert.rejects(readFile(path.join(dir, 'auth/codebuddy/cbc/product.json')), { code: 'ENOENT' });
});

test('PowerShell honors read-only and local-only instructions', () => {
  for (const text of ['只提交，不要推送', '/plan 计划']) {
    assert.ok(refusal(instruction(text), 'powershell', { command: 'git push' }, os.tmpdir()));
  }
});
