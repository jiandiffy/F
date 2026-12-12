/** Desktop project selection, per-conversation boards and transcripts. */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { atomicJSON } from '../../../packages/data-base/agent/store.mjs';
import { boardDirectory } from '../../../runtime/desktop/board-path.mjs';

async function read(file, missing) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') return missing;
    throw Error('无法读取 F 数据，请检查文件和权限。', { cause: error });
  }
}

function validate(index) {
  const ids = new Set();
  if (index?.version !== 1 || !Array.isArray(index.chats) || !index.chats.length) return false;
  for (const row of index.chats) {
    if (!row || !/^[a-f0-9-]{36}$/.test(row.id) || ids.has(row.id) ||
        typeof row.project !== 'string' || !path.isAbsolute(row.project) || typeof row.title !== 'string') return false;
    ids.add(row.id);
  }
  return ids.has(index.active);
}

/** A single desktop instance owns the index. Pi remains the owner of JSONL sessions. */
export class Workspace {
  constructor({ data, auth }) {
    this.data = data;
    this.auth = auth;
    this.file = path.join(data, 'desktop', 'projects.json');
  }

  async open() {
    const index = await read(this.file, undefined);
    if (index === undefined) {
      const folder = path.join(this.data, 'Projects', 'F');
      await mkdir(folder, { recursive: true, mode: 0o700 });
      this.index = { version: 1, chats: [] };
      await this.create(folder);
    } else {
      if (!validate(index)) throw Error('项目索引格式有误，已保留原文件。');
      this.index = index;
    }
    await this.restore();
  }

  get chat() { return this.index.chats.find(row => row.id === this.index.active); }
  get board() { return boardDirectory(this.data, this.chat.project, this.chat.id); }

  async restore() {
    const log = await read(path.join(this.board, 'desktop.json'), { messages: [] });
    if (!Array.isArray(log?.messages) || log.messages.some(item => !['user', 'assistant'].includes(item?.role) ||
        typeof item.text !== 'string') || (log.sessionFile !== undefined &&
        (typeof log.sessionFile !== 'string' || !path.isAbsolute(log.sessionFile)))) {
      throw Error('对话索引格式有误，已保留原文件。');
    }
    this.log = log;
  }

  async update(index) {
    const previous = this.index;
    this.index = index;
    try {
      await this.restore();
      await atomicJSON(this.file, index);
    } catch (error) {
      this.index = previous;
      if (previous.chats.length) await this.restore();
      throw error;
    }
  }

  async create(folder) {
    const row = { project: await realpath(folder), id: randomUUID(), title: '' };
    await this.update({ version: 1, active: row.id, chats: [row, ...this.index.chats] });
  }

  async select(id) {
    if (!this.index.chats.some(item => item.id === id)) throw Error('未找到对话。');
    await this.update({ ...this.index, active: id });
  }

  async choose(folder) {
    const resolved = await realpath(folder);
    const existing = this.index.chats.find(row => row.project === resolved);
    if (existing) await this.select(existing.id);
    else await this.create(resolved);
  }

  async append(text, answer) {
    if (typeof answer.text !== 'string' || !path.isAbsolute(answer.sessionFile)) throw Error('对话保存失败，请核对项目中的操作。');
    const log = {
      sessionFile: answer.sessionFile,
      messages: [...this.log.messages, { role: 'user', text }, { role: 'assistant', text: answer.text }],
    };
    await atomicJSON(path.join(this.board, 'desktop.json'), log);
    this.log = log;
    if (!this.chat.title) {
      this.chat.title = Array.from(text.trim().split('\n')[0]).slice(0, 42).join('');
      await atomicJSON(this.file, this.index);
    }
  }

  async state() {
    const credential = (await read(this.auth, {}))?.gpt;
    const signedIn = credential?.type === 'oauth' && Boolean(credential.accountId && credential.access);
    return { signedIn, active: this.index.active, project: this.chat.project,
      chats: this.index.chats, messages: this.log.messages };
  }
}
