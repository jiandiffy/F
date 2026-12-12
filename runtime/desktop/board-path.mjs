/** F project storage shared by the CLI and desktop. */
import path from 'node:path';

/**
 * Preserve BoardStore's FNV-1a directory name and per-conversation scene location.
 * @param {string} base F user data directory.
 * @param {string} project Absolute project path.
 * @param {string} id Conversation board identifier.
 * @returns {string} Board directory.
 */
export function boardDirectory(base, project, id) {
  const resolved = path.resolve(project);
  const slug = path.basename(resolved).replaceAll(':', '-') || 'root';
  let hash = 0xcbf29ce484222325n;
  for (const byte of Buffer.from(resolved)) hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 0x100000001b3n);
  return path.join(base, 'boards', slug + '-' + (hash % 0xffffffn).toString(16), 'conversations', id);
}
