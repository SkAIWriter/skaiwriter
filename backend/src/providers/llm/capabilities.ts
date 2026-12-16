import type { ProviderCapabilities, ProviderId } from '@skai/shared';

/**
 * What each provider's adapter does with an agent's effort and temperature. The adapters
 * read this too, so what the UI says and what is sent are the same thing.
 */
export const PROVIDER_CAPABILITIES: Record<ProviderId, ProviderCapabilities> = {
  anthropic: {
    effort: 'output effort (low, medium, high, xhigh, max), which sets how much Claude thinks',
    temperature: false,
    note: 'Current Claude models reject temperature; effort is the control.',
  },
  openai: {
    effort: 'reasoning effort (low, medium, high, xhigh, max), honored by reasoning models',
    temperature: true,
    note: 'Reasoning models may reject temperature; other OpenAI-compatible hosts ignore effort.',
  },
  gemini: {
    effort: 'thinking level (low, medium, high; xhigh and max become the highest level)',
    temperature: true,
    note: 'Temperature 0 to 2.',
  },
  xai: {
    effort: '',
    temperature: true,
    note: 'Effort is not sent to Grok.',
  },
};
