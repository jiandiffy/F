/** Only hosted search and image turns run here. No project files or prior conversation are sent. */
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { result } from '../core/kernel.mjs';

const maxImage = 24 * 1024 * 1024;

/** Start a read-only, ephemeral thread pinned to the model selected in F. */
export async function startThread(api, model) {
  const response = await api.request('thread/start', { model, allowProviderModelFallback: false,
    ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only', cwd: api.home, environments: [] });
  if (!response.thread?.id || response.modelProvider !== 'openai' || response.model !== model) {
    throw Error('Codex 无法使用所选模型。');
  }
  return response.thread.id;
}

function attachedImages(context) {
  const entry = context.sessionManager.getBranch().findLast(e => e.type === 'message' && e.message.role === 'user');
  const parts = entry?.message.content;
  const images = Array.isArray(parts) ? parts.filter(p => p.type === 'image') : [];
  if (!images.length) throw Error('当前消息没有参考图。');
  let total = 0;
  return images.map(({ mimeType, data }) => {
    if (!/^image\/(png|jpeg|webp)$/.test(mimeType) || typeof data !== 'string' || (total += data.length) > 8000000) {
      throw Error('参考图格式或大小不受支持。');
    }
    return { type: 'image', url: 'data:' + mimeType + ';base64,' + data };
  });
}

async function imageData(home, item) {
  if (!item || item.status !== 'completed' || item.failure) throw Error('Codex 未返回图片，请检查模型和生图额度。');
  let data;
  if (typeof item.result === 'string' && item.result.length && item.result.length <= maxImage * 4 / 3) {
    data = Buffer.from(item.result, 'base64');
  } else if (item.savedPath) {
    const file = await realpath(item.savedPath);
    if (!file.startsWith(await realpath(home) + path.sep)) throw Error('图片路径无效。');
    const stat = await lstat(file);
    if (stat.isFile() && stat.size <= maxImage) data = await readFile(file);
  }
  if (!data?.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw Error('未收到有效的 PNG 图片。');
  return data;
}

async function saveImage(home, item, directory) {
  const data = await imageData(home, item);
  const output = path.join(directory, 'generated');
  await mkdir(output, { recursive: true, mode: 0o700 });
  if (!(await lstat(output)).isDirectory()) throw Error('图片目录无效。');
  const generatedID = randomUUID();
  const file = path.join(output, generatedID + '.png');
  await writeFile(file, data, { flag: 'wx', mode: 0o600 });
  return result({ generatedID }, '图片已显示在 F 对话中，原图位于 ' + file);
}

async function turnItems(api, threadId, input) {
  const items = new Map();
  let completed;
  const observe = ({ method, params }) => {
    if (params?.threadId !== threadId) return;
    if (method === 'item/completed') items.set(params.item.id, params.item);
    if (method === 'turn/completed') completed = params.turn;
  };
  const { turn } = await api.request('turn/start', { threadId, input }, observe);
  while (!completed) observe(await api.receive());
  if (completed.id !== turn.id || completed.status !== 'completed') throw Error('Codex 未完成请求，请检查登录状态或额度。');
  for (const item of completed.items ?? []) if (!items.has(item.id)) items.set(item.id, item);
  return [...items.values()];
}

/** Require a completed hosted tool item before displaying a generated picture or reporting a search. */
export async function hostedTurn(api, mode, args, context, directory) {
  const image = mode === 'image';
  if (image && !directory) throw Error('请在 F 对话中生成图片。');
  const instruction = image
    ? 'Use the built-in image_generation tool exactly once. Generate the requested image. Do not use other tools or write files.\n'
    : 'Use the built-in web search tool for this query. Return concise findings with source URLs in the language of the query. Do not use other tools.\n';
  const input = [{ type: 'text', text: instruction + (image ? args.prompt : args.query), text_elements: [] }];
  if (image && args.useAttachedImages) input.push(...attachedImages(context));
  const threadId = await startThread(api, context.model.id);
  const items = await turnItems(api, threadId, input);
  if (image) return saveImage(api.home, items.findLast(item => item.type === 'imageGeneration'), directory);
  const searches = items.filter(item => item.type === 'webSearch');
  const text = items.findLast(item => item.type === 'agentMessage' && item.text)?.text;
  if (!searches.length || !text) throw Error('没有收到联网搜索结果。');
  return result({ searches: searches.length }, text);
}
