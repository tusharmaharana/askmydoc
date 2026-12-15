// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TOAST_MS, ToastProvider, useToast } from '../app/ui/toast';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Buttons() {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => toast.success('Uploaded leave.pdf.')}>
        ok
      </button>
      <button type="button" onClick={() => toast.error('That file is too large.')}>
        bad
      </button>
    </>
  );
}

describe('toasts', () => {
  it('announces a success politely and an error as an alert', () => {
    render(
      <ToastProvider>
        <Buttons />
      </ToastProvider>,
    );
    act(() => screen.getByText('ok').click());
    act(() => screen.getByText('bad').click());
    expect(screen.getByRole('status').textContent).toBe('Uploaded leave.pdf.');
    expect(screen.getByRole('alert').textContent).toBe('That file is too large.');
  });

  it('removes each toast on its own after a few seconds', () => {
    render(
      <ToastProvider>
        <Buttons />
      </ToastProvider>,
    );
    expect(TOAST_MS).toBeGreaterThanOrEqual(2000);
    expect(TOAST_MS).toBeLessThanOrEqual(3000);
    act(() => screen.getByText('bad').click());
    act(() => vi.advanceTimersByTime(TOAST_MS - 1));
    expect(screen.getByRole('alert')).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
