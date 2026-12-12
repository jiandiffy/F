/** One request per trusted OpenSSH session. Compare identities before sending request data. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { account, dispatch, parseRequest, receiver } from './operations.mjs';

const lost = 'SSH 连接中断，请检查目标设备的 OpenSSH、主机指纹、密钥及 f 命令。';
const mismatch = '请核对两台设备是否登录了同一 ChatGPT 账号和工作区。';
const invalid = '无法读取对端响应，请检查两端 F 的版本和 SSH 登录脚本。';
const nonce = () => randomBytes(32).toString('hex');
const token = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function proof(identity, ...parts) {
  return createHmac('sha256', identity).update(JSON.stringify(['F/1', ...parts])).digest('hex');
}

function verify(value, expected) {
  if (!token(value) || !timingSafeEqual(Buffer.from(value), Buffer.from(expected))) throw Error(mismatch);
}

function read({ input, signal }, limit) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (input.readableEnded || input.destroyed) throw Error(lost);
    const chunks = [];
    let bytes = 0;
    function finish() {
      input.pause();
      input.off('data', data);
      input.off('end', closed);
      input.off('close', closed);
      input.off('error', closed);
      signal.removeEventListener('abort', closed);
    }
    function closed() {
      finish();
      reject(Error(lost));
    }
    function data(chunk) {
      bytes += chunk.length;
      if (bytes > limit) {
        finish();
        reject(Error('局域网数据超过上限。'));
        return;
      }
      chunks.push(chunk);
      const end = chunk.indexOf(10);
      if (end < 0) return;
      finish();
      try {
        if (end !== chunk.length - 1) throw Error(invalid);
        const frame = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!frame || typeof frame !== 'object' || Array.isArray(frame)) throw Error(invalid);
        resolve(frame);
      } catch {
        reject(Error(invalid));
      }
    }
    input.once('end', closed);
    input.once('close', closed);
    input.once('error', closed);
    signal.addEventListener('abort', closed, { once: true });
    input.on('data', data);
    input.resume();
  });
}

function write({ output, signal }, frame) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    output.write(JSON.stringify(frame) + '\n', error => {
      if (error) reject(Error(lost));
      else resolve();
    });
  });
}

function checkError(frame) {
  if (typeof frame.error === 'string') throw Error(frame.error);
}

/**
 * @param {object} channel Trusted SSH input, output and cancellation signal.
 * @param {object} context Sending F runtime.
 * @param {string[]} words Action and arguments without the SSH destination.
 * @param {string} identity Sender account checked before starting SSH.
 * @returns {Promise<object>} Remote result, after successful identity comparison.
 */
export async function request(channel, context, words, identity) {
  const client = nonce();
  await write(channel, { client });
  const hello = await read(channel, 1024);
  checkError(hello);
  if (!token(hello.server)) throw Error(invalid);
  verify(hello.proof, proof(identity, 'server', client, hello.server));
  if (await account(context) !== identity) throw Error(mismatch);
  let reply;
  try {
    await write(channel, { words, proof: proof(identity, 'client', client, hello.server, words) });
    reply = await read(channel, 13 * 1024 * 1024);
  } catch (error) {
    throw Error(error.message + ' 远端操作结果未确认，请先检查目标设备。');
  }
  checkError(reply);
  if (!Number.isSafeInteger(reply.code) || reply.code < 0 || typeof reply.stdout !== 'string' ||
      typeof reply.stderr !== 'string') throw Error(invalid);
  return { code: reply.code, stdout: reply.stdout, stderr: reply.stderr };
}

/**
 * @param {object} channel SSH input, output and cancellation signal.
 * @param {object} context Receiving F runtime.
 * @param {string} peer Direct peer address from SSH_CONNECTION.
 * @returns {Promise<void>} Resolves after one result or error frame is written.
 */
export async function respond(channel, context, peer) {
  let reply;
  try {
    const { client } = await read(channel, 1024);
    if (!token(client)) throw Error(invalid);
    const identity = await receiver(context);
    const server = nonce();
    await write(channel, { server, proof: proof(identity, 'server', client, server) });
    const frame = await read(channel, 66560);
    verify(frame.proof, proof(identity, 'client', client, server, frame.words));
    const operation = parseRequest(frame.words);
    if (await receiver(context) !== identity) throw Error(mismatch);
    const disconnected = new AbortController();
    const abort = () => disconnected.abort();
    const { input } = channel;
    if (input.readableEnded || input.destroyed) throw Error(lost);
    input.once('end', abort);
    input.once('close', abort);
    input.once('data', abort);
    input.resume();
    try {
      const signal = AbortSignal.any([channel.signal, disconnected.signal]);
      reply = await dispatch(operation, { ...context, signal }, identity, peer);
    } finally {
      input.pause();
      input.off('end', abort);
      input.off('close', abort);
      input.off('data', abort);
    }
  } catch (error) {
    const message = error.code ? '远端读写失败，请检查 F 数据目录和权限。' : error.message;
    reply = { error: message };
  }
  await write(channel, reply);
}
