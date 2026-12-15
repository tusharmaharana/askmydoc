'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Answer } from './answer';
import { PageHeader } from '../ui/page-layout';
import { useViewer } from '../viewer/viewer-context';
import { useConversation, type Turn } from './conversation';

function TurnView({ turn }: { turn: Turn }) {
  const { open } = useViewer();
  return (
    <li className="space-y-3">
      <div className="flex justify-end">
        <p className="max-w-[80%] rounded-2xl bg-ink px-4 py-2 text-sheet">{turn.question}</p>
      </div>
      {turn.state === 'pending' && <p className="text-muted">Thinking…</p>}
      {turn.state === 'failed' && (
        <p role="alert" className="text-danger">
          {turn.error}
        </p>
      )}
      {turn.state === 'answered' && (
        <Answer
          reply={turn.reply}
          onCite={({ documentId, versionId, page, quote }) =>
            open({ documentId, versionId, page, quote })
          }
        />
      )}
    </li>
  );
}

export default function AskPage() {
  const { turns, busy, ask } = useConversation();
  const [question, setQuestion] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const wasBusy = useRef(busy);
  const messages = useRef<HTMLDivElement>(null);

  // Keeps the newest question and its answer in view as the conversation grows.
  useEffect(() => {
    const list = messages.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [turns]);

  // The input is disabled while a question is answered, which drops focus; it is given back
  // so the next question can be typed straight away.
  useEffect(() => {
    if (wasBusy.current && !busy) input.current?.focus();
    wasBusy.current = busy;
  }, [busy]);

  function handleAsk(event: FormEvent) {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || busy) return;
    ask(trimmed);
    setQuestion('');
  }

  const composer = (
    <>
      <form className="flex items-center gap-3" onSubmit={handleAsk}>
        <label htmlFor="question" className="sr-only">
          Ask a question
        </label>
        <input
          ref={input}
          id="question"
          className="flex-1 rounded-md border border-rule bg-sheet px-3 py-2 disabled:opacity-60"
          placeholder="Ask a question about your documents"
          value={question}
          disabled={busy}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          className="rounded-md bg-ink px-4 py-2 text-sheet hover:bg-ink/85 disabled:opacity-60 disabled:hover:bg-ink"
          disabled={busy || !question.trim()}
        >
          Ask
        </button>
      </form>
      <p className="mt-2 text-sm text-muted">
        Each question is answered on its own. This conversation clears when you reload.
      </p>
    </>
  );

  return (
    <section className="flex h-full min-h-0 flex-col">
      <PageHeader title="Ask" subtitle="Answers come only from your enabled documents." />
      {turns.length === 0 ? (
        <div data-composer="centred" className="flex min-h-0 flex-1 items-center px-8">
          <div className="mx-auto w-full max-w-3xl">{composer}</div>
        </div>
      ) : (
        <>
          <div ref={messages} className="min-h-0 flex-1 overflow-auto px-8 py-6">
            <ol aria-label="Conversation" className="mx-auto max-w-3xl space-y-8">
              {turns.map((turn) => (
                <TurnView key={turn.id} turn={turn} />
              ))}
            </ol>
          </div>
          <div data-composer="docked" className="shrink-0 border-t border-rule px-8 py-4">
            <div className="mx-auto max-w-3xl">{composer}</div>
          </div>
        </>
      )}
    </section>
  );
}
