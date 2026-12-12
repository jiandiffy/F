/** Electron host for the F workspace. Credentials and model tools stay in Node. */
import { app, BrowserWindow, dialog, ipcMain, Menu, session, shell } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { runWorker } from '../../../runtime/desktop/child.mjs';
import paths from '../../../runtime/agent/scripts/runtime-paths.cjs';
import { Workspace } from './workspace.mjs';
import { loadBoard } from './board.mjs';
import { terminal } from './terminal.mjs';

const check = process.argv.includes('--self-check');
const temporary = check && mkdtempSync(path.join(os.tmpdir(), 'f-desktop-'));
if (check) {
  app.setPath('userData', temporary);
  process.env.F_USER_DATA_DIRECTORY = temporary;
  process.env.PI_CODING_AGENT_DIR = path.join(temporary, 'agent');
}
const page = path.resolve(import.meta.dirname, '../renderer/index.html');
const root = paths.paths();
const store = new Workspace(root);
const boards = new Map();
const running = new Set();
let foreground;
let window;

function createWindow(preload, options) {
  const win = new BrowserWindow({
    width: 1100, height: 760, minWidth: 380, minHeight: 480, show: !check,
    icon: path.resolve(import.meta.dirname, '../../desktop/Resources/F-1024.png'), ...options,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(import.meta.dirname, preload), webviewTag: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('will-attach-webview', event => event.preventDefault());
  return win;
}

async function showBoard() {
  const { id } = store.chat;
  if (boards.has(id)) return boards.get(id).win.focus();
  const win = createWindow('board-preload.cjs', { parent: window, title: 'F 画板' });
  const ready = loadBoard(win, store.board, id);
  boards.set(id, { win, ready });
  win.once('closed', () => boards.delete(id));
  try { await ready; }
  catch (error) { win.destroy(); throw error; }
}

async function operation(request, controller) {
  running.add(controller);
  try {
    return await runWorker(request, controller.signal, {
      onDelta(text) { if (!window.isDestroyed()) window.webContents.send('delta', text); },
      async onUrl(raw) {
        const url = new URL(raw);
        if (request.kind !== 'login' || url.origin !== 'https://auth.openai.com' ||
            url.pathname !== '/oauth/authorize') throw Error('登录网址无效。');
        await shell.openExternal(url.href);
      },
    });
  } finally {
    running.delete(controller);
  }
}

async function handle(method, value) {
  if (method === 'cancel') return foreground?.controller.abort();
  if (method === 'state') return store.state();
  if (method === 'lan') {
    if (foreground?.method === 'login') throw Error('请先完成登录。');
    if (!Array.isArray(value) || !value.every(item => typeof item === 'string') ||
        !['status', 'inbox', 'enable', 'disable', 'send', 'ping', 'ask', 'exec'].includes(value[0])) throw Error('局域网操作无效。');
    return operation({ kind: 'lan', args: value }, new AbortController());
  }
  if (foreground) throw Error('请等待当前操作结束。');
  const controller = new AbortController();
  foreground = { method, controller };
  try {
    switch (method) {
      case 'login':
        if (running.size) throw Error('请等待局域网操作结束后登录。');
        await operation({ kind: 'login' }, controller);
        break;
      case 'ask': {
        if (typeof value !== 'string' || !value.trim()) throw Error('请输入任务。');
        if (boards.has(store.chat.id)) throw Error('请先关闭当前画板，保存修改后再发送任务。');
        const result = await operation({ kind: 'ask', text: value, project: store.chat.project,
          sessionFile: store.log.sessionFile, boardDir: store.board }, controller);
        await store.append(value, result);
        break;
      }
      case 'newChat': await store.create(store.chat.project); break;
      case 'selectChat': await store.select(value); break;
      case 'chooseProject': {
        const result = await dialog.showOpenDialog(window, { properties: ['openDirectory', 'createDirectory'] });
        if (!result.canceled) await store.choose(result.filePaths[0]);
        break;
      }
      case 'terminal': return await terminal(store.chat.project, value);
      case 'board': return await showBoard();
      default: throw Error('未知的工作区操作。');
    }
    return store.state();
  } finally {
    foreground = undefined;
  }
}

async function verify() {
  const { checkWindow } = await import('../tests/smoke.mjs');
  const board = await checkWindow(window);
  await boards.get(store.chat.id).ready;
  const snapshot = await board.webContents.executeJavaScript(`new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('Board timeout')), 10000);
    function frame() {
      const data = window.FWB?.getDocumentSnapshot();
      if (!data) return requestAnimationFrame(frame);
      clearTimeout(timeout);
      resolve(data);
    }
    frame();
  })`);
  if (snapshot.documentID !== store.chat.id || snapshot.scene.elements.length) throw Error('Unexpected board');
  console.log('PASS: F workspace, SSH receiver status, conversation switch, Excalidraw');
}

async function start() {
  Menu.setApplicationMenu(null);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, grant) => grant(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  await store.open();
  window = createWindow('preload.cjs');
  ipcMain.handle('workspace', async (event, method, ...args) => {
    if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url !== pathToFileURL(page).href) throw Error('无权访问工作区。');
    try { return { result: await handle(method, ...args) }; }
    catch (error) { return { error: error.message }; }
  });
  window.on('close', event => {
    if (boards.size) {
      event.preventDefault();
      for (const entry of boards.values()) entry.win.close();
      return;
    }
    if (foreground || running.size) {
      event.preventDefault();
      dialog.showMessageBox(window, { message: '任务仍在运行。请停止或等待任务完成后退出。' });
    }
  });
  await window.loadFile(page);
  if (check) {
    await verify();
    app.exit(0);
  }
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { window?.restore(); window?.focus(); });
  app.on('window-all-closed', () => app.quit());
  if (check) {
    app.once('quit', () => {
      try { rmSync(temporary, { recursive: true, force: true, maxRetries: 3 }); }
      catch (error) {
        // Windows can keep Chromium's cache handles open through the quit callback.
        console.warn('Could not remove the self-check profile:', error.code);
      }
    });
    delay(45000, null, { ref: false }).then(() => { console.error('Desktop check timed out'); app.exit(1); });
  }
  app.whenReady().then(start).catch(error => {
    if (check) console.error(error);
    else dialog.showErrorBox('无法打开 F', error.message);
    app.exit(1);
  });
}
