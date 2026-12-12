/** Optional ChatGPT tools for the active F desktop conversation. */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { objectSchema, stringSchema } from '../core/kernel.mjs';
import { hostedTurn } from './turn.mjs';
import { useApps } from './apps.mjs';

const definitions = [
  {
    mode: 'image', name: 'image_gen', label: '生成图片', timeout: 300000,
    description: 'Generate one image in F using ChatGPT. Use only on a user request for an image. Set useAttachedImages only to edit or reference images attached to the current prompt. The result is displayed automatically.',
    parameters: objectSchema({ prompt: { ...stringSchema, minLength: 1 }, useAttachedImages: { type: 'boolean' } }, ['prompt']),
  },
  {
    mode: 'search', name: 'web_search', label: '联网搜索', timeout: 90000,
    description: 'Search the public web with Codex. Send only the necessary query. Cite the source URLs from the response.',
    parameters: objectSchema({ query: { ...stringSchema, minLength: 1 } }),
  },
  {
    mode: 'apps', name: 'codex_apps', label: 'ChatGPT 应用', timeout: 240000,
    description: 'Use connected ChatGPT apps. list returns available apps, tools takes app ID and optional query, describe takes app ID and tool name. call takes that app, tool and arguments as a JSON object string. Each call needs native user approval. Never retry an unconfirmed action.',
    parameters: objectSchema({ action: { type: 'string', enum: ['list', 'tools', 'describe', 'call'] },
      app: stringSchema, tool: stringSchema, query: stringSchema, arguments: stringSchema }, ['action']),
  },
];

/** Register all Codex tools as a single capability with the same lifetime as the session. */
export async function mountCodex(ctx, { root, run, directory = process.env.F_CONVERSATION_DIR }) {
  // Source builds keep the signed harness in the app and Pi's credential helper next to the launcher.
  const connect = run ?? (async (...args) => {
    const helper = pathToFileURL(path.join(root, 'runtime/agent/scripts/provider-auth.mjs')).href;
    const { runCodex } = await import(helper);
    return runCodex(...args);
  });
  await ctx.plugin({ name: 'f-codex', inject: ['tools', 'systemPrompt'], apply(scope) {
    const lifetime = new AbortController(), pending = new Set();
    scope.effect(() => async () => {
      lifetime.abort();
      await Promise.allSettled([...pending]);
    });
    for (const { mode, timeout, ...definition } of definitions) {
      scope.tools.register({
        ...definition,
        capability: { name: 'codex', description: 'GPT 主对话的联网搜索、生图与已连接的 ChatGPT 应用。' },
        async execute(_id, args, signal, _update, context) {
          if (context.model?.provider !== 'gpt') throw Error('请先选择 GPT 模型。');
          const stop = AbortSignal.any([lifetime.signal, AbortSignal.timeout(timeout), ...(signal ? [signal] : [])]);
          const job = connect(mode, stop, api => mode === 'apps' ? useApps(api, args, context, stop)
            : hostedTurn(api, mode, args, context, directory));
          pending.add(job);
          try { return await job; }
          finally { pending.delete(job); }
        },
      });
    }
    scope.systemPrompt.register('codex', (_event, context) => context.model?.provider === 'gpt'
      ? '用户需要联网搜索、生图或已连接的 ChatGPT 应用时，用 bus 激活 codex。仅在用户明确要求时使用生图额度。应用调用必须逐次确认，不得绕过拒绝或自动重试。'
      : '');
  } });
}
