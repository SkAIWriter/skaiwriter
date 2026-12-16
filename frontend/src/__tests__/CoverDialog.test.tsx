import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DEFAULT_COVER_SIZE, type CoverRunRequest, type CoverStudio } from '@skai/shared';
import { CoverDialog } from '../components/Covers';

const estimate = { usd: 0.6, likelyUsd: 0.4, inputTokens: 0, outputTokens: 0, calls: 6, exceedsCap: false };
const STUDIO: CoverStudio = {
  settings: { size: DEFAULT_COVER_SIZE, words: { title: '', subtitle: '', author: '', spine: '', back: '' }, design: '', model: null, references: [], useStyle: true },
  versions: [],
  current: null,
  run: null,
  models: [{ id: 'gemini/gemini-3-pro-image', label: 'Gemini Nano Banana Pro', note: 'Paints covers at 4K.', estimateUsd: 0.26, maxReferences: 14 }],
  defaultModel: 'gemini/gemini-3-pro-image',
  pictures: [],
  hasStyle: false,
  pageCounts: [{ label: 'Printable draft PDF of v0003', pages: 312 }],
  estimates: { keep: estimate, new: { 'gemini/gemini-3-pro-image': { ...estimate, usd: 0.86, likelyUsd: 0.66 } } },
  workingTitle: 'The Pond',
};

const sent: Omit<CoverRunRequest, 'confirmed'>[] = [];
vi.mock('../api/client', () => ({
  api: {
    coverStudio: () => Promise.resolve(STUDIO),
    makeCover: (_pid: string, body: Omit<CoverRunRequest, 'confirmed'>) => {
      sent.push(body);
      return Promise.resolve({ ...STUDIO, run: { status: 'running', startedAt: '', hasArt: false } });
    },
    chooseCover: () => Promise.resolve(STUDIO),
    coverUrl: () => '',
    pictureUrl: () => '',
  },
}));

afterEach(() => cleanup());

function show() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <CoverDialog pid="p" onClose={() => undefined} />
    </QueryClientProvider>,
  );
}

const summary = () => screen.getByText(/full cover/).textContent ?? '';

describe('the cover dialog (spec §10.5)', () => {
  it('works the full size out as the author types, and converts units', async () => {
    show();
    await screen.findByText('Make the cover', { selector: 'h3' });
    // 200 pages of white paper at 6 × 9 in with 0.125 in bleed.
    expect(summary()).toContain('Spine 0.45 in');
    expect(summary()).toContain('12.7 in × 9.25 in');
    // A PDF build's page count fills the field.
    fireEvent.click(screen.getByRole('button', { name: /312 \(Printable draft PDF of v0003\)/ }));
    expect(summary()).toContain('Spine 0.703 in');

    fireEvent.click(screen.getByRole('button', { name: 'millimetres' }));
    expect((screen.getByLabelText(/^Trim width \(mm\)/) as HTMLInputElement).value).toBe('152.4');
    expect(summary()).toContain('Spine 17.8 mm · full cover 329 mm × 235 mm · 3886 × 2775 px');
  });

  it('starts the words from the working title and sends the whole request', async () => {
    show();
    await screen.findByText('Make the cover', { selector: 'h3' });
    expect((screen.getByLabelText('Title') as HTMLInputElement).value).toBe('The Pond');
    const make = screen.getByRole('button', { name: /Make the cover \(about \$0\.66, at most \$0\.86\)/ });
    // Painting needs a design to paint from.
    expect((make as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/misty pond/), { target: { value: 'A frog at dawn.' } });
    fireEvent.click(make);
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({ art: 'new', from: null, design: 'A frog at dawn.', model: 'gemini/gemini-3-pro-image', words: { title: 'The Pond', spine: 'The Pond' }, size: { ...DEFAULT_COVER_SIZE } });
  });
});
