import { PROVIDER_IDS, PROVIDER_LABELS, type ProviderId, type ProviderStatus } from '@skai/shared';
import { env } from '../../env';
import { AnthropicProvider } from './anthropic';
import { GeminiProvider } from './gemini';
import { OpenAiCompatibleProvider } from './openaiCompatible';
import { NoModelKeyError, ProviderNotConfiguredError, type LlmProvider } from './types';

/**
 * Each provider's model when an agent names none. With a key for any one provider the whole app
 * runs: an agent whose provider has no key uses another provider's default. Keep these current
 * as providers release models; each must be priced in config/prices.json (the registry test checks).
 */
export const DEFAULT_MODELS: Record<ProviderId, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-6.2-sol',
  gemini: 'gemini-4-hydrogen',
  xai: 'grok-4.7',
};
const DEFAULT_XAI_BASE_URL = 'https://api.x.ai/v1';

interface ProviderConfig {
  apiKey?: string;
  defaultModel: string;
  baseUrl?: string;
}

function configFor(id: ProviderId): ProviderConfig {
  const e = env();
  switch (id) {
    case 'anthropic':
      return { apiKey: e.ANTHROPIC_API_KEY, defaultModel: e.ANTHROPIC_DEFAULT_MODEL ?? DEFAULT_MODELS.anthropic };
    case 'openai':
      return { apiKey: e.OPENAI_API_KEY, defaultModel: e.OPENAI_DEFAULT_MODEL ?? (e.OPENAI_BASE_URL ? '' : DEFAULT_MODELS.openai), baseUrl: e.OPENAI_BASE_URL };
    case 'gemini':
      return { apiKey: e.GEMINI_API_KEY, defaultModel: e.GEMINI_DEFAULT_MODEL ?? DEFAULT_MODELS.gemini };
    case 'xai':
      return {
        apiKey: e.XAI_API_KEY,
        defaultModel: e.XAI_DEFAULT_MODEL ?? DEFAULT_MODELS.xai,
        baseUrl: e.XAI_BASE_URL ?? DEFAULT_XAI_BASE_URL,
      };
  }
}

function build(id: ProviderId, apiKey: string, baseUrl?: string): LlmProvider {
  switch (id) {
    case 'anthropic':
      return new AnthropicProvider(apiKey);
    case 'gemini':
      return new GeminiProvider(apiKey);
    case 'openai':
    case 'xai':
      return new OpenAiCompatibleProvider({ id, apiKey, baseUrl });
  }
}

const cache = new Map<string, LlmProvider>();

export function providerStatuses(): ProviderStatus[] {
  return PROVIDER_IDS.map((id) => {
    const c = configFor(id);
    return { id, label: PROVIDER_LABELS[id], configured: Boolean(c.apiKey), defaultModel: c.defaultModel, baseUrl: c.baseUrl };
  });
}

export interface ResolvedModel {
  provider: LlmProvider;
  model: string;
  /** Set when the agent's own provider or model was unusable and another was chosen. */
  substitutedFrom?: string;
}

/**
 * Pick the provider and model for an agent. If the agent's provider has no
 * key, fall back to the first configured provider and its default model.
 */
export function resolveModel(providerId: ProviderId, model: string): ResolvedModel {
  const wanted = configFor(providerId);
  const wantedModel = model || wanted.defaultModel;
  if (wanted.apiKey && wantedModel) {
    return { provider: getProvider(providerId), model: wantedModel };
  }
  for (const id of PROVIDER_IDS) {
    const c = configFor(id);
    if (c.apiKey && c.defaultModel) {
      return { provider: getProvider(id), model: c.defaultModel, substitutedFrom: `${providerId}/${wantedModel || '(default)'}` };
    }
  }
  throw new NoModelKeyError();
}

function getProvider(id: ProviderId): LlmProvider {
  const c = configFor(id);
  if (!c.apiKey) throw new ProviderNotConfiguredError(`${PROVIDER_LABELS[id]} has no API key`);
  const key = `${id}|${c.apiKey}|${c.baseUrl ?? ''}`;
  let provider = cache.get(key);
  if (!provider) {
    provider = build(id, c.apiKey, c.baseUrl);
    cache.set(key, provider);
  }
  return provider;
}

/** Drop cached clients after the Config screen changes keys. */
export function resetProviders(): void {
  cache.clear();
}
