/** The host owns projects and transcripts. Drafts stay local to each chat in this window. */
(function workspace(api) {
  const $ = id => document.getElementById(id);
  const prompt = $('prompt');
  const scroll = $('scroll');
  const sidebar = $('sidebar');
  const narrow = matchMedia('(max-width: 680px)');
  const drafts = new Map();
  const projectName = path => path.split(/[\\/]/).pop() || path;
  let state;
  let operation;
  let stream;
  let follow = true;

  function showSidebar(visible) {
    sidebar.hidden = !visible;
    $('toggle').setAttribute('aria-expanded', String(visible));
    document.querySelector('main').inert = visible && narrow.matches;
    if (visible && narrow.matches) $('dismiss').focus();
    else if (!visible) $('toggle').focus();
  }
  showSidebar(!narrow.matches);
  narrow.addEventListener('change', () => showSidebar(!narrow.matches));
  $('dismiss').onclick = () => showSidebar(false);
  $('toggle').onclick = () => showSidebar(sidebar.hidden);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && narrow.matches && !sidebar.hidden) showSidebar(false);
  });
  document.addEventListener('pointerdown', event => {
    if (!sidebar.hidden && narrow.matches && !sidebar.contains(event.target)) showSidebar(false);
  });

  function entry(label, title, type, id) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'truncate ' + type;
    button.title = title;
    button.textContent = label;
    button.dataset.switch = '';
    button.onclick = () => update('switch', () => api.selectChat(id));
    $('history').append(button);
    return button;
  }

  function history() {
    $('history').replaceChildren();
    for (const [path, chats] of Map.groupBy(state.chats, chat => chat.project)) {
      const selected = path === state.project;
      const project = entry(projectName(path), path, 'project', selected ? state.active : chats[0].id);
      project.setAttribute('aria-expanded', String(selected));
      if (!selected) continue;
      for (const { title, id } of chats) {
        const label = title || '新建对话';
        const row = entry(label, label, 'chat', id);
        row.setAttribute('aria-current', String(id === state.active));
      }
    }
  }

  function message(role, text) {
    const item = document.createElement('article');
    item.className = 'message ' + role;
    item.setAttribute('aria-label', role === 'user' ? '我' : 'F');
    item.textContent = text;
    $('messages').append(item);
    return item;
  }

  function show(next) {
    if (state?.active !== next.active) {
      follow = true;
      prompt.value = drafts.get(next.active) || '';
    }
    state = next;
    $('folder').textContent = projectName(state.project);
    $('folder').title = state.project;
    $('path').textContent = state.project;
    $('account').textContent = state.signedIn ? '切换 ChatGPT 账号' : '登录 ChatGPT';
    $('welcome').hidden = state.messages.length > 0;
    $('account').hidden = !state.signedIn && !$('welcome').hidden;
    $('greeting').textContent = state.signedIn ? '在这个文件夹里开始对话' : '登录后开始对话';
    $('start').hidden = state.signedIn;
    history();
    $('messages').replaceChildren();
    for (const item of state.messages) message(item.role, item.text);
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  }

  function updateSend() {
    $('send').disabled = !!operation || !state || !prompt.value.trim();
    $('send').textContent = state?.signedIn || !prompt.value.trim() ? '发送' : '登录';
  }

  function controls() {
    const waiting = operation === 'ask' || operation === 'login';
    for (const button of document.querySelectorAll('[data-switch]')) button.disabled = !!operation || !state;
    prompt.disabled = !state || (!!operation && !waiting);
    updateSend();
    $('send').hidden = waiting;
    $('cancel').hidden = !waiting;
    $('cancel').disabled = false;
    $('devices').disabled = operation === 'login';
  }

  scroll.addEventListener('scroll', () => {
    follow = scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 42;
  });
  const unsubscribe = api.onDelta(delta => {
    if (!stream) return;
    stream.buffer += delta;
    if (stream.frame) return;
    stream.frame = requestAnimationFrame(() => {
      stream.text.appendData(stream.buffer);
      stream.buffer = '';
      stream.frame = 0;
      if (follow) scroll.scrollTop = scroll.scrollHeight;
    });
  });
  function endStream() {
    if (stream) cancelAnimationFrame(stream.frame);
    stream = undefined;
  }
  window.addEventListener('pagehide', () => {
    unsubscribe();
    endStream();
  }, { once: true });

  async function update(kind, run) {
    if (operation) return;
    if (narrow.matches && !sidebar.hidden) showSidebar(false);
    if (kind === 'login') document.dispatchEvent(new Event('account-change'));
    operation = kind;
    controls();
    $('failure').textContent = '';
    $('retry').hidden = true;
    $('progress').textContent = { ask: '正在回复…', login: '请在浏览器中登录 ChatGPT' }[kind] || '';
    const submitted = prompt.value;
    if (kind === 'ask') {
      follow = true;
      $('welcome').hidden = true;
      message('user', submitted);
      const text = document.createTextNode('');
      message('assistant', '').append(text);
      stream = { text, buffer: '', frame: 0 };
      scroll.scrollTop = scroll.scrollHeight;
      prompt.value = '';
      drafts.delete(state.active);
    }
    try {
      const next = await run(submitted);
      endStream();
      if (next) show(next);
    } catch (error) {
      endStream();
      if (kind === 'ask') {
        prompt.value = prompt.value ? submitted + '\n' + prompt.value : submitted;
        drafts.set(state.active, prompt.value);
        show(state);
      }
      $('failure').textContent = error.message;
      $('retry').hidden = !!state;
    } finally {
      operation = undefined;
      $('progress').textContent = '';
      controls();
      prompt.focus();
    }
  }

  $('cancel').onclick = async () => {
    $('cancel').disabled = true;
    try {
      await api.cancel();
    } catch (error) {
      $('failure').textContent = error.message;
      $('cancel').disabled = false;
    }
  };
  $('account').onclick = $('start').onclick = () => update('login', () => api.login());
  $('create').onclick = () => update('switch', () => api.newChat());
  $('open').onclick = () => update('switch', () => api.chooseProject());
  $('retry').onclick = () => update('load', () => api.state());
  for (const name of ['board', 'terminal']) {
    $(name).onclick = async () => {
      try {
        await api[name]();
      } catch (error) {
        $('failure').textContent = error.message;
      }
    };
  }

  prompt.oninput = () => {
    drafts.set(state.active, prompt.value);
    updateSend();
  };
  prompt.onkeydown = event => {
    if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey) return;
    event.preventDefault();
    if (!operation) $('composer').requestSubmit();
  };
  $('composer').onsubmit = event => {
    event.preventDefault();
    if (operation || !state || !prompt.value.trim()) return;
    if (state.signedIn) update('ask', text => api.ask(text));
    else $('account').click();
  };
  update('load', () => api.state());
})(window.f);
