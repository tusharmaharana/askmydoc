// @vitest-environment jsdom
import type { AskResponse, Citation } from '@askmydoc/shared';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEADER_BAR } from '../app/ui/page-layout';
import { AppShell } from '../app/app-shell';
import { Answer } from '../app/ask/answer';
import { useConversation } from '../app/ask/conversation';
import AskPage from '../app/ask/page';
import { answer, apiError, json, me, stubApi } from './fake-api';

vi.mock('next/navigation', () => ({ usePathname: () => '/ask' }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const HINT = 'Each question is answered on its own. This conversation clears when you reload.';

function citation(n: number, documentTitle: string, page: number): Citation {
  return {
    versionNo: 1,
    quote: 'Staff get 25 days of leave.',
    documentId: `22222222-2222-4222-8222-00000000000${n}`,
    versionId: `33333333-3333-4333-8333-00000000000${n}`,
    documentTitle,
    page,
  };
}

const twoSources: AskResponse = {
  answer: 'Staff get 25 days of leave, plus public holidays.',
  refused: false,
  citations: [citation(1, 'Leave policy', 4), citation(2, 'Handbook', 12)],
};

function deferred() {
  let resolve!: (res: Response) => void;
  const promise = new Promise<Response>((r) => (resolve = r));
  return { promise, resolve };
}

function signedIn(ask: () => Response | Promise<Response>) {
  return stubApi({
    'GET /api/auth/me': () => json(me),
    'GET /api/health': () => json({ db: 'up', models: 'up', provider: 'qwen-local' }),
    'POST /api/ask': ask,
    'POST /api/auth/logout': () => new Response(null, { status: 204 }),
  });
}

async function ask(question: string) {
  const input = await screen.findByRole('textbox', { name: 'Ask a question' });
  await userEvent.type(input, question);
  await userEvent.click(screen.getByRole('button', { name: 'Ask' }));
}

function askPage() {
  return render(
    <AppShell>
      <AskPage />
    </AppShell>,
  );
}

describe('Ask page', () => {
  it('centres the input until the first question, then docks it below the messages', async () => {
    signedIn(() => json(answer));
    askPage();
    const form = () => screen.getByRole('textbox', { name: 'Ask a question' }).closest('form');
    await screen.findByRole('textbox', { name: 'Ask a question' });
    expect(form()?.closest('[data-composer]')?.getAttribute('data-composer')).toBe('centred');
    await ask('How often do I oil the chain?');
    expect(form()?.closest('[data-composer]')?.getAttribute('data-composer')).toBe('docked');
    expect(screen.getByRole('list', { name: 'Conversation' })).toBeTruthy();
  });

  it('has a subheading and a header the height of the viewer header', async () => {
    signedIn(() => json(answer));
    askPage();
    const heading = await screen.findByRole('heading', { level: 1, name: 'Ask' });
    expect(heading.closest('header')?.className).toContain(HEADER_BAR);
    expect(screen.getByText('Answers come only from your enabled documents.')).toBeTruthy();
  });

  it('shows the question as a right-aligned bubble and Thinking… while it is answered', async () => {
    const reply = deferred();
    signedIn(() => reply.promise);
    askPage();
    await ask('How much leave do I get?');
    const bubble = screen.getByText('How much leave do I get?');
    expect(bubble.parentElement?.className).toContain('justify-end');
    expect(screen.getByText('Thinking…')).toBeTruthy();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Ask a question' }).disabled).toBe(
      true,
    );
    reply.resolve(json(twoSources));
    await screen.findByText(twoSources.answer);
    expect(screen.queryByText('Thinking…')).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Ask a question' }).disabled).toBe(
      false,
    );
  });

  it('sends the question and clears the input', async () => {
    const api = signedIn(() => json(answer));
    askPage();
    await ask('How often do I oil the chain?');
    await screen.findByText(answer.answer);
    expect(api.calls('POST /api/ask')).toBe(1);
    expect(JSON.parse(String(api.fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
      question: 'How often do I oil the chain?',
    });
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Ask a question' }).value).toBe(
      '',
    );
  });

  it('returns focus to the input when the answer arrives', async () => {
    const reply = deferred();
    signedIn(() => reply.promise);
    askPage();
    await ask('How much leave do I get?');
    const input = screen.getByRole('textbox', { name: 'Ask a question' });
    expect(document.activeElement).not.toBe(input);
    reply.resolve(json(twoSources));
    await screen.findByText(twoSources.answer);
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it('does not send a blank question', async () => {
    const api = signedIn(() => json(answer));
    askPage();
    await ask('   ');
    expect(api.calls('POST /api/ask')).toBe(0);
  });

  it('shows the refusal text without markers', async () => {
    signedIn(() => json({ answer: '', citations: [], refused: true, reason: 'no_evidence' }));
    askPage();
    await ask('What is the wifi password?');
    expect(
      await screen.findByText("I couldn't find an answer to that in your documents."),
    ).toBeTruthy();
    expect(
      screen.getByText('Nothing in your enabled documents answered this, so no answer is given.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Source/ })).toBeNull();
  });

  it('shows the API error and keeps the question', async () => {
    signedIn(() => apiError(503, 'models_unavailable'));
    askPage();
    await ask('How much leave do I get?');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'The language model is not reachable right now. Try again shortly.',
    );
    expect(screen.getByText('How much leave do I get?')).toBeTruthy();
  });

  it('shows the hint under the input', async () => {
    signedIn(() => json(answer));
    askPage();
    expect(await screen.findByText(HINT)).toBeTruthy();
  });

  it('keeps an answer that arrives while another page is shown, and marks Ask meanwhile', async () => {
    const reply = deferred();
    signedIn(() => reply.promise);
    const { rerender } = askPage();
    expect(screen.queryByRole('img', { name: 'Answer in progress' })).toBeNull();
    await ask('How much leave do I get?');
    rerender(<AppShell>Documents page</AppShell>);
    expect(screen.queryByText('Thinking…')).toBeNull();
    expect(screen.getByRole('img', { name: 'Answer in progress' })).toBeTruthy();
    reply.resolve(json(twoSources));
    await waitFor(() =>
      expect(screen.queryByRole('img', { name: 'Answer in progress' })).toBeNull(),
    );
    rerender(
      <AppShell>
        <AskPage />
      </AppShell>,
    );
    expect(screen.getByText('How much leave do I get?')).toBeTruthy();
    expect(screen.getByText(twoSources.answer)).toBeTruthy();
  });

  it('shows Thinking… again on returning to Ask while the question is pending', async () => {
    const reply = deferred();
    signedIn(() => reply.promise);
    const { rerender } = askPage();
    await ask('How much leave do I get?');
    rerender(<AppShell>Documents page</AppShell>);
    expect(screen.queryByText('Thinking…')).toBeNull();
    rerender(
      <AppShell>
        <AskPage />
      </AppShell>,
    );
    expect(screen.getByText('How much leave do I get?')).toBeTruthy();
    expect(screen.getByText('Thinking…')).toBeTruthy();
    reply.resolve(json(twoSources));
    await screen.findByText(twoSources.answer);
  });

  it('a reply that arrives after sign-out is dropped', async () => {
    const reply = deferred();
    signedIn(() => reply.promise);
    const first = askPage();
    await ask('How much leave do I get?');
    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    reply.resolve(json(twoSources));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText('How much leave do I get?')).toBeNull();
    expect(screen.queryByText(twoSources.answer)).toBeNull();
    first.unmount();

    askPage();
    await screen.findByRole('textbox', { name: 'Ask a question' });
    expect(screen.queryByText('How much leave do I get?')).toBeNull();
    expect(screen.queryByText(twoSources.answer)).toBeNull();
    expect(screen.queryByRole('img', { name: 'Answer in progress' })).toBeNull();
  });

  it('a 401 from asking returns to sign-in and the next session starts empty', async () => {
    signedIn(() => apiError(401, 'unauthorized'));
    const first = askPage();
    await ask('How much leave do I get?');
    await screen.findByRole('link', { name: 'Sign in with GitHub' });
    first.unmount();

    askPage();
    await screen.findByRole('textbox', { name: 'Ask a question' });
    expect(screen.queryByText('How much leave do I get?')).toBeNull();
    expect(screen.queryByText('Your session has ended. Sign in again.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('useConversation', () => {
  function ClearButton() {
    const { clear } = useConversation();
    return (
      <button type="button" onClick={clear}>
        Clear
      </button>
    );
  }

  it('drops a reply for a turn that was cleared', async () => {
    const reply = deferred();
    signedIn(() => reply.promise);
    render(
      <AppShell>
        <AskPage />
        <ClearButton />
      </AppShell>,
    );
    await ask('How much leave do I get?');
    await userEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('How much leave do I get?')).toBeNull();
    reply.resolve(json(twoSources));
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByText(twoSources.answer)).toBeNull();
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Ask a question' }).disabled).toBe(
      false,
    );
  });
});

describe('Answer', () => {
  it('puts numbered markers after the text and lists the sources', () => {
    const { container } = render(<Answer reply={twoSources} onCite={() => undefined} />);
    const first = screen.getByRole('button', { name: 'Source 1: Leave policy, page 4' });
    const second = screen.getByRole('button', { name: 'Source 2: Handbook, page 12' });
    expect([first.textContent, second.textContent]).toEqual(['1', '2']);
    const text = screen.getByText(twoSources.answer);
    expect(text.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const sources = within(container.querySelector('ol') as HTMLElement).getAllByRole('button');
    expect(sources.map((s) => s.textContent)).toEqual([
      '1 · Leave policy, page 4',
      '2 · Handbook, page 12',
    ]);
  });

  it('calls onCite with the citation of the marker or source clicked', async () => {
    const onCite = vi.fn();
    render(<Answer reply={twoSources} onCite={onCite} />);
    await userEvent.click(screen.getByRole('button', { name: 'Source 2: Handbook, page 12' }));
    expect(onCite).toHaveBeenLastCalledWith(twoSources.citations[1]);
    await userEvent.click(screen.getByRole('button', { name: '1 · Leave policy, page 4' }));
    expect(onCite).toHaveBeenLastCalledWith(twoSources.citations[0]);
    expect(onCite).toHaveBeenCalledTimes(2);
  });

  it('shows an unchecked reply as a refusal without the no-evidence line', () => {
    render(
      <Answer
        reply={{ answer: '', citations: [], refused: true, reason: 'invalid_model_reply' }}
        onCite={() => undefined}
      />,
    );
    const refusal = screen.getByText(
      "The model's reply couldn't be checked against your documents, so it isn't shown. Try asking again.",
    );
    const refusalBlock = refusal.closest('.text-refuse');
    // The no-evidence line would be untrue here: the documents may well hold the answer.
    expect(refusalBlock?.textContent).toBe(refusal.textContent);
    expect(screen.queryByText(/Nothing in your enabled documents/)).toBeNull();
    expect(refusalBlock?.className).toContain('border-l-2');
    expect(refusalBlock?.className).toContain('border-dashed');
    expect(refusalBlock?.className).toContain('border-refuse');
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });
});
