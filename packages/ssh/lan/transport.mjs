/** OpenSSH owns user authentication and host trust. Pin one on-link address before connecting. */
import { execFile, spawn } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

function systemSSH() {
  if (process.platform === 'win32') return join(process.env.SystemRoot, 'System32', 'OpenSSH', 'ssh.exe');
  return '/usr/bin/ssh';
}
const options = [
  '-4', '-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes',
  '-oUpdateHostKeys=no', '-oClearAllForwardings=yes',
  '-oProxyCommand=none', '-oProxyJump=none', '-oPermitLocalCommand=no',
  '-oCanonicalizeHostname=no', '-oConnectTimeout=10',
  '-oServerAliveInterval=15', '-oServerAliveCountMax=2', '-oRemoteCommand=none',
];
const hostName = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,252}$/;
const lanRequired = '仅允许连接同一子网内的私有 IPv4 地址。';

function privateIP(ip) {
  return isIPv4(ip) && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}

function onLink(peer, interfaces, local) {
  if (!privateIP(peer)) return false;
  const octets = peer.split('.').map(Number);
  const addresses = Object.values(interfaces).flat();
  if (addresses.some(item => item.address === peer)) return false;
  return addresses.some(({ address, internal, netmask }) => {
    if (internal || !privateIP(address) || !isIPv4(netmask) || netmask === '0.0.0.0') return false;
    if (local && address !== local) return false;
    const mask = netmask.split('.').map(Number);
    return address.split('.').every((part, i) => ((Number(part) ^ octets[i]) & mask[i]) === 0);
  });
}

/**
 * @param {string} connection SSH_CONNECTION set by the receiving sshd.
 * @param {object} interfaces Local addresses, defaulting to the current interfaces.
 * @returns {string} Direct peer address on the receiving interface.
 */
export function incomingPeer(connection, interfaces = networkInterfaces()) {
  const fields = connection?.trim().split(/\s+/);
  if (fields?.length !== 4) throw Error(lanRequired);
  const peer = fields[0].replace(/^::ffff:/i, '');
  const local = fields[2].replace(/^::ffff:/i, '');
  if (!onLink(peer, interfaces, local)) throw Error(lanRequired);
  return peer;
}

/**
 * @param {string} target OpenSSH alias or [user@]hostname[:port].
 * @returns {string[]} Direct SSH parameters for both config resolution and connection.
 */
export function parseTarget(target) {
  const match = /^(?:([a-zA-Z0-9_][a-zA-Z0-9._-]*)@)?([^:]+)(?::(\d{1,5}))?$/.exec(target);
  if (!match || !hostName.test(match[2]) || (match[3] && (+match[3] < 1 || +match[3] > 65535))) {
    throw Error('请填写 SSH 别名或 user@host:port。');
  }
  const [, user, host, port] = match;
  const args = [...options];
  // Win32-OpenSSH omits multiplexing, X11 and DNS trust options in some releases.
  if (process.platform !== 'win32') {
    args.push('-oControlMaster=no', '-oControlPath=none', '-oVerifyHostKeyDNS=no', '-oForwardX11=no');
  }
  args.push('-oForwardAgent=no');
  if (user) args.push('-l', user);
  if (port) args.push('-p', port);
  return [...args, '--', host];
}

/**
 * @param {string} config Effective ssh -G output.
 * @param {string[]} addresses Resolved IPv4 candidates for the effective hostname.
 * @param {object} interfaces Local addresses.
 * @returns {string[]} Options that pin the selected IP without changing the known_hosts lookup.
 */
export function pinAddress(config, addresses, interfaces) {
  for (const [, value] of config.matchAll(/^(?:controlmaster|controlpath|forwardagent|forwardx11|verifyhostkeydns|proxycommand|proxyjump) (.+)$/gm)) {
    if (!['no', 'false', 'none', 'off'].includes(value.trim())) throw Error('此 SSH 配置启用了跳板、转发或共享连接，请使用直连配置。');
  }
  const ip = addresses.find(address => onLink(address, interfaces));
  if (!ip) throw Error(lanRequired);
  const name = /^hostname (\S+)$/m.exec(config)?.[1];
  const port = /^port (\d+)$/m.exec(config)?.[1];
  if (!hostName.test(name ?? '') || !port) throw Error('无法解析 SSH 主机配置。');
  const args = ['-oHostName=' + ip];
  if (name !== ip && !/^hostkeyalias /m.test(config)) {
    if (port === '22') args.push('-oHostKeyAlias=' + name);
    else args.push(`-oHostKeyAlias=[${name}]:${port}`);
  }
  return args;
}

/**
 * @param {string} target Explicit SSH destination.
 * @param {AbortSignal} signal Request deadline or caller cancellation.
 * @returns {Promise<import('node:child_process').ChildProcessWithoutNullStreams>} One non-interactive channel.
 */
export async function connect(target, signal) {
  const args = parseTarget(target);
  const ssh = systemSSH();
  const { stdout } = await promisify(execFile)(ssh, ['-G', ...args], { signal, windowsHide: true, timeout: 10000 })
    .catch(() => { throw Error('无法读取 SSH 配置，请检查系统 OpenSSH 客户端和主机别名。'); });
  const name = /^hostname (\S+)$/m.exec(stdout)?.[1];
  if (!hostName.test(name ?? '')) throw Error('无法解析 SSH 主机名。');
  const records = await lookup(name, { family: 4, all: true }).catch(() => { throw Error('无法解析 SSH 地址。'); });
  const pin = pinAddress(stdout, records.map(record => record.address), networkInterfaces());
  signal.throwIfAborted();
  return spawn(ssh, [...pin, ...args, 'f lan serve'], { windowsHide: true, shell: false });
}
