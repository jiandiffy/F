/** The single F Agent composition entry. Each conversation owns its Cordis tree. */
import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import remote, { remoteTools } from '../adapters/fy-remote.ts';
import whiteboard from '../adapters/fy-whiteboard.ts';
import providers from '../adapters/sources.ts';
import mcp from '../adapters/fy-mcp.ts';

export default async function (pi: ExtensionAPI) {
  const root = path.resolve(import.meta.dirname, '../../..');
  const entry = path.join(process.env.F_HARNESS_DIR ?? path.join(root, 'runtime/harness'), 'src/index.mjs');
  const { startHarness } = await import(pathToFileURL(entry).href);
  let remoteFileSystem;
  if (process.env.F_REMOTE_PROJECT) {
    const remoteProject = JSON.parse(process.env.F_REMOTE_PROJECT);
    const { remoteSkillFileSystem } = await import(pathToFileURL(path.join(path.dirname(path.dirname(entry)), 'src/adapters/remote-skills.mjs')).href);
    remoteFileSystem = remoteSkillFileSystem(remoteProject, remoteTools(remoteProject).run);
  }
  const adapters: [string, ExtensionFactory][] = [['f-model-providers', providers]];
  if (process.env.F_DISTRIBUTION !== 'portable') {
    const { default: cbc } = await import('../providers/cbc/src/index.ts');
    const { default: cbi } = await import('../providers/cbi/src/index.ts');
    adapters.push(['f-model-cbc', cbc], ['f-model-cbi', cbi]);
  }
  adapters.push(['f-mcp', mcp], ['f-remote-tools', remote], ['f-whiteboard-tools', whiteboard]);
  await startHarness(pi, { root, remoteFileSystem, adapters });
}
