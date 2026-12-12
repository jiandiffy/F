import { explore, directionsSchema } from './explore.mjs';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { SubagentManager, spawnProvider } from './manager.mjs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { result, objectSchema, stringSchema } from '../../../runtime/harness/src/core/kernel.mjs';

export function snapshotParent(context) {
  const id = context.sessionManager.getSessionId(), file = context.sessionManager.getSessionFile();
  const branch = context.sessionManager.getBranch(), header = context.sessionManager.getHeader();
  return { cwd: context.cwd,
    sessionManager: { getSessionId: () => id, getSessionFile: () => file, getBranch: () => branch, getHeader: () => header } };
}

export async function mountSubagents(ctx, options) {
  await ctx.plugin({ name: 'f-subagents', inject: ['host', 'tools', 'systemPrompt'], apply(ctx) {
    const manager = new SubagentManager(ctx, options);
    manager.registerProvider(spawnProvider);
    manager.registerProvider({ ...spawnProvider, name: 'fork', inheritsParentContext: true,
      async start({ cli, entry, cwd, env, parent, onEvent }) {
        // Preserve the exact Pi completed-turn branch, including tool results and compactions.
        const exists = await readFile(entry.sessionFile).then(() => true, error => { if (error.code !== 'ENOENT') throw error; return false; });
        if (!exists) {
          const branch = parent.sessionManager.getBranch();
          const currentUser = branch.findLastIndex(e => e.type === 'message' && e.message.role === 'user');
          const prefix = currentUser < 0 ? branch : branch.slice(0, currentUser);
          await writeFile(entry.sessionFile, [JSON.stringify({ ...parent.sessionManager.getHeader(), id: entry.childId, cwd: env.F_REMOTE_PROJECT ? cwd : entry.cwd }),
            ...prefix.map(e => JSON.stringify(e))].join('\n') + '\n', { mode: 0o600, flag: 'wx' });
        }
        return spawnProvider.start({ cli, entry, cwd, env, onEvent });
      },
    });
    ctx.effect(() => () => manager.dispose());
    ctx.tools.register({ name: 'subagent', label: 'Subagent',
      description: 'For read-only exploration pass directions only, then compare evidence, contradictions and unresolved questions. For one delegated task pass prompt and label. spawn starts fresh, fork inherits completed turns. Do not repeat completed work.',
      parameters: objectSchema({ directions:directionsSchema, prompt: stringSchema, label: stringSchema, provider: { type: 'string', enum: ['spawn','fork'] },
        cwd: stringSchema, model: { type: 'string', enum: ['deepseek-v4.1-flash'] }, model_provider: { type: 'string', enum: ['cbi'] }, reasoning_effort: { type: 'string', enum: ['medium'] },
        maxDepth: { type: 'integer', minimum: 0, maximum: 2, description: 'Absolute depth cap. Only the staged workflow can create grandchildren, once with at most three experiments. Grandchildren cannot delegate.' }, outputSchema: { type: 'object', additionalProperties: true } }, []),
      async execute(_id, args, signal, _update, context) {
        if (Number(process.env.F_AGENT_DEPTH ?? 0) > 0) throw new Error('Only workflow split may create grandchildren, once with at most three children');
        const parent = snapshotParent(context);
        if (args.directions) {
          if (Object.keys(args).some(key => key !== 'directions')) throw Error('探索只接受 directions，不继承会话或切换项目');
          if (manager.exploring) throw Error('已有探索正在进行');
          const controller = new AbortController();
          manager.exploring = controller;
          try {
            const stop = signal ? AbortSignal.any([signal,controller.signal]) : controller.signal;
            const report = await explore(manager,parent,args.directions,stop,rows => {
              context.ui?.setStatus?.('f-agents',JSON.stringify(rows));
            });
            return result(report);
          } finally { manager.exploring = undefined; }
        }
        if (!args.prompt?.trim() || !args.label?.trim()) throw Error('请提供任务和成员名称');
        const activation = await manager.startActivation({ provider: args.provider ?? 'spawn', label: args.label,
          request: { parent, prompt: [{ type: 'text', text: args.prompt }], cwd: args.cwd, outputSchema: args.outputSchema,
            maxDepth: args.maxDepth, agentOptions: { ...(args.model ? { model: args.model } : {}),
              ...(args.model_provider ? { provider: args.model_provider } : {}), ...(args.reasoning_effort ? { reasoningEffort: args.reasoning_effort } : {}) } }, signal, delivery: 'parent' });
        return result({ childId: activation.childId });
      },
    });
    ctx.tools.register({ name: 'list_agents', label: 'List agents', description: 'List this conversation’s durable direct children and their running/inactive state.',
      parameters: objectSchema({}), async execute(_id, _args, _signal, _update, context) { return result(await manager.listChildren(snapshotParent(context))); } });
    ctx.tools.register({ name: 'send_message', label: 'Message agent', description: 'Send guidance to an owned direct child, or resume its persisted session after completion.',
      parameters: objectSchema({ childId: stringSchema, message: stringSchema }),
      async execute(_id, args, signal, _update, context) {
        if (args.childId === 'parent' && process.env.F_AGENT_RELAY_DIR) {
          if (args.message.length > 64000) throw new Error('Agent message exceeds 64000 characters');
          const file = path.join(process.env.F_AGENT_RELAY_DIR, randomUUID());
          await writeFile(file + '.tmp', JSON.stringify({ text: args.message }), { mode: 0o600 });
          await rename(file + '.tmp', file + '.json');
          return result({ accepted: true, recipient: 'parent' });
        }
        const activation = await manager.sendMessage(snapshotParent(context), args.childId, args.message, signal);
        return result({ accepted: true, childId: activation?.childId ?? args.childId });
      } });
    ctx.tools.register({ name: 'interrupt_agent', label: 'Interrupt agent', description: 'Cancel this owned child activation and wait for its process and descendants to stop.',
      parameters: objectSchema({ childId: stringSchema }), async execute(_id, args, _signal, _update, context) {
        await manager.interrupt(snapshotParent(context), args.childId); return result({ interrupted: true });
      } });
    ctx.host.on(ctx, 'input', async (event,context) => {
      if (!['rpc','interactive'].includes(event.source) || Number(process.env.F_AGENT_DEPTH ?? 0)) return;
      const match = /^\/agent-stop (all|[a-f0-9-]{36})$/.exec(event.text);
      if (!match) return;
      try {
        if (match[1] === 'all') manager.exploring?.abort();
        else await manager.interrupt(snapshotParent(context),match[1]);
      } catch (error) { context.ui?.notify?.(error.message,'error'); }
      return { action:'handled' };
    });
    ctx.host.on(ctx, 'agent_before_settle', async (event, context) => {
      if (event.outcome === 'aborted') await manager.dispose();
      await manager.drain(snapshotParent(context), context.signal);
    });
    ctx.host.on(ctx, 'session_before_switch', async () => { await manager.dispose(); });
    ctx.systemPrompt.register('subagent', () => 'All managed children use cbi/deepseek-v4.1-flash with medium thinking, including proposal, experiment, simplification and testing agents. They share the main project skill catalog, datasets and enabled Cordis tools, within the inherited explicit tool allowlist. Use subagent for focused delegation; results and messages are attributed. Only an assigned workflow experimenter may use workflow split once for at most three grandchildren; grandchildren cannot delegate. End your response when your work is done: the runtime waits for owned work before settlement. A child can send_message with childId=parent to report to its parent.');
  }});
}
