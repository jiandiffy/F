/** One project-bound Pi runtime per portable worker. */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import {
  createAgentSessionFromServices, createAgentSessionRuntime, createAgentSessionServices,
  SessionManager, SettingsManager,
} from '@earendil-works/pi-coding-agent';
import runtimePaths from '../scripts/runtime-paths.cjs';
import { boardDirectory } from '../../desktop/board-path.mjs';

const extension = path.resolve(import.meta.dirname, '../extensions/fy-harness.ts');

async function conversation(cwd, sessionFile) {
  const fresh = SessionManager.create(cwd);
  if (!sessionFile) return fresh;
  const file = await realpath(sessionFile);
  if (path.dirname(file) !== await realpath(fresh.getSessionDir()) ||
      !file.endsWith('.jsonl') || !(await lstat(sessionFile)).isFile()) {
    throw Error('对话记录路径无效，请重新打开项目。');
  }
  const previous = SessionManager.open(file);
  if (await realpath(previous.getCwd()) !== cwd) throw Error('对话属于另一个项目。');
  return previous;
}

async function createRuntime({ cwd, agentDir, sessionManager, sessionStartEvent }) {
  const services = await createAgentSessionServices({
    cwd, agentDir,
    settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: false }),
    resourceLoaderOptions: { noExtensions: true, additionalExtensionPaths: [extension] },
  });
  const { errors } = services.resourceLoader.getExtensions();
  const fault = errors[0] ?? services.diagnostics.find(row => row.type === 'error');
  if (fault) throw Error('F 扩展初始化失败，请检查安装文件。', { cause: fault });
  const models = services.modelRuntime.getModels('gpt');
  const saved = sessionManager.buildSessionContext().model;
  const selected = saved?.provider === 'gpt' ? saved.modelId : services.settingsManager.getDefaultModel();
  const model = models.find(item => item.id === selected) ?? models.find(item => item.id === 'gpt-6.2-sol') ?? models[0];
  if (!model) throw Error('未找到 ChatGPT 模型，请检查 F 安装文件。');
  const result = await createAgentSessionFromServices({
    services, sessionManager, sessionStartEvent, model,
    tools: process.platform === 'win32' ? ['-bash', '+powershell'] : undefined,
    excludeTools: [process.platform === 'win32' ? 'bash' : 'powershell'],
  });
  return { ...result, services, diagnostics: services.diagnostics };
}

/**
 * Load F's Cordis composition without enabling project-supplied Pi extensions.
 * @param {string} project Working folder on the current device.
 * @param {object} options Existing session path and conversation board directory.
 * @returns {Promise<object>} Pi runtime owned by the caller until async disposal.
 */
export async function openSession(project, { boardDir, sessionFile } = {}) {
  const paths = runtimePaths.paths();
  const cwd = await realpath(project);
  const board = boardDir ?? boardDirectory(paths.data, cwd, randomUUID());
  await mkdir(board, { recursive: true, mode: 0o700 });
  Object.assign(process.env, {
    F_DISTRIBUTION: 'portable', PI_CODING_AGENT_DIR: paths.agent, F_DATA_DIRECTORY: path.join(paths.data, 'F_data'),
    F_CONVERSATION_DIR: board, F_BOARD_DIR: board, F_PROJECT_STORE: path.resolve(board, '../..'),
    F_PROJECT: cwd, F_LOCAL_PROJECT: cwd, F_PROFILE: boardDir ? 'gui' : 'cli',
    F_DISABLED_PLUGINS: ['subagent', 'workflow', 'versions', 'datasets', 'browser', 'gmail',
      'task-scheduler', 'computer-use', 'codex', process.env.F_DISABLED_PLUGINS].filter(Boolean).join(','),
  });
  const sessionManager = await conversation(cwd, sessionFile);
  const runtime = await createAgentSessionRuntime(createRuntime, { cwd, agentDir: paths.agent, sessionManager });
  try {
    let initialError;
    await runtime.session.bindExtensions({ mode: 'rpc', onError: error => { initialError ??= error; } });
    if (initialError) throw Error('F 会话初始化失败，请检查项目和应用数据目录。', { cause: initialError });
    return runtime;
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
