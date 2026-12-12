/** ChatGPT picker data. Credentials and arbitrary server metadata never enter the cache. */
import { createHash, randomUUID } from 'node:crypto';
import { watchFile, unwatchFile } from 'node:fs';
import { readFile, mkdir, writeFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import runtimePaths from './runtime-paths.cjs';

const levels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
const accountKey = id => createHash('sha256').update(id).digest('hex');
const catalogPath = paths => path.join(paths.cache, 'chatgpt-models.json');

async function activeAccount(paths) {
  const { AuthStorage } = await import('../node_modules/@earendil-works/pi-coding-agent/dist/core/auth-storage.js');
  const login = await AuthStorage.create(paths.auth).read('gpt');
  return login?.type === 'oauth' && login.accountId ? accountKey(login.accountId) : null;
}

function visibleModels(rows) {
  const models = new Map();
  for (const row of rows) {
    const id = row?.model || row?.id;
    if (row?.hidden || typeof id !== 'string' || !/^[\w.-]{1,120}$/.test(id) || models.has(id)) continue;
    const name = typeof row.displayName === 'string' && /^[^\p{C}]{1,120}$/u.test(row.displayName) ? row.displayName : id;
    const input = row.inputModalities;
    if (Array.isArray(input) && !input.includes('text')) continue;
    const efforts = Array.isArray(row.supportedReasoningEfforts) ? row.supportedReasoningEfforts : [];
    models.set(id, { id, displayName: name, isDefault: row.isDefault === true,
      inputModalities: Array.isArray(input) && input.includes('image') ? ['text', 'image'] : ['text'],
      supportedReasoningEfforts: levels.filter(level => efforts.some(option => option?.reasoningEffort === level))
        .map(reasoningEffort => ({ reasoningEffort })) });
  }
  if (!models.size) throw Error('ChatGPT 未返回可用模型。');
  return [...models.values()].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
}

/** Publish a complete, non-empty picker only if Pi still owns the same login. */
export async function refreshCatalog(run, signal, env = process.env) {
  const paths = runtimePaths.paths(env), file = catalogPath(paths);
  const data = await run('models', signal, async (api, account) => ({
    owner: accountKey(account), models: visibleModels(await api.list('model/list', { includeHidden: false })),
  }), env);
  signal.throwIfAborted();
  await mkdir(paths.cache, { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID();
  try {
    await writeFile(temp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    if (data.owner !== await activeAccount(paths)) throw Error('ChatGPT 账号已切换。');
    signal.throwIfAborted();
    await rename(temp, file);
  } finally { await rm(temp, { force: true }); }
  return data.models.length;
}

/** Resolve the active login's picker through Pi's existing Codex transport. */
export async function catalogModels(bundled, env = process.env) {
  const paths = runtimePaths.paths(env);
  try {
    const data = JSON.parse(await readFile(catalogPath(paths), 'utf8'));
    if (!data.owner || data.owner !== await activeAccount(paths)) return bundled;
    return visibleModels(data.models).map(row => {
      const known = bundled.find(m => m.id === row.id);
      const base = known ?? bundled.find(m => row.id.endsWith('-' + m.id.split('-').at(-1))) ?? bundled.at(-1);
      const efforts = new Set(row.supportedReasoningEfforts.map(option => option.reasoningEffort));
      const thinkingLevelMap = Object.fromEntries(levels.map(level => [level,
        efforts.has(level) ? level : level === 'minimal' && efforts.has('low') ? 'low' : null]));
      return { ...base, id: row.id, name: row.displayName, input: row.inputModalities,
        reasoning: efforts.size > 0, thinkingLevelMap: efforts.size ? thinkingLevelMap : undefined,
        // model/list has neither rates nor context limits for newly released models.
        ...(!known && { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: Math.min(base.contextWindow, 128000), maxTokens: Math.min(base.maxTokens, 32000) }) };
    });
  } catch (error) {
    if (error.code !== 'ENOENT') process.stderr.write('无法加载 ChatGPT 模型缓存，使用内置清单。\n');
    return bundled;
  }
}

/** Keep existing Pi RPC sessions in sync when a separate login terminal updates the picker. */
export function bindCatalog(pi, models, bundled, env = process.env) {
  const paths = runtimePaths.paths(env), files = [catalogPath(paths), paths.auth];
  let dispose;
  pi.on('session_start', async (_event, context) => {
    dispose?.();
    let active = true, pending = Promise.resolve();
    const update = () => {
      pending = pending.then(async () => {
        const next = await catalogModels(bundled, env);
        if (!active) return;
        models.splice(0, models.length, ...next);
        const result = await context.modelRegistry.refresh({ providers: ['gpt'], allowNetwork: false });
        if (result.errors?.has('gpt')) throw result.errors.get('gpt');
        if (active) context.ui.setStatus('f-gpt-models', 'ready');
      }).catch(() => {
        if (active) context.ui.notify('模型列表未更新，请重试。', 'error');
      });
      return pending;
    };
    for (const file of files) watchFile(file, { persistent: false, interval: 350 }, update);
    dispose = () => {
      active = false;
      for (const file of files) unwatchFile(file, update);
    };
    await update();
  });
  pi.on('session_shutdown', () => dispose?.());
}
