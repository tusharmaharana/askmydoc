'use client';

import type { AskResponse } from '@askmydoc/shared';
import { useState, type FormEvent } from 'react';
import { askQuestion, errorText, refusalText } from './api';

export function AskPanel() {
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [reply, setReply] = useState<AskResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleAsk(event: FormEvent) {
    event.preventDefault();
    setAsking(true);
    setError(null);
    setReply(null);
    try {
      setReply(await askQuestion(question));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAsking(false);
    }
  }

  return (
    <section className="mt-6">
      <form className="flex items-center gap-3" onSubmit={(e) => void handleAsk(e)}>
        <label htmlFor="question">Ask a question</label>
        <input
          id="question"
          className="flex-1 rounded border px-2 py-1"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button className="rounded border px-2 py-1" disabled={!question.trim() || asking}>
          Ask
        </button>
      </form>
      {asking && <p className="mt-3 text-slate-500">Thinking…</p>}
      {error && (
        <p role="alert" className="mt-3 text-rose-600">
          {error}
        </p>
      )}
      {reply?.refused && <p className="mt-3">{refusalText(reply.reason)}</p>}
      {reply && !reply.refused && (
        <div className="mt-3">
          <p>
            Answer: <span>{reply.answer}</span>
          </p>
          {reply.citations.map((c) => (
            <p key={`${c.versionId}-${c.page}`} className="mt-1 pl-4 text-sm text-slate-600">
              {`Source: ${c.documentTitle}, page ${c.page} — “${c.quote}”`}
            </p>
          ))}
        </div>
      )}
    </section>
  );
}
