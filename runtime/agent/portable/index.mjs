/** Portable F chat, account and CLI entry points. Run each chat in its own Node worker. */
import { realpath } from 'node:fs/promises';
import { setGlobalProxyFromEnv } from 'node:http';
import network from '../scripts/network.cjs';
export { getIdentity, login } from './auth.mjs';

/**
 * Run one prompt in Pi. Only assistant text deltas reach the desktop.
 * @param {string} prompt User instruction.
 * @param {string} cwd Project directory.
 * @param {AbortSignal} signal Cancels this turn and its active tools.
 * @param {object} options Board directory, previous session file and optional text listener.
 * @returns {Promise<{text:string,sessionFile:string}>} Final answer and local Pi session path.
 */
export async function ask(prompt, cwd = process.cwd(), signal, options = {}) {
  signal?.throwIfAborted();
  if (!prompt.trim()) throw Error('请输入问题。');
  setGlobalProxyFromEnv(network.networkEnv('gpt'));
  const { openSession } = await import('./session.mjs');
  const runtime = await openSession(cwd, options);
  const { session } = runtime;
  let lastMessage;
  let cancellation;
  const cancel = () => {
    cancellation = session.abort().catch(error => error);
  };
  const unsubscribe = session.subscribe(event => {
    if (event.type === 'agent_start' && signal?.aborted) session.agent.abort();
    if (event.type === 'message_update' && event.assistantMessageEvent.type === 'text_delta') {
      options.onDelta?.(event.assistantMessageEvent.delta);
    }
    if (event.type === 'message_end' && event.message.role === 'assistant') lastMessage = event.message;
  });
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort', cancel, { once: true });
    if (!session.modelRuntime.hasConfiguredAuth('gpt')) throw Error('请先在 F 中登录 ChatGPT。');
    await session.prompt(prompt, { source: 'rpc', expandPromptTemplates: false });
    signal?.throwIfAborted();
    if (!lastMessage || lastMessage.stopReason !== 'stop') {
      throw Error('ChatGPT 未完成回复。请检查登录、模型权限和网络，并核对已执行的操作。');
    }
    return { text: session.getLastAssistantText() ?? '', sessionFile: await realpath(session.sessionFile) };
  } finally {
    signal?.removeEventListener('abort', cancel);
    unsubscribe();
    const failure = await cancellation;
    await runtime.dispose();
    if (failure) throw Error('无法确认任务已停止，请核对项目文件。', { cause: failure });
  }
}
