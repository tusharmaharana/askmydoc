'use client';

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';

/** One entry in an ActionMenu; a disabled item stays focusable so its hint can be read. */
export type MenuItem = {
  label: string;
  onSelect(): void;
  danger?: boolean;
  disabled?: boolean;
  hint?: string;
};

/** Classes for the table cell that holds an ActionMenu: the menu's button fills the cell. */
export const MENU_CELL = 'relative w-14 border-t border-rule p-0';

export function ActionMenu({ label, items }: { label: string; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus();
    function closeOnOutside(event: PointerEvent) {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open]);

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function select(item: MenuItem) {
    if (item.disabled) return;
    close();
    item.onSelect();
  }

  function onMenuKeyDown(event: KeyboardEvent) {
    const current = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) {
      event.preventDefault();
      itemRefs.current[(current + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      itemRefs.current[event.key === 'Home' ? 0 : items.length - 1]?.focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  }

  return (
    // Stops clicks here from reaching a clickable row around the menu.
    <div
      ref={rootRef}
      data-action-menu
      className="absolute inset-0"
      onClick={(event) => event.stopPropagation()}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={items.length === 0}
        onClick={() => setOpen((was) => !was)}
        className="flex h-full w-full items-center justify-center text-body text-muted hover:bg-rule hover:text-ink disabled:cursor-not-allowed disabled:opacity-60 disabled:hover:bg-transparent"
      >
        ⋯
      </button>
      {open && (
        <div
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          className="absolute top-full right-0 z-10 mt-1 min-w-48 overflow-hidden rounded-lg border border-rule bg-sheet py-1 shadow-md"
        >
          {items.map((item, index) => (
            <button
              key={item.label}
              ref={(el) => {
                itemRefs.current[index] = el;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={item.disabled || undefined}
              onClick={() => select(item)}
              className={`flex h-10 w-full items-center px-3 text-left text-body ${item.danger ? 'text-danger' : 'text-ink'} ${item.disabled ? 'cursor-not-allowed opacity-60' : 'hover:bg-paper'}`}
            >
              {item.label}
              {item.disabled && item.hint && (
                <span className="block text-small text-muted">{item.hint}</span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
