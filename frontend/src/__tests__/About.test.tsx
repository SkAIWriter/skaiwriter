import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { HomeFooter } from '../components/About';
import { LINKS } from '../lib/links';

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
