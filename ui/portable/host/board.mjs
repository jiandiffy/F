/** One immutable project and conversation binding per Excalidraw window. */
import { dialog, ipcMain, nativeTheme } from 'electron';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { atomicJSON, withLock } from '../../../packages/data-base/agent/store.mjs';

async function read(file) {
  try { return await readFile(file, 'utf8'); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return '';
  }
}

async function exportScene(win, { format, data }) {
  if (!['png', 'jpg', 'svg', 'pdf'].includes(format) || typeof data !== 'string') throw Error('画板导出格式无效');
  const result = await dialog.showSaveDialog(win, { defaultPath: 'F.' + format, filters: [{ name: format, extensions: [format] }] });
  if (result.canceled) return;
  let bytes = Buffer.from(data, 'base64');
  if (format === 'pdf') {
    const { PDFDocument } = await import('pdf-lib');
    const document = await PDFDocument.create();
    const image = await document.embedPng(bytes);
    const { width, height } = image;
    document.addPage([width, height]).drawImage(image, { x: 0, y: 0, width, height });
    bytes = await document.save();
  }
  await writeFile(result.filePath, bytes);
}

/**
 * @param {Electron.BrowserWindow} win Dedicated board window.
 * @param {string} folder Central conversation store.
 * @param {string} id Bound conversation.
 * @returns {Promise<void>} Resolves after this board has received its initial scene.
 */
export async function loadBoard(win, folder, id) {
  const page = path.resolve(import.meta.dirname, '../../desktop/Resources/whiteboard/index.html');
  const file = path.join(folder, 'scene.json');
  const view = path.join(folder, 'viewport.json');
  const lock = path.join(folder, 'harness/leases/transaction.lock');
  let baseline = await read(file);
  const scene = JSON.parse(baseline || '{"elements":[],"appState":{},"files":{}}');
  if (!Array.isArray(scene.elements)) throw Error('画板文件损坏，未覆盖原文件。');
  const options = { documentID: id, conversationID: id, baselineID: randomUUID(),
    viewport: JSON.parse(await read(view) || 'null'), viewGeneration: 1 };
  const run = script => win.webContents.executeJavaScript(script);
  function call(operation, value) {
    return run('window.FWB.' + operation + '(JSON.parse(' + JSON.stringify(JSON.stringify(value)) + '))');
  }

  async function save(message) {
    if (message?.documentID !== id || message.baselineID !== options.baselineID) return;
    if (message.viewport) await atomicJSON(view, message.viewport);
    if (!message.scene) return;
    const next = typeof message.scene === 'string' ? JSON.parse(message.scene) : message.scene;
    if (!Array.isArray(next.elements) || next.type !== 'f-whiteboard') throw Error('画板数据无效');
    await withLock(lock, async () => {
      if (await read(file) !== baseline) {
        const copy = 'conflict-' + randomUUID() + '.json';
        await atomicJSON(path.join(folder, copy), next);
        throw Error('磁盘画板已变化。本次编辑另存为 ' + path.join(folder, copy));
      }
      next.revision = (scene.revision || 0) + 1;
      await atomicJSON(file, next);
      scene.revision = next.revision;
      baseline = JSON.stringify(next, null, 2) + '\n';
    });
    await call('acknowledgeSave', { ...options, scene: next });
  }

  let pending = Promise.resolve();
  let closing = false;
  const ready = Promise.withResolvers();
  const report = error => {
    if (!win.isDestroyed()) dialog.showErrorBox('画板操作失败', error.message);
  };
  function onMessage(event, message) {
    if (event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame || closing) return;
    if (message?.type === 'ready') {
      ready.resolve(run('typeof window.FWB?.loadScene === "function"').then(async available => {
        if (!available) throw Error('画板接口未加载。');
        await call('setTheme', nativeTheme.shouldUseDarkColors ? 'dark' : 'light');
        await call('loadScene', { scene, options });
      }));
    } else if (message?.type === 'saveImage') {
      exportScene(win, message).catch(report);
    } else if (['change', 'viewport'].includes(message?.type)) {
      pending = pending.then(() => save(message)).catch(report);
    }
  }

  ipcMain.on('board-message', onMessage);
  win.once('closed', () => ipcMain.off('board-message', onMessage));
  await win.loadFile(page);
  await ready.promise;
  win.on('close', event => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    pending.then(() => run('window.FWB.getDocumentSnapshot()')).then(save).then(() => win.destroy()).catch(error => {
      closing = false;
      report(error);
      if (dialog.showMessageBoxSync(win, { type: 'warning', message: '无法保存到原画板，仍然关闭？',
        buttons: ['继续编辑', '关闭'], cancelId: 0 }) === 1) win.destroy();
    });
  });
}
