import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AudioOutputPicker } from '../components/AudioOutputPicker';
import { applyAudioOutput, chooseAudioOutput, chosenAudioOutput } from '../lib/audioOutput';

const device = (deviceId: string, label: string, kind = 'audiooutput') => ({ deviceId, label, kind });
const NAMED = [device('mic', 'Microphone', 'audioinput'), device('default', 'Default - Speakers'), device('spk', 'Speakers'), device('hp', 'Headphones')];

let devices = NAMED;
const stop = vi.fn();
const getUserMedia = vi.fn(async () => {
  devices = NAMED;
  return { getTracks: () => [{ stop }] };
});
const setSinkId = vi.fn(async (_id: string) => undefined);

beforeEach(() => {
  devices = NAMED;
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => devices, getUserMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() } });
  Object.defineProperty(HTMLMediaElement.prototype, 'setSinkId', { configurable: true, value: setSinkId });
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
  Reflect.deleteProperty(HTMLMediaElement.prototype, 'setSinkId');
});

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AudioOutputPicker />
    </QueryClientProvider>,
  );
const optionNames = () => screen.getAllByRole('option').map((o) => o.textContent);

describe('choosing where sound plays', () => {
  it('lists the outputs, and what is chosen is what plays', async () => {
    show();
    await waitFor(() => expect(optionNames()).toEqual(['System default', 'Speakers', 'Headphones']));
    fireEvent.change(screen.getByLabelText('Play sound on'), { target: { value: 'hp' } });
    expect(chosenAudioOutput()).toEqual({ id: 'hp', label: 'Headphones' });
    await applyAudioOutput(new Audio());
    expect(setSinkId).toHaveBeenLastCalledWith('hp');
    fireEvent.change(screen.getByLabelText('Play sound on'), { target: { value: '' } });
    expect(chosenAudioOutput()).toBeNull();
  });

  it('asks for the microphone only on a click, and lets it go at once', async () => {
    devices = [device('', '')];
    show();
    const button = await screen.findByRole('button', { name: 'Show my devices' });
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(optionNames()).toContain('Headphones'));
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('says when the chosen device is gone, and plays on the default instead', async () => {
    chooseAudioOutput({ id: 'old', label: 'Old headset' });
    show();
    expect(await screen.findByText(/Old headset isn't connected/)).toBeTruthy();
    setSinkId.mockRejectedValueOnce(new Error('NotFoundError'));
    await applyAudioOutput(new Audio());
    expect(setSinkId.mock.calls).toEqual([['old'], ['']]);
  });
});
