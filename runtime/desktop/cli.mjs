/** Plain Node CLI, also used by an SSH server without a graphical session. */
import { execute } from './commands.mjs';

const controller = new AbortController();
for (const event of ['SIGINT', 'SIGTERM']) process.once(event, () => controller.abort());
const [command, ...args] = process.argv.slice(2);
const invoke = request => execute(request, controller.signal, {
  onUrl: url => process.stderr.write('请在这台电脑的浏览器中完成登录\n' + url + '\n'),
});

try {
  if (command === 'lan') {
    const { code, stdout, stderr } = await invoke({ kind: 'lan', args });
    process.stdout.write(stdout);
    process.stderr.write(stderr);
    process.exitCode = code;
  } else if (command === 'login-chatgpt' && !args.length) {
    await invoke({ kind: 'login' });
    console.log('已登录 ChatGPT');
  } else if (command === 'ask' && args.join(' ').trim()) {
    const result = await invoke({ kind: 'ask', text: args.join(' '), project: process.cwd() });
    console.log(result.text);
  } else {
    console.log('f ask "任务"\nf login-chatgpt\nf lan --help');
    if (!['--help', '-h', undefined].includes(command)) process.exitCode = 2;
  }
} catch (error) {
  console.error(controller.signal.aborted ? '已取消' : error.message);
  process.exitCode = 1;
}
