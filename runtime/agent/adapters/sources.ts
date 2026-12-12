import { createProvider } from '@earendil-works/pi-ai';
import { builtinProviders } from '@earendil-works/pi-ai/providers/all';
import { catalogModels, bindCatalog } from '../scripts/gpt-catalog.mjs';
import { providerProfiles } from '../../../auth/providers.mjs';

export default async function(pi, env = process.env) {
  const profiles = await providerProfiles();
  const providers = builtinProviders();
  for (const [name, upstream] of [['deepseek', 'deepseek'], ['openai', 'openai-codex']] as const) {
    const original = providers.find(provider => provider.id === upstream);
    if (!original) throw Error('Missing Pi provider ' + upstream);
    const id = profiles.find(profile => profile.name === name)!.provider;
    const models = original.getModels().map(model => ({ ...model, provider: id }));
    if (name === 'openai' && !models.some(model => model.id === 'gpt-6.2-sol')) {
      // The pinned Pi catalog predates 6.2 Sol. Pi 1.6 gives both Sol versions
      // the same limits, reasoning levels and pricing for the Codex transport.
      const sol = models.find(model => model.id === 'gpt-6.1-sol');
      if (sol) models.push({ ...sol, id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol' });
    }
    if (name === 'openai') {
      const bundled = [...models];
      models.splice(0, models.length, ...await catalogModels(bundled, env));
      if (pi.on) bindCatalog(pi, models, bundled, env);
    }
    pi.registerProvider(createProvider({
      id, name: id, baseUrl: original.baseUrl, headers: original.headers,
      auth: original.auth,
      models,
      api: {
        stream: (model, context, options) => original.stream(model, context, options),
        streamSimple: (model, context, options) => original.streamSimple(model, context, options),
      },
    }));
  }
}
