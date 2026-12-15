'use client';

import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
} from 'react';

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  body: ReactNode;
  confirmLabel: string;
  onConfirm(): Promise<void>;
  onCancel(): void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [pending, setPending] = useState(false);
  // The disabled attribute lands on the next render; the ref also stops a second click in the same tick.
  const inFlight = useRef(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    try {
      await onConfirm();
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  // The parent owns `open`, so the browser must not close the dialog on its own.
  function cancel(event: SyntheticEvent | KeyboardEvent) {
    event.preventDefault();
    onCancel();
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={cancel}
      onKeyDown={(event) => event.key === 'Escape' && cancel(event)}
      className="m-auto max-w-sm rounded-lg border border-rule bg-sheet p-6 text-ink backdrop:bg-ink/40"
    >
      {open && (
        <>
          <h2 id={titleId} className="font-serif text-lg font-semibold">
            {title}
          </h2>
          <p className="mt-2 text-sm text-muted">{body}</p>
          <div className="mt-6 flex justify-end gap-2">
            <button
              type="button"
              onClick={onCancel}
              className="rounded-md border border-rule px-3 py-1.5 text-sm hover:bg-paper"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => void confirm()}
              className="rounded-md bg-danger px-3 py-1.5 text-sm text-sheet hover:brightness-110 disabled:opacity-60"
            >
              {confirmLabel}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
