/** Browser OAuth and local, account-scoped identity for F's SSH transport. */
import { createHash } from 'node:crypto';
import { chmod, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setGlobalProxyFromEnv } from 'node:http';
import { createRemoteJWKSet, jwtVerify, jwksCache } from 'jose';
import { atomicJSON } from '../../../packages/data-base/agent/store.mjs';
import { authRuntime } from '../scripts/provider-auth.mjs';
import network from '../scripts/network.cjs';

const issuer = 'https://auth.openai.com';
const signingKeys = new URL('/.well-known/jwks.json', issuer);

async function verify(access, directory) {
  const file = path.join(directory, 'openai-signing-keys.json');
  let cache = {};
  try {
    const stored = JSON.parse(await readFile(file, 'utf8'));
    if (stored?.uat <= Date.now()) cache = stored;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const lastUpdate = cache.uat;
  const keys = createRemoteJWKSet(signingKeys, { [jwksCache]: cache, cacheMaxAge: 86_400_000 });
  const { payload } = await jwtVerify(access, keys, {
    algorithms: ['RS256'], issuer: [issuer, issuer + '/'], requiredClaims: ['exp', 'sub'],
    audience: ['https://api.openai.com/v1', 'https://api.openai.com/v1/'],
  });
  if (cache.uat !== lastUpdate) await atomicJSON(file, cache);
  return payload;
}

/**
 * Resolve Pi's refreshed OAuth credential and scope the identifier to one user and workspace.
 * @returns {Promise<string>} Local SHA-256 digest for comparing accounts over SSH.
 */
export async function getIdentity() {
  setGlobalProxyFromEnv(network.networkEnv('gpt'));
  try {
    const { models, credentials, resolved } = await authRuntime('gpt');
    const auth = await models.getAuth('gpt', { signal: AbortSignal.timeout(20_000) });
    const credential = await credentials.read('gpt');
    if (credential?.type !== 'oauth' || !credential.access || credential.access !== auth?.auth?.apiKey ||
        !Number.isFinite(credential.expires) || credential.expires <= Date.now()) throw Error('Invalid OAuth credential');
    const payload = await verify(credential.access, resolved.cache);
    const account = payload['https://api.openai.com/auth']?.chatgpt_account_id;
    if (typeof account !== 'string' || !account || account !== credential.accountId ||
        typeof payload.sub !== 'string' || !payload.sub) throw Error('Invalid ChatGPT account');
    if ((await credentials.read('gpt'))?.access !== credential.access) throw Error('ChatGPT login changed');
    return createHash('sha256').update(JSON.stringify(['F/lan/1', account, payload.sub])).digest('hex');
  } catch (cause) {
    throw Error('无法验证 ChatGPT 账号。请检查网络和系统时间，在 F 中重新登录。', { cause });
  }
}

/**
 * Complete Pi OAuth through the local browser callback. Tokens remain in F's Pi store.
 * @param {object} options Abort signal and host callback for opening the authorization URL.
 * @returns {Promise<void>} Resolves after Pi persists the login.
 */
export async function login({ signal, onUrl }) {
  signal?.throwIfAborted();
  setGlobalProxyFromEnv(network.networkEnv('gpt'));
  const failure = new AbortController();
  const timeout = AbortSignal.timeout(180_000);
  const active = AbortSignal.any([failure.signal, timeout, ...(signal ? [signal] : [])]);
  const { models, resolved } = await authRuntime('gpt');
  // Pi races manual entry against its loopback callback. No manual input crosses the renderer.
  const prompt = async request => {
    if (request.type === 'select') return 'browser';
    if (request.type !== 'manual_code') throw Error('Unexpected OAuth prompt');
    const waiting = AbortSignal.any([active, request.signal]);
    waiting.throwIfAborted();
    return new Promise((_, reject) => waiting.addEventListener('abort', () => reject(waiting.reason), { once: true }));
  };
  const notify = event => {
    if (event.type !== 'auth_url') return;
    Promise.resolve().then(() => {
      const url = new URL(event.url);
      if (url.origin !== issuer || url.pathname !== '/oauth/authorize') throw Error('Unexpected OAuth URL');
      return onUrl(url.href);
    }).catch(cause => failure.abort(cause));
  };
  try {
    await models.login('gpt', 'oauth', { signal: active, prompt, notify }, { agentName: 'F' });
    await chmod(resolved.auth, 0o600);
  } catch (cause) {
    signal?.throwIfAborted();
    throw Error('未完成 ChatGPT 登录。请确认浏览器能访问本机 1455 端口后重试。', { cause });
  }
}
