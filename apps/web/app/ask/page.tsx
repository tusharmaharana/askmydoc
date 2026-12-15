'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Answer } from './answer';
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

  return (
    <section className="max-w-3xl">
      <h1 className="font-serif text-2xl font-semibold">Ask</h1>
      <ol className="mt-6 space-y-8">
        {turns.map((turn) => (
          <TurnView key={turn.id} turn={turn} />
        ))}
      </ol>
      <form className="mt-8 flex items-center gap-3" onSubmit={handleAsk}>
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
          className="rounded-md bg-ink px-4 py-2 text-sheet disabled:opacity-60"
          disabled={busy || !question.trim()}
        >
          Ask
        </button>
      </form>
      <p className="mt-2 text-sm text-muted">
        Each question is answered on its own. This conversation clears when you reload.
      </p>
    </section>
  );
}
