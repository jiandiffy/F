/** No real projects, credentials, network or model calls. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Workspace } from '../host/workspace.mjs';
import { boardDirectory } from '../../../runtime/desktop/board-path.mjs';

async function fixture(t) {
  const data = await mkdtemp(path.join(os.tmpdir(), 'F 用户 '));
  t.after(() => rm(data, { force: true, recursive: true, maxRetries: 4 }));
  const paths = { data, auth: path.join(data, 'auth.json') };
  const workspace = new Workspace(paths);
  await workspace.open();
  return { paths, workspace };
}

test('project and board selection persist across restarts without exposing credentials or session paths', async t => {
  const { paths, workspace } = await fixture(t);
  const first = await workspace.state();
  const board = workspace.board;
  assert.equal(first.signedIn, false);
  await writeFile(paths.auth, JSON.stringify({ gpt: { type: 'oauth', access: 'sensitive', accountId: 'account' } }));
  await workspace.append('你好', { text: '完成', sessionFile: path.join(paths.data, 'private.jsonl') });
  await workspace.create(first.project);
  assert.notEqual(workspace.board, board);
  assert.deepEqual((await workspace.state()).messages, []);
  await workspace.choose(paths.data);
  assert.notEqual(workspace.chat.project, first.project);
  await workspace.select(first.active);
  const reopened = new Workspace(paths);
  await reopened.open();
  const restored = await reopened.state();
  assert.equal(restored.active, first.active);
  assert.equal(reopened.board, board);
  assert.equal(restored.signedIn, true);
  assert.deepEqual(restored.messages, [{ role: 'user', text: '你好' }, { role: 'assistant', text: '完成' }]);
  assert.doesNotMatch(JSON.stringify(restored), /sensitive|private\.jsonl|accountId/);
  await assert.rejects(reopened.select('../other'));
  assert.equal(reopened.board, board);
});

test('a damaged project index is retained without writing a replacement', async t => {
  const { workspace, paths } = await fixture(t);
  const corrupt = '{"version":1,"chats":[{"id":"../other"}]}';
  await writeFile(workspace.file, corrupt);
  await assert.rejects(new Workspace(paths).open(), /索引/);
  assert.equal(await readFile(workspace.file, 'utf8'), corrupt);
});

test('equal folder names under different parent directories have separate centralized board files', () => {
  const a = boardDirectory(os.tmpdir(), 'a/项目', '123');
  const b = boardDirectory(os.tmpdir(), 'b/项目', '123');
  assert.notEqual(a, b);
  assert.equal(path.basename(path.dirname(a)), 'conversations');
  assert.equal(path.basename(a), '123');
});
