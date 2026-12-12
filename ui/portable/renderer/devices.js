/** Keep peer responses as inert text and preserve each operation's target until it settles. */
(function devices(api) {
  const $ = id => document.getElementById(id);
  const dialog = $('network');
  const action = $('action');
  const host = $('host');
  const review = $('review');
  const panels = document.querySelectorAll('.panels button');
  const pending = new Set();
  let accountVersion = 0;
  document.addEventListener('account-change', () => {
    accountVersion++;
    $('request').reset();
    for (const id of ['inbox', 'status', 'result']) $(id).textContent = '';
    configure();
  });

  function approve(question, details) {
    $('question').textContent = question;
    $('summary').textContent = details;
    review.returnValue = 'no';
    review.showModal();
    const panel = dialog.querySelector('[aria-pressed=true]').getAttribute('aria-controls');
    $(panel).inert = true;
    return new Promise(resolve => {
      review.addEventListener('close', () => {
        $(panel).inert = false;
        resolve(review.returnValue === 'yes');
      }, { once: true });
    });
  }

  async function request(args) {
    const { code, stdout, stderr } = await api.lan(args);
    const output = [stdout, stderr].filter(Boolean).join('\n').trimEnd();
    if (code !== 0) throw Error('操作失败（退出码 ' + code + '）\n' + output);
    return output;
  }

  async function run(target, buttons, task) {
    if (pending.has(target)) return;
    const version = accountVersion;
    pending.add(target);
    for (const id of buttons) $(id).disabled = true;
    $(target).textContent = '请稍候…';
    try {
      const output = await task();
      if (version === accountVersion) $(target).textContent = output;
    } catch (error) {
      if (version === accountVersion) $(target).textContent = error.message;
    } finally {
      pending.delete(target);
      for (const id of buttons) $(id).disabled = false;
    }
  }

  function access(command) {
    return run('status', ['enable', 'disable'], () => request([command]));
  }
  $('enable').onclick = async () => {
    if (await approve('允许远程调用 F 和运行程序？', $('access').querySelector('p').textContent)) {
      await access('enable');
    }
  };
  $('disable').onclick = () => access('disable');
  $('refresh').onclick = () => run('inbox', ['refresh'], () => request(['inbox']));
  $('devices').onclick = () => {
    dialog.showModal();
    const selected = dialog.querySelector('[aria-pressed=true]');
    selected.click();
    selected.focus();
  };
  $('close').onclick = () => dialog.close();
  for (const button of panels) {
    button.onclick = () => {
      for (const candidate of panels) {
        const id = candidate.getAttribute('aria-controls');
        candidate.setAttribute('aria-pressed', String(candidate === button));
        $(id).hidden = candidate !== button;
      }
      if (!$('access').hidden) access('status');
      if (!$('mail').hidden) $('refresh').click();
    };
  }

  function configure() {
    const program = action.value === 'exec';
    const body = action.value === 'ask' || action.value === 'send';
    $('body-field').hidden = !body;
    $('cwd-field').hidden = !program && action.value !== 'ask';
    $('program-field').hidden = $('args-field').hidden = !program;
    $('body').required = body;
    $('program').required = program;
    $('body-label').textContent = action.value === 'ask' ? '任务' : '消息';
    $('run').textContent = action.selectedOptions[0].text;
    $('result').textContent = '';
  }
  action.onchange = configure;
  host.oninput = () => { $('result').textContent = ''; };
  configure();

  $('ssh').onclick = async () => {
    if (!host.reportValidity()) return;
    const address = host.value.trim();
    if (!address) return;
    if (!await approve('打开系统 SSH 终端？', address + '\n仅使用系统 SSH 身份，不校验 ChatGPT 账号。')) return;
    await run('result', ['fields'], async () => {
      await api.terminal(address);
      return '已请求打开终端';
    });
  };

  $('request').onsubmit = async event => {
    event.preventDefault();
    const address = host.value.trim();
    const command = action.value;
    const args = [command, address];
    if (!address) {
      $('result').textContent = '请输入 SSH 地址';
      return;
    }
    const cwd = $('cwd-field').hidden ? '' : $('cwd').value.trim();
    if (cwd) args.push('--cwd', cwd);
    const destination = cwd ? address + '\n' + cwd : address;
    if (command === 'exec') {
      const program = $('program').value.trim();
      if (!program) {
        $('result').textContent = '请输入程序名或路径';
        return;
      }
      args.push(program);
      const lines = $('args').value.replace(/\n+$/, '');
      if (lines) args.push(...lines.split('\n'));
      if (!await approve('在对端运行程序？', destination + '\n' + JSON.stringify(args.slice(cwd ? 4 : 2), null, 2))) return;
    }
    if (command === 'ask' || command === 'send') {
      const text = $('body').value;
      if (!text.trim()) {
        $('result').textContent = '请输入内容';
        return;
      }
      args.push(text);
      if (command === 'ask' && !await approve('请对端 F 执行任务？', destination + '\n' + text)) return;
    }
    await run('result', ['fields'], async () => {
      const response = await request(args);
      if (command === 'send') $('body').value = '';
      return response || '操作完成';
    });
  };
})(window.f);
