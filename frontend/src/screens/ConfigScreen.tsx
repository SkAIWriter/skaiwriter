import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ConfigKey, ConfigUpdate, ProviderId } from '@skai/shared';
import { api } from '../api/client';
import { TopBar } from '../components/TopBar';
import { Badge, Button, ErrorNote, TextField } from '../components/ui';

interface ProviderForm {
  id: ProviderId;
  keyVar: ConfigKey;
  modelVar: ConfigKey;
  baseUrlVar?: ConfigKey;
  modelHint: string;
}

const PROVIDERS: ProviderForm[] = [
  { id: 'anthropic', keyVar: 'ANTHROPIC_API_KEY', modelVar: 'ANTHROPIC_DEFAULT_MODEL', modelHint: 'e.g. claude-opus-5-5' },
  {
    id: 'openai',
    keyVar: 'OPENAI_API_KEY',
    modelVar: 'OPENAI_DEFAULT_MODEL',
    baseUrlVar: 'OPENAI_BASE_URL',
    modelHint: 'The model name your host expects',
  },
  { id: 'gemini', keyVar: 'GEMINI_API_KEY', modelVar: 'GEMINI_DEFAULT_MODEL', modelHint: 'The Gemini model name' },
  { id: 'xai', keyVar: 'XAI_API_KEY', modelVar: 'XAI_DEFAULT_MODEL', baseUrlVar: 'XAI_BASE_URL', modelHint: 'The Grok model name' },
];

export function ConfigScreen() {
  const qc = useQueryClient();
  const config = useQuery({ queryKey: ['config'], queryFn: api.config });
  const [draft, setDraft] = useState<ConfigUpdate>({});
  const save = useMutation({
    mutationFn: () => api.saveConfig(draft),
    onSuccess: (data) => {
      qc.setQueryData(['config'], data);
      setDraft({});
    },
  });

  const set = (key: ConfigKey) => (v: string) => setDraft((d) => ({ ...d, [key]: v }));
  const dirty = Object.keys(draft).length > 0;

  return (
    <div className="flex h-full flex-col">
      <TopBar>
        <span className="text-sm text-muted">/ Config</span>
      </TopBar>
      <main className="mx-auto w-full max-w-2xl flex-1 overflow-y-auto px-4 py-8">
        <h1 className="text-xl font-semibold">Config</h1>
        <p className="mt-1 text-sm text-muted">
          Keys are saved to <code className="font-mono">.env</code> in the SkAIWriter folder, never inside a project. Leave a key
          blank to keep the current one.
        </p>
        {config.data && (
          <p className="mt-1 text-sm text-muted">
            Projects folder: <code className="font-mono">{config.data.projectsDir}</code>
          </p>
        )}
        <ErrorNote error={config.error ?? save.error} />

        <section className="mt-6 space-y-4">
          {PROVIDERS.map((p) => {
            const status = config.data?.providers.find((s) => s.id === p.id);
            return (
              <div key={p.id} className="rounded-lg border border-line bg-surface p-4">
                <div className="mb-3 flex items-center gap-2">
                  <h2 className="font-medium">{status?.label ?? p.id}</h2>
                  {status?.configured ? <Badge tone="ok">configured</Badge> : <Badge>no key</Badge>}
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="API key" type="password" value={draft[p.keyVar] ?? ''} onChange={set(p.keyVar)} placeholder={status?.configured ? '•••••••• (saved)' : ''} />
                  <TextField
                    label="Default model"
                    value={draft[p.modelVar] ?? status?.defaultModel ?? ''}
                    onChange={set(p.modelVar)}
                    hint={p.modelHint}
                  />
                  {p.baseUrlVar && (
                    <div className="sm:col-span-2">
                      <TextField
                        label="Base URL"
                        value={draft[p.baseUrlVar] ?? status?.baseUrl ?? ''}
                        onChange={set(p.baseUrlVar)}
                        hint={p.id === 'openai' ? 'Leave blank for OpenAI. Set it for any OpenAI-compatible host, such as Groq or DeepSeek.' : undefined}
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}

          <div className="rounded-lg border border-line bg-surface p-4">
            <div className="mb-3 flex items-center gap-2">
              <h2 className="font-medium">Web search</h2>
              {config.data?.webSearchProvider ? <Badge tone="ok">using {config.data.webSearchProvider}</Badge> : <Badge>no key</Badge>}
            </div>
            <p className="mb-3 text-sm text-muted">Tries Brave, then Gemini's Google Search, then Claude's web search: whichever have keys, in that order. If one fails, the next is tried.</p>
            <TextField label="Brave API key" type="password" value={draft.BRAVE_SEARCH_API_KEY ?? ''} onChange={set('BRAVE_SEARCH_API_KEY')} />
          </div>

          <div className="rounded-lg border border-line bg-surface p-4">
            <div className="mb-3 flex items-center gap-2">
              <h2 className="font-medium">Read-aloud</h2>
              {config.data?.ttsProvider ? <Badge tone="ok">using {config.data.ttsProvider}</Badge> : <Badge>no key</Badge>}
            </div>
            <p className="mb-3 text-sm text-muted">
              Uses ElevenLabs when it has a key. Otherwise it uses OpenAI's voices with your OpenAI key.
            </p>
            <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <TextField label="OpenAI voice (optional)" value={draft.OPENAI_TTS_VOICE ?? ''} onChange={set('OPENAI_TTS_VOICE')} placeholder="marin" />
              <TextField label="OpenAI speech model (optional)" value={draft.OPENAI_TTS_MODEL ?? ''} onChange={set('OPENAI_TTS_MODEL')} placeholder="gpt-4o-mini-tts" />
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <TextField label="ElevenLabs API key" type="password" value={draft.ELEVENLABS_API_KEY ?? ''} onChange={set('ELEVENLABS_API_KEY')} />
              <TextField label="Voice ID (optional)" value={draft.ELEVENLABS_VOICE_ID ?? ''} onChange={set('ELEVENLABS_VOICE_ID')} />
              <TextField label="Model (optional)" value={draft.ELEVENLABS_MODEL ?? ''} onChange={set('ELEVENLABS_MODEL')} placeholder="eleven_multilingual_v2" />
            </div>
          </div>
        </section>

        <div className="sticky bottom-0 mt-6 flex items-center justify-end gap-2 border-t border-line bg-bg/95 py-3">
          <span className="mr-auto text-xs text-muted">{dirty ? 'Unsaved changes' : save.isSuccess ? 'Saved.' : ''}</span>
          <Button disabled={!dirty} onClick={() => setDraft({})}>
            Discard
          </Button>
          <Button variant="primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </main>
    </div>
  );
}
