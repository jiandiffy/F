/** Exercise the installed renderer and preload without model traffic or a peer. */
import { app } from 'electron';
import { once } from 'node:events';

async function inspectWindow() {
  const $ = id => document.getElementById(id);
  const selected = () => [...document.querySelectorAll('.chat')];
  const waitFor = (stage, ready) => new Promise((resolve, reject) => {
    const watcher = new MutationObserver(check);
    const timeout = setTimeout(() => {
      watcher.disconnect();
      reject(Error('F UI timed out: ' + stage));
    }, 15000);
    function check() {
      const error = $('failure').textContent;
      if (!error && !ready()) return;
      clearTimeout(timeout);
      watcher.disconnect();
      if (error) reject(Error(stage + ': ' + error));
      else resolve();
    }
    watcher.observe(document.body, { attributes: true, childList: true, subtree: true });
    check();
  });

  await waitFor('initial chat', () => selected().length && !$('create').disabled);
  if ($('account').textContent !== '登录 ChatGPT' || $('welcome').hidden || !$('send').disabled) {
    throw Error('Expected an empty signed-out workspace');
  }
  if (document.body.scrollWidth > innerWidth || !document.querySelector('.mark').naturalWidth) {
    throw Error('Check the workspace layout and icon');
  }
  $('devices').click();
  document.querySelector('[aria-controls=access]').click();
  await waitFor('receiver status', () => $('status').textContent && !$('enable').disabled);
  if (!$('network').open || $('status').textContent !== '已关闭') {
    throw Error('Unexpected initial receiver state: ' + $('status').textContent);
  }
  $('close').click();

  const original = await window.f.state();
  const draft = '检查对话草稿';
  $('prompt').value = draft;
  $('prompt').dispatchEvent(new Event('input'));
  $('create').click();
  await waitFor('new chat', () => !$('create').disabled);
  const created = await window.f.state();
  if (created.active === original.active || $('prompt').value) throw Error('Chat did not change');
  const rows = created.chats.filter(chat => chat.project === original.project);
  const index = rows.findIndex(chat => chat.id === original.active);
  if (!selected()[index]) throw Error('Original chat missing');
  selected()[index].click();
  await waitFor('switch chat', () => !$('create').disabled);
  if ((await window.f.state()).active !== original.active || $('prompt').value !== draft) {
    throw Error('Chat selection did not restore the draft');
  }
}

/**
 * @param {Electron.BrowserWindow} win Loaded desktop window using an isolated, empty data directory.
 * @returns {Promise<Electron.BrowserWindow>} Board window created by the user action, possibly still loading.
 */
export async function checkWindow(win) {
  await win.webContents.executeJavaScript('(' + inspectWindow.toString() + ')()');
  const created = once(app, 'browser-window-created', { signal: AbortSignal.timeout(15000) });
  const [, [, board]] = await Promise.all([
    win.webContents.executeJavaScript('document.getElementById("board").click()'),
    created,
  ]);
  return board;
}
