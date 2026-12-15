// @vitest-environment jsdom
import { MAX_UPLOAD_BYTES } from '@askmydoc/shared';
import { cleanup, render as rtlRender, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { ToastProvider } from '../app/ui/toast';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../app/api';
import { UploadButton } from '../app/documents/upload-button';
import { UPLOAD_ACCEPT } from '../app/upload-rules';

// Action results are reported as toasts, which need their provider.
const render = (ui: ReactElement) => rtlRender(ui, { wrapper: ToastProvider });

afterEach(cleanup);

function file(name: string, type: string, size?: number): File {
  const f = new File(['x'], name, { type });
  if (size !== undefined) Object.defineProperty(f, 'size', { value: size });
  return f;
}

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('no file input');
  return input;
}

describe('UploadButton', () => {
  it('accepts every supported type and passes a Markdown file on, then clears the input', async () => {
    const onUpload = vi.fn(async (_file: File) => undefined);
    render(<UploadButton label="Upload document" onUpload={onUpload} />);
    expect(fileInput().accept).toBe(UPLOAD_ACCEPT);

    await userEvent.upload(fileInput(), file('notes.md', ''));
    expect(onUpload).toHaveBeenCalledTimes(1);
    expect(onUpload.mock.calls[0]?.[0]?.name).toBe('notes.md');
    expect(fileInput().value).toBe('');
    expect((await screen.findByRole('status')).textContent).toBe(
      "Uploaded notes.md. It's being processed.",
    );
  });

  it('rejects an oversized file without uploading it', async () => {
    const onUpload = vi.fn(async () => undefined);
    render(<UploadButton label="Upload document" onUpload={onUpload} />);
    await userEvent.upload(fileInput(), file('big.pdf', 'application/pdf', MAX_UPLOAD_BYTES + 1));
    expect(screen.getByRole('alert').textContent).toBe(
      'That file is too large. The limit is 20 MB.',
    );
    expect(onUpload).not.toHaveBeenCalled();
    expect(fileInput().value).toBe('');
  });

  it('shows the friendly text of a failed upload and clears the input', async () => {
    const onUpload = vi.fn(async () => {
      throw new ApiRequestError('queue_unavailable', 503);
    });
    render(<UploadButton label="Upload document" onUpload={onUpload} />);
    await userEvent.upload(fileInput(), file('a.pdf', 'application/pdf'));
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The upload could not be queued for processing. Try again shortly.',
    );
    expect(fileInput().value).toBe('');
  });

  it('is disabled while an upload is in flight', async () => {
    let finish: () => void = () => undefined;
    const onUpload = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render(<UploadButton label="Upload document" onUpload={onUpload} />);
    await userEvent.upload(fileInput(), file('a.pdf', 'application/pdf'));
    expect((screen.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
    finish();
    expect(
      ((await screen.findByRole('button', { name: 'Upload document' })) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });
});
