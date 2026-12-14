import { describe, expect, it } from 'vitest';
import { formatSize, formatWhen } from '../app/format';

describe('formatWhen', () => {
  const now = new Date(2026, 11, 15, 12, 0);

  it('shows Today with the time for the same day', () => {
    expect(formatWhen(new Date(2026, 11, 15, 9, 41).toISOString(), now)).toBe('Today, 09:41');
  });

  it('shows Yesterday with the time for the previous day', () => {
    expect(formatWhen(new Date(2026, 11, 14, 18, 20).toISOString(), now)).toBe('Yesterday, 18:20');
  });

  it('shows the full date for anything older', () => {
    expect(formatWhen(new Date(2026, 11, 13, 16, 2).toISOString(), now)).toBe('13 Dec 2026, 16:02');
  });

  it('treats a time just before midnight yesterday as yesterday', () => {
    const justAfterMidnight = new Date(2026, 0, 1, 0, 5);
    expect(formatWhen(new Date(2025, 11, 31, 23, 59).toISOString(), justAfterMidnight)).toBe(
      'Yesterday, 23:59',
    );
  });
});

describe('formatSize', () => {
  it('shows kilobytes rounded below one megabyte', () => {
    expect(formatSize(12_288)).toBe('12 KB');
    expect(formatSize(348_160)).toBe('340 KB');
  });

  it('shows megabytes with one decimal', () => {
    expect(formatSize(1_153_434)).toBe('1.1 MB');
  });

  it('shows bytes below one kilobyte', () => {
    expect(formatSize(512)).toBe('512 B');
  });
});
