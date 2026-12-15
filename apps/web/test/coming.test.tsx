// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import ComingPage from '../app/coming/page';
import { FEATURES } from '../app/coming/features';

afterEach(cleanup);

describe('What\'s coming page', () => {
  it('shows the heading and the intro line', () => {
    render(<ComingPage />);
    expect(screen.getByRole('heading', { level: 1, name: "What's coming" })).toBeTruthy();
    expect(screen.getByText("Features we're planning. Nothing here works yet.")).toBeTruthy();
  });

  it('lists four Soon and six Later features with their descriptions', () => {
    render(<ComingPage />);
    const soon = within(screen.getByRole('region', { name: 'Soon' })).getAllByRole('listitem');
    const later = within(screen.getByRole('region', { name: 'Later' })).getAllByRole('listitem');
    expect(soon).toHaveLength(4);
    expect(later).toHaveLength(6);
    for (const feature of FEATURES) {
      expect(screen.getByRole('heading', { level: 3, name: feature.title })).toBeTruthy();
      expect(screen.getByText(feature.description)).toBeTruthy();
    }
    expect(screen.getByText('Conversations that remember')).toBeTruthy();
    expect(screen.getByText('More file types')).toBeTruthy();
  });

  it('does not render issue numbers', () => {
    const { container } = render(<ComingPage />);
    expect(container.textContent).not.toMatch(/#\d/);
  });
});
