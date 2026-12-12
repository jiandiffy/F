/** Built-in SSH commands for F, using a single non-interactive channel per operation. */
import { connect, incomingPeer } from './transport.mjs';
import { account, local, parseRequest } from './operations.mjs';
import { request, respond } from './protocol.mjs';

async function receive(context) {
  const peer = incomingPeer(process.env.SSH_CONNECTION);
  const disconnected = new AbortController();
  const abort = () => disconnected.abort();
  const signal = AbortSignal.any([context.signal, disconnected.signal]);
  process.stdout.on('error', abort);
  process.stdin.on('error', abort);
  try {
    await respond({ input: process.stdin, output: process.stdout, signal }, context, peer);
    return { code: 0, stdout: '', stderr: '' };
  } finally {
    process.stdout.off('error', abort);
    process.stdin.off('error', abort);
  }
}

async function remote(words, target, context) {
  parseRequest(words);
  const identity = await account(context);
  const child = await connect(target, context.signal);
  const disconnected = new AbortController();
  const abort = () => disconnected.abort();
  const close = new Promise(resolve => child.once('close', resolve));
  child.once('error', abort);
  child.stdin.on('error', abort);
  child.stdout.on('error', abort);
  child.stderr.on('error', abort);
  child.stderr.resume();
  const signal = AbortSignal.any([context.signal, disconnected.signal]);
  const stop = () => child.kill('SIGKILL');
  signal.addEventListener('abort', stop, { once: true });
  try {
    const result = await request({ input: child.stdout, output: child.stdin, signal }, context, words, identity);
    child.stdin.end();
    if (await close !== 0) throw Error('SSH 连接异常结束，请核实远端执行结果。');
    return result;
  } finally {
    signal.removeEventListener('abort', stop);
    if (child.exitCode === null && !child.signalCode) stop();
    await close;
  }
}

/**
 * @param {string[]} args Arguments after "f lan".
 * @param {{dataDir:string, getIdentity:()=>Promise<string>, ask:(prompt:string,cwd:string,signal:AbortSignal)=>Promise<string>, signal?:AbortSignal}} runtime
 * Local F storage root, live account lookup and F invocation. Omit signal to use the built-in deadline only.
 * @returns {Promise<{code:number,stdout:string,stderr:string}>} CLI result. Only serve uses stdin/stdout directly.
 */
export async function runLan(args, runtime) {
  const [action, target, ...rest] = args;
  const deadline = AbortSignal.timeout(action === 'serve' ? 300000 : 330000);
  const signal = AbortSignal.any([deadline, ...(runtime.signal ? [runtime.signal] : [])]);
  const context = { ...runtime, signal };
  try {
    signal.throwIfAborted();
    if (args.length === 1 && action === 'serve') return await receive(context);
    if (args.length <= 1) return await local(action, context);
    return await remote([action, ...rest], target, context);
  } catch (error) {
    let message = error.message;
    if (error.code) message = '读取或保存局域网数据失败，请检查 F 的数据目录和权限。';
    if (signal.aborted) message = '操作已取消或超时，请核对远端执行结果。';
    return { code: 1, stdout: '', stderr: message + '\n' };
  }
}
