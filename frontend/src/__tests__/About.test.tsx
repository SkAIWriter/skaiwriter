import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HomeFooter } from '../components/About';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { LINKS } from '../lib/links';
import { KEY_TERMS } from '../lib/terms';

vi.mock('../api/client', () => ({ api: { config: () => Promise.resolve({ version: '0.1.0', projectsDir: '', providers: [] }) } }));
afterEach(cleanup);

describe('the home page footer', () => {
  it('shows the version, links to GitHub, and opens About and Help', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HomeFooter />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('Version 0.1.0')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'GitHub' }).getAttribute('href')).toBe(LINKS.repo);
    expect(screen.getByRole('link', { name: 'Report a problem' }).getAttribute('href')).toBe(LINKS.issues);
    fireEvent.click(screen.getByRole('button', { name: 'About' }));
    expect(await screen.findByRole('dialog', { name: 'About SkAIWriter' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    expect(await screen.findByRole('dialog', { name: 'How SkAIWriter works' })).toBeTruthy();
  });
});

describe('key terms', () => {
  it('Help ends with them', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <HomeFooter />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Help' }));
    expect(await screen.findByText('Key SkAIWriter Terms')).toBeTruthy();
    for (const t of KEY_TERMS) expect(screen.getByText(t.meaning)).toBeTruthy();
  });

  it('the README lists the same terms, word for word', () => {
    const readme = readFileSync(path.resolve(__dirname, '../../../README.md'), 'utf8');
    const section = readme.split('## Key SkAIWriter Terms')[1]?.split('\n## ')[0] ?? '';
    const listed = section.split('\n').filter((l) => l.startsWith('- **'));
    expect(listed).toEqual(KEY_TERMS.map((t) => `- **${t.word}**: ${t.meaning}`));
  });
});
