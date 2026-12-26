import { useEffect, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { allowDeviceNames, canChooseAudioOutput, chooseAudioOutput, chosenAudioOutput, listAudioOutputs } from '../lib/audioOutput';
import { Button, ErrorNote } from './ui';

/** Choose where sound comes out (spec §12). Kept in this browser as soon as it is chosen. */
export function AudioOutputPicker() {
  const able = canChooseAudioOutput();
  const [chosen, setChosen] = useState(chosenAudioOutput);
  const outputs = useQuery({ queryKey: ['audio-outputs'], queryFn: listAudioOutputs, enabled: able, staleTime: 0 });
  const allow = useMutation({ mutationFn: allowDeviceNames, onSuccess: () => outputs.refetch() });
  const { refetch } = outputs;
  useEffect(() => {
    if (!able) return undefined;
    // Headphones connected while the page is open appear in the list.
    const onChange = () => void refetch();
    navigator.mediaDevices.addEventListener('devicechange', onChange);
    return () => navigator.mediaDevices.removeEventListener('devicechange', onChange);
  }, [able, refetch]);

  if (!able) return <p className="text-sm text-muted">This browser can't choose a device, so sound follows your computer's sound settings.</p>;
  const list = outputs.data ?? [];
  const missing = chosen && outputs.data && !list.some((o) => o.id === chosen.id);
  const options = chosen && !list.some((o) => o.id === chosen.id) ? [...list, chosen] : list;
  return (
    <div className="space-y-3">
      <label className="block text-sm">
        <span className="mb-1 block font-medium">Play sound on</span>
        <select
          value={chosen?.id ?? ''}
          onChange={(e) => {
            const next = options.find((o) => o.id === e.target.value) ?? null;
            chooseAudioOutput(next);
            setChosen(next);
          }}
          className="h-9 w-full rounded-md border border-line bg-bg px-2 text-sm"
        >
          <option value="">System default</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
              {missing && o.id === chosen.id ? ' (not connected)' : ''}
            </option>
          ))}
        </select>
      </label>
      {missing && <p className="text-sm text-warn">{chosen.label} isn't connected. Until it is, sound uses the system default.</p>}
      {outputs.data === null && (
        <div className="flex items-center gap-3">
          <p className="flex-1 text-sm text-muted">Your browser lists your devices only after you allow the microphone. Nothing is recorded.</p>
          <Button size="sm" disabled={allow.isPending} onClick={() => allow.mutate()}>
            Show my devices
          </Button>
        </div>
      )}
      {allow.error && <p className="text-sm text-danger">The browser didn't allow the microphone, so it won't list your devices. Allow it in the browser's settings for this page, then try again.</p>}
      <ErrorNote error={outputs.error} />
    </div>
  );
}
