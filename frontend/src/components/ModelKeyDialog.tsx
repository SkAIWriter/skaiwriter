import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2 } from 'lucide-react';
import type { ProviderId } from '@skai/shared';
import { api, onModelKeyNeeded } from '../api/client';
import { PROVIDERS } from '../lib/providers';
import { Button, Dialog, ErrorNote, TextField } from './ui';

/**
 * Asks for a key when a step needs an AI model and no provider has one. Mounted once, at the root:
 * the API client opens it and, once a key is saved, repeats the step; "Go back" cancels the step.
 */
export function ModelKeyDialog() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const waiting = useRef<{ promise: Promise<boolean>; resolve: (saved: boolean) => void } | null>(null);
  const [provider, setProvider] = useState<ProviderId>('anthropic');
  const [key, setKey] = useState('');

  useEffect(() => {
    onModelKeyNeeded(() => {
      // Steps asking at the same time share one dialog.
      if (!waiting.current) {
        let resolve: (saved: boolean) => void = () => undefined;
        const promise = new Promise<boolean>((r) => (resolve = r));
        waiting.current = { promise, resolve };
        setOpen(true);
      }
      return waiting.current.promise;
    });
    return () => onModelKeyNeeded(null);
  }, []);

  const finish = (saved: boolean) => {
    waiting.current?.resolve(saved);
    waiting.current = null;
    setOpen(false);
    setKey('');
  };

  const form = PROVIDERS.find((p) => p.id === provider) ?? PROVIDERS[0];
  const save = useMutation({
    mutationFn: () => api.saveConfig({ [form.keyVar]: key.trim() }),
    onSuccess: (config) => {
      qc.setQueryData(['config'], config);
      finish(true);
    },
  });

  if (!open) return null;
  return (
    <Dialog title="Add an AI model key" onClose={() => finish(false)} keepOnOutsideClick>
      <div className="space-y-4 text-sm">
        <p>This step needs an AI model. SkAIWriter works with a key from any one of these. Claude is the one its writing agents were tuned on.</p>
        <fieldset className="space-y-1.5">
          {PROVIDERS.map((p) => (
            <label key={p.id} className="flex items-center gap-2">
              <input type="radio" name="provider" checked={provider === p.id} onChange={() => setProvider(p.id)} />
              {p.name}
              {p.id === 'anthropic' && <span className="text-muted">(recommended)</span>}
            </label>
          ))}
        </fieldset>
        <a href={form.keyUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">
          Get a {form.name} key <ExternalLink size={13} />
        </a>
        <TextField label="Paste your key" type="password" value={key} onChange={setKey} autoFocus hint="Saved on this computer only. Using it is charged to your account; anything that costs money shows an estimate first." />
        <ErrorNote error={save.error} />
        <div className="flex gap-2">
          <Button variant="primary" disabled={!key.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending && <Loader2 size={15} className="animate-spin" />} Save and continue
          </Button>
          <Button onClick={() => finish(false)}>Go back</Button>
        </div>
      </div>
    </Dialog>
  );
}
