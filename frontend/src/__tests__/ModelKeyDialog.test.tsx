import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MODEL_KEY_NEEDED } from '@skai/shared';
import { api, ApiError } from '../api/client';
import { ModelKeyDialog } from '../components/ModelKeyDialog';

/** A server with no model key until one is saved: the chat answers "no key", then answers properly. */
let keySaved = false;
const calls: { method: string; url: string; body: unknown }[] = [];
function json(status: number, data: unknown): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

beforeEach(() => {
  keySaved = false;
  calls.length = 0;
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body: unknown = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method: init.method ?? 'GET', url, body });
    if (url === '/api/config' && init.method === 'PUT') {
      keySaved = true;
      return json(200, { projectsDir: '', providers: [], search: [], tts: [] });
    }
    if (!keySaved) return json(412, { error: 'This step needs an AI model.', code: MODEL_KEY_NEEDED });
    return json(200, { reply: 'Hello' });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ModelKeyDialog />
    </QueryClientProvider>,
  );
}

describe('a step that needs a model, with no key', () => {
  it('asks for a key from any provider, saves it, and repeats the step', async () => {
    show();
    const step = api.sendChat('p', 'A story about a fox.');
    expect(await screen.findByRole('dialog', { name: 'Add an AI model key' })).toBeTruthy();
    fireEvent.click(screen.getByLabelText(/Google \(Gemini\)/));
    expect(screen.getByRole('link', { name: /Get a Google \(Gemini\) key/ }).getAttribute('href')).toBe('https://aistudio.google.com/apikey');
    fireEvent.change(screen.getByLabelText(/Paste your key/), { target: { value: ' gm-key ' } });
    fireEvent.click(screen.getByRole('button', { name: /Save and continue/ }));

    expect(await step).toEqual({ reply: 'Hello' });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(['POST /api/projects/p/chat', 'PUT /api/config', 'POST /api/projects/p/chat']);
    expect(calls[1]?.body).toEqual({ GEMINI_API_KEY: 'gm-key' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('"Go back" cancels the step with the server’s words', async () => {
    show();
    const step = api.sendChat('p', 'A story about a fox.');
    fireEvent.click(await screen.findByRole('button', { name: 'Go back' }));
    const err = await step.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe(MODEL_KEY_NEEDED);
    expect(calls).toHaveLength(1);
  });
});
