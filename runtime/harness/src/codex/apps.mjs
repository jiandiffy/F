/** ChatGPT connectors exposed to this account by Codex, with single-use native confirmation. */
import { result } from '../core/kernel.mjs';
import { startThread } from './turn.mjs';

async function inventory(api, threadId, app) {
  const { apps } = await api.request('app/installed', { threadId, forceRefresh: true });
  const available = new Set(apps.filter(entry => entry.enabled && entry.callable).map(entry => entry.id));
  if (app && !available.has(app)) throw Error('该应用未连接或未启用。');
  const servers = await api.list('mcpServerStatus/list', { threadId, detail: 'toolsAndAuthOnly',
    serverName: 'codex_apps', connectorId: app });
  const tools = [];
  for (const server of servers) {
    if (server.name !== 'codex_apps' || server.toolsError) throw Error('无法读取 ChatGPT 应用工具。');
    for (const tool of Object.values(server.tools)) {
      const id = tool._meta?.connector_id ?? tool._meta?.connectorId;
      if (!available.has(id) || (app && id !== app) || !tool.name) continue;
      tools.push({ app: id, name: tool._meta.connector_name ?? id, tool: tool.name,
        description: tool.description, inputSchema: tool.inputSchema });
    }
  }
  return tools;
}

async function callApp(api, threadId, tool, args, context, signal) {
  if (!context.hasUI || !context.ui?.confirm) throw Error('请在 F 窗口中确认应用调用。');
  let input;
  try { input = JSON.parse(args.arguments ?? '{}'); }
  catch (error) { throw Error('应用参数需要是 JSON 对象。'); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('应用参数需要是 JSON 对象。');
  const message = JSON.stringify({ application: tool.name, id: tool.app, tool: tool.tool, arguments: input }, null, 2);
  if (message.length > 32000) throw Error('应用参数过长，无法完整展示。');
  const confirmed = await context.ui.confirm('允许 ChatGPT 调用应用？', message, { signal, timeout: 120000 });
  if (confirmed !== true) throw Error('用户未授权本次调用，请停止。');
  signal.throwIfAborted();
  let reply;
  try {
    reply = await api.request('mcpServer/tool/call', { threadId, server: 'codex_apps',
      tool: tool.tool, arguments: input });
  } catch (error) { throw Error('应用执行结果未知，请核对后再试，勿自动重试。'); }
  if (reply.isError) throw Error('应用调用失败，请检查授权和参数。');
  const content = reply.structuredContent ?? reply.content?.filter(item => item.type === 'text').map(item => item.text);
  if (content == null || (Array.isArray(content) && !content.length)) {
    return result({ tool: tool.tool }, '调用已完成，应用未返回可显示的文本。');
  }
  return result({ tool: tool.tool }, JSON.stringify(content).slice(0, 64000));
}

/** Discover installed connectors or execute one exact, approved tool and argument set. */
export async function useApps(api, args, context, signal) {
  if (args.action !== 'list' && !args.app) throw Error('请选择已连接的应用。');
  const threadId = await startThread(api, context.model.id);
  const tools = await inventory(api, threadId, args.app);
  if (args.action === 'list') {
    const apps = new Map();
    for (const { app, name } of tools) apps.set(app, { app, name });
    return result([...apps.values()]);
  }
  if (args.action === 'tools') {
    const query = args.query?.toLowerCase() ?? '';
    return result(tools.filter(t => (t.tool + ' ' + t.description).toLowerCase().includes(query))
      .map(t => ({ tool: t.tool, description: t.description?.slice(0, 160) })));
  }
  const selected = tools.filter(tool => tool.tool === args.tool);
  if (selected.length !== 1) throw Error('该应用没有此工具。');
  if (args.action === 'describe') return result(selected[0]);
  if (args.action === 'call') return callApp(api, threadId, selected[0], args, context, signal);
  throw Error('未知的应用操作。');
}
