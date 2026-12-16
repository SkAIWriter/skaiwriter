import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { InfoTip } from '../components/ui';

describe('an info tip', () => {
  it('shows on hover outside its panel, kept inside the window, so no panel clips or covers it', () => {
    const { container } = render(
      <div style={{ overflow: 'hidden' }}>
        <InfoTip text="Anthropic: your credit balance is too low." />
      </div>,
    );
    const icon = screen.getByRole('img');
    // The icon sits at the window's left edge, where the file tree is.
    vi.spyOn(icon, 'getBoundingClientRect').mockReturnValue({ left: 2, right: 16, top: 100, bottom: 114, width: 14, height: 14, x: 2, y: 100, toJSON: () => ({}) });
    expect(screen.queryByRole('tooltip')).toBeNull();

    fireEvent.mouseEnter(icon);
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toBe('Anthropic: your credit balance is too low.');
    expect(container.contains(tip)).toBe(false);
    expect(tip.style.left).toBe('8px');
    expect(tip.style.top).toBe('120px');

    fireEvent.mouseLeave(icon);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });
});
