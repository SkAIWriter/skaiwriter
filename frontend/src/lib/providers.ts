import type { ConfigKey, ProviderId } from '@skai/shared';

/** The model providers' settings, for the Config screen and the add-a-key dialog. */
export interface ProviderForm {
  id: ProviderId;
  /** What the author knows it as. */
  name: string;
  keyVar: ConfigKey;
  modelVar: ConfigKey;
  baseUrlVar?: ConfigKey;
  modelHint: string;
  /** Where to make a key. */
  keyUrl: string;
}

export const PROVIDERS: [ProviderForm, ...ProviderForm[]] = [
  {
    id: 'anthropic',
    name: 'Anthropic (Claude)',
    keyVar: 'ANTHROPIC_API_KEY',
    modelVar: 'ANTHROPIC_DEFAULT_MODEL',
    modelHint: 'Leave it, or name another Claude model',
    keyUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    id: 'openai',
    name: 'OpenAI (GPT)',
    keyVar: 'OPENAI_API_KEY',
    modelVar: 'OPENAI_DEFAULT_MODEL',
    baseUrlVar: 'OPENAI_BASE_URL',
    modelHint: 'Leave it for OpenAI; another host needs the model name it expects',
    keyUrl: 'https://platform.openai.com/api-keys',
  },
  {
    id: 'gemini',
    name: 'Google (Gemini)',
    keyVar: 'GEMINI_API_KEY',
    modelVar: 'GEMINI_DEFAULT_MODEL',
    modelHint: 'Leave it, or name another Gemini model',
    keyUrl: 'https://aistudio.google.com/apikey',
  },
  {
    id: 'xai',
    name: 'xAI (Grok)',
    keyVar: 'XAI_API_KEY',
    modelVar: 'XAI_DEFAULT_MODEL',
    baseUrlVar: 'XAI_BASE_URL',
    modelHint: 'Leave it, or name another Grok model',
    keyUrl: 'https://console.x.ai',
  },
];
