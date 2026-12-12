import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createKernel } from '../src/core/kernel.mjs';
import { mountCodex } from '../src/codex/index.mjs';
import { hostedTurn } from '../src/codex/turn.mjs';
import { useApps } from '../src/codex/apps.mjs';

const context = { model: { id: 'test-model', provider: 'gpt' } };
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD38AAAAASUVORK5CYII=';
const image = { type: 'imageGeneration', id: 'image', status: 'completed', result: png };
const server = (items = []) => ({
  home: '/private/fixture',
  async request(method, args) {
    if (method === 'thread/start') {
      assert.equal(args.ephemeral, true);
      assert.equal(args.sandbox, 'read-only');
      assert.deepEqual(args.environments, []);
      return { thread: { id: 'thread' }, modelProvider: 'openai', model: args.model };
    }
    assert.equal(method, 'turn/start');
    this.input = args.input;
    return { turn: { id: 'turn' } };
  },
  async receive() {
    if (items.length) return { method: 'item/completed', params: { threadId: 'thread', item: items.shift() } };
    return { method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } };
  },
});

test('image_gen sends only requested current attachments and saves one conversation-scoped original', async t => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'f-image-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const api = server([image]);
  const prompt = data => ({ type: 'message', message: { role: 'user', content: [{ type: 'image', data, mimeType: 'image/png' }] } });
  const attached = { ...context, sessionManager: { getBranch: () => [prompt('prior'), prompt(png)] } };
  const request = { prompt: 'draw a circle', useAttachedImages: true };
  const reply = await hostedTurn(api, 'image', request, attached, dir);
  assert.equal(api.input.length, 2);
  assert.equal(api.input[1].url, 'data:image/png;base64,' + png);
  assert.match(reply.details.generatedID, /^[a-f0-9-]{36}$/);
  assert.equal(await readFile(path.join(dir, 'generated', reply.details.generatedID + '.png'), 'base64'), png);
  assert.doesNotMatch(JSON.stringify(reply), /base64/);
  await assert.rejects(hostedTurn(server([]), 'image', { prompt: 'test' }, attached, dir), /未返回图片/);
  await assert.rejects(hostedTurn(server([{ ...image, result: 'bad' }]), 'image', request, attached, dir), /PNG/);
  const other = path.join(dir, 'other');
  await mkdir(other);
  await symlink(dir, path.join(other, 'generated'));
  await assert.rejects(hostedTurn(server([image]), 'image', request, attached, other), /目录无效/);
});

test('web_search requires a hosted search event before returning the answer', async () => {
  const answer = { id: 'answer', type: 'agentMessage', text: 'See https://example.org' };
  const api = server([{ type: 'webSearch', id: 'search' }, answer]);
  const reply = await hostedTurn(api, 'search', { query: 'docs' }, context);
  assert.equal(reply.content[0].text, answer.text);
  await assert.rejects(hostedTurn(server([answer]), 'search', { query: 'docs' }, context), /联网搜索/);
});

test('ChatGPT apps exclude disabled tools, require exact tool identity and one confirmation per call', async () => {
  const api = server(), request = api.request.bind(api), signal = AbortSignal.timeout(1500);
  const calls = [];
  const connected = { id: 'books', enabled: true, callable: true };
  api.request = async (method, args) => {
    if (method === 'app/installed') return { apps: [connected, { id: 'disabled', enabled: false, callable: true }] };
    if (method === 'mcpServer/tool/call') {
      calls.push(args);
      return { content: [{ type: 'text', text: 'a book' }] };
    }
    return request(method, args);
  };
  api.list = async () => [{ name: 'codex_apps', tools: {
    read: { name: 'read', _meta: { connector_id: 'books', connector_name: 'Books' }, inputSchema: { type: 'object' } },
    other: { name: 'other', _meta: { connector_id: 'disabled' } },
  } }];
  const run = (args, ctx = context) => useApps(api, args, ctx, signal);
  assert.deepEqual((await run({ action: 'list' })).details, [{ app: 'books', name: 'Books' }]);
  const args = { action: 'call', app: 'books', tool: 'read', arguments: '{"id":1}' };
  await assert.rejects(run({ ...args, app: 'disabled' }), /未连接/);
  await assert.rejects(run({ ...args, tool: 'other' }), /没有此工具/);
  await assert.rejects(run(args), /窗口/);
  const dialog = { ...context, hasUI: true, ui: { confirm: async () => false } };
  await assert.rejects(run(args, dialog), /未授权/);
  assert.deepEqual(calls, []);
  dialog.ui.confirm = async (_, message) => { assert.deepEqual(JSON.parse(message).arguments, { id: 1 }); return true; };
  await run(args, dialog);
  assert.deepEqual(calls, [{ threadId: 'thread', server: 'codex_apps', tool: 'read', arguments: { id: 1 } }]);
});

test('Codex capability rejects alternate providers and aborts live work on unload', async () => {
  const tools = new Map(), ctx = createKernel({ registerTool: tool => tools.set(tool.name, tool),
    getActiveTools: () => [], setActiveTools() {} });
  await mountCodex(ctx, { run: (mode, signal) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }) });
  const run = provider => tools.get('web_search').execute('id', { query: 'docs' }, null, null, { model: { provider } });
  await assert.rejects(run('dp'), /GPT/);
  const stopped = assert.rejects(run('gpt'), { name: 'AbortError' });
  await ctx.fiber.dispose();
  await stopped;
});
