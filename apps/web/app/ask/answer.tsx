'use client';

import type { AskResponse, Citation } from '@askmydoc/shared';
import { refusalText } from '../api';

const sourceName = (c: Citation) => `${c.documentTitle}, page ${c.page}`;

export function Answer({ reply, onCite }: { reply: AskResponse; onCite(c: Citation): void }) {
  if (reply.refused) {
    return (
      <div className="border-l-2 border-dashed border-refuse pl-3 text-refuse">
        <p>{refusalText(reply.reason)}</p>
        {reply.reason === 'no_evidence' && (
          <p className="mt-1 text-small">
            Nothing in your enabled documents answered this, so no answer is given.
          </p>
        )}
      </div>
    );
  }

  return (
    <div>
      <p className="leading-relaxed">
        <span>{reply.answer}</span>
        {reply.citations.map((c, i) => (
          <button
            key={`${c.versionId}-${c.page}-${i}`}
            type="button"
            aria-label={`Source ${i + 1}: ${sourceName(c)}`}
            className="relative -top-[0.4em] ml-1 inline-block rounded bg-marker px-1 text-[0.7em] leading-tight font-semibold text-ink hover:bg-marker-hover"
            onClick={() => onCite(c)}
          >
            {i + 1}
          </button>
        ))}
      </p>
      <ol className="mt-3 space-y-1 text-small text-muted">
        {reply.citations.map((c, i) => (
          <li key={`${c.versionId}-${c.page}-${i}`}>
            <button
              type="button"
              className="text-left hover:text-ink hover:underline"
              onClick={() => onCite(c)}
            >
              {`${i + 1} · ${sourceName(c)}`}
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
