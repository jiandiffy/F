/** Create offline login fixtures in fresh, isolated F data directories. */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const root = process.argv[2];
const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const kid = randomUUID();
const accountId = randomUUID();
const jwks = { keys: [{ ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256' }] };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const save = (file, value) => writeFile(file, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
const expires = Date.now() + 3_600_000;
for (const [role, sub] of [['sender', 'local'], ['receiver', 'local'], ['other', 'different']]) {
  const agent = join(root, role, 'agent');
  const claims = {
    sub, exp: Math.floor(expires / 1000), jti: randomUUID(),
    iss: 'https://auth.openai.com', aud: 'https://api.openai.com/v1',
    'https://api.openai.com/auth': { chatgpt_account_id: accountId },
  };
  const unsigned = encode({ alg: 'RS256', kid }) + '.' + encode(claims);
  const access = unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
  await mkdir(join(agent, 'cache'), { recursive: true, mode: 0o700 });
  await save(join(agent, 'cache/openai-signing-keys.json'), { jwks, uat: Date.now() });
  await save(join(agent, 'auth.json'), { gpt: { type: 'oauth', expires, accountId, access, refresh: 'unused' } });
}
