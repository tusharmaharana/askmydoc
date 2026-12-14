// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ActionMenu, type MenuItem } from '../app/ui/action-menu';
import { ConfirmDialog } from '../app/ui/confirm-dialog';
import { Pill } from '../app/ui/pill';
import { polyfillDialog } from './dialog';

beforeAll(polyfillDialog);
afterEach(cleanup);

function items(overrides: Partial<Record<'markActive' | 'remove', () => void>> = {}): MenuItem[] {
  return [
    { label: 'Mark active', onSelect: overrides.markActive ?? vi.fn() },
    { label: 'Delete', onSelect: overrides.remove ?? vi.fn(), danger: true },
  ];
}

describe('ActionMenu', () => {
  it('opens on click', async () => {
    render(<ActionMenu label="Actions for report.pdf" items={items()} />);
    const trigger = screen.getByRole('button', { name: 'Actions for report.pdf' });
    expect(trigger.textContent).toBe('⋯');
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(screen.queryByRole('menu')).toBeNull();
    await userEvent.click(trigger);
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getAllByRole('menuitem').map((el) => el.textContent)).toEqual([
      'Mark active',
      'Delete',
    ]);
  });

  it('opens on Enter and focuses the first item', async () => {
    render(<ActionMenu label="Actions" items={items()} />);
    screen.getByRole('button', { name: 'Actions' }).focus();
    await userEvent.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Mark active' }));
  });

  it('moves between items with the arrow keys, wrapping around', async () => {
    render(<ActionMenu label="Actions" items={items()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    const [first, second] = screen.getAllByRole('menuitem');
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(second);
    await userEvent.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(first);
    await userEvent.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(second);
  });

  it('closes on Esc and returns focus to the trigger', async () => {
    render(<ActionMenu label="Actions" items={items()} />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await userEvent.click(trigger);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes when clicking outside', async () => {
    render(
      <>
        <ActionMenu label="Actions" items={items()} />
        <p>elsewhere</p>
      </>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    await userEvent.click(screen.getByText('elsewhere'));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('calls onSelect once and closes when an item is chosen', async () => {
    const remove = vi.fn();
    render(<ActionMenu label="Actions" items={items({ remove })} />);
    const trigger = screen.getByRole('button', { name: 'Actions' });
    await userEvent.click(trigger);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(remove).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('marks danger items with the danger colour', async () => {
    render(<ActionMenu label="Actions" items={items()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Delete' }).className).toContain('text-danger');
    expect(screen.getByRole('menuitem', { name: 'Mark active' }).className).not.toContain(
      'text-danger',
    );
  });

  it('shows the hint of a disabled item and does not call it', async () => {
    const onSelect = vi.fn();
    render(
      <ActionMenu
        label="Actions"
        items={[
          {
            label: 'Delete',
            onSelect,
            danger: true,
            disabled: true,
            hint: "The active file can't be deleted",
          },
        ]}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }));
    const item = screen.getByRole('menuitem', { name: /Delete/ });
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(screen.getByText("The active file can't be deleted")).toBeTruthy();
    await userEvent.click(item);
    await userEvent.keyboard('{Enter}');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('disables the trigger when there are no items', () => {
    render(<ActionMenu label="Actions" items={[]} />);
    expect(screen.getByRole('button', { name: 'Actions' }).hasAttribute('disabled')).toBe(true);
  });
});

function DialogHarness({
  onConfirm,
  onCancel = vi.fn(),
}: {
  onConfirm: () => Promise<void>;
  onCancel?: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Delete
      </button>
      <ConfirmDialog
        open={open}
        title="Delete report.pdf?"
        body="This file and everything learned from it will be removed."
        confirmLabel="Delete"
        onConfirm={async () => {
          await onConfirm();
          setOpen(false);
        }}
        onCancel={() => {
          onCancel();
          setOpen(false);
        }}
      />
    </>
  );
}

describe('ConfirmDialog', () => {
  it('shows the title and body when open', async () => {
    render(<DialogHarness onConfirm={vi.fn(async () => undefined)} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete report.pdf?' });
    expect(dialog.textContent).toContain(
      'This file and everything learned from it will be removed.',
    );
  });

  it('calls onConfirm once when confirm is clicked twice', async () => {
    let resolve!: () => void;
    const onConfirm = vi.fn(() => new Promise<void>((r) => (resolve = r)));
    render(<DialogHarness onConfirm={onConfirm} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const confirm = screen.getAllByRole('button', { name: 'Delete' })[1]!;
    await userEvent.dblClick(confirm);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(confirm.hasAttribute('disabled')).toBe(true);
    resolve();
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('cancels on Esc', async () => {
    const onCancel = vi.fn();
    render(<DialogHarness onConfirm={vi.fn(async () => undefined)} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('cancels from the Cancel button', async () => {
    const onCancel = vi.fn();
    render(<DialogHarness onConfirm={vi.fn(async () => undefined)} onCancel={onCancel} />);
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe('Pill', () => {
  it('renders each tone with its colour', () => {
    render(
      <>
        <Pill tone="ink">Active</Pill>
        <Pill tone="muted">Inactive</Pill>
        <Pill tone="refuse">Failed</Pill>
      </>,
    );
    expect(screen.getByText('Active').className).toContain('bg-ink');
    expect(screen.getByText('Inactive').className).toContain('text-muted');
    expect(screen.getByText('Failed').className).toContain('text-refuse');
  });
});
