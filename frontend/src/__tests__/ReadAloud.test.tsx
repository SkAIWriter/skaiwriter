import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { SpeechCheck, SpeechEstimate } from '@skai/shared';
import { CheckResult, costText } from '../components/ReadAloud';

vi.mock('../api/client', () => ({ api: {} }));
afterEach(cleanup);

const DOUBT = { at: 680, before: 'nothing at all and then', wrote: 'the door', after: '', heard: '' };
const show = (check: SpeechCheck) => {
  const listened: number[] = [];
  render(<CheckResult check={check} onListen={(at) => listened.push(at)} />);
  return listened;
};

describe('what the check of a reading found', () => {
  it('lists each doubtful place, and plays from it', () => {
    const listened = show({ pieces: 22, checked: 22, doubts: [DOUBT, { ...DOUBT, at: 3700, wrote: 'opened', heard: 'burned' }] });
    expect(screen.getByText(/2 places may not match your text/)).toBeTruthy();
    expect(screen.getByText('Seems to be missing')).toBeTruthy();
    expect(screen.getByText('Heard: “burned”')).toBeTruthy();
    expect(screen.getByRole('button', { name: '1:01:40' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '11:20' }));
    expect(listened).toEqual([680]);
  });

  it('never calls audio checked when it was not', () => {
    show({ pieces: 5, checked: 0, doubts: [] });
    expect(screen.getByText('This audio was not checked against your text.')).toBeTruthy();
    cleanup();
    show({ pieces: 5, checked: 4, doubts: [] });
    expect(screen.getByText(/no missing or changed words found\. 1 of 5 pieces could not be checked/)).toBeTruthy();
  });
});

describe('the price shown', () => {
  const E: SpeechEstimate = { provider: 'OpenAI', characters: 10000, remaining: 10000, usd: 0.3, pronunciationUsed: 0, pronunciationIgnored: 0, cached: false, checks: true, check: null, exceedsCap: false };
  it('is for what is not made yet', () => {
    expect(costText(E)).toBe('about $0.30');
    expect(costText({ ...E, remaining: 800, usd: 0.02 })).toBe('about $0.02 for the 800 not made yet');
    expect(costText({ ...E, remaining: 0, usd: 0 })).toBe('free (every piece is already made)');
    expect(costText({ ...E, cached: true })).toBe('free (already made)');
  });
});
