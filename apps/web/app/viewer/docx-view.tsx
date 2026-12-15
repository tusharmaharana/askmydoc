'use client';

import { renderAsync } from 'docx-preview';
import { useEffect, useRef, useState } from 'react';
import { markQuote } from './mark-quote';
import { neutralize } from './untrusted-html';
import type { RendererProps } from './viewer-panel';

// The file is untrusted: no embedded HTML chunks (docx-preview puts them in an iframe), no
// comments, and images and fonts as data: URLs, so none outlive the viewer as blob URLs.
const UNTRUSTED = {
  ignoreLastRenderedPageBreak: true,
  renderComments: false,
  renderChanges: false,
  renderAltChunks: false,
  experimental: false,
  useBase64URL: true,
  inWrapper: false,
  breakPages: false,
  ignoreWidth: true,
  ignoreHeight: true,
} as const;

export default function DocxView({ blob, quote }: RendererProps) {
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    // Rendered off the page and neutralised before it is attached, so nothing in the file can
    // load or run even for a moment.
    const staging = document.createElement('div');
    renderAsync(blob, staging, undefined, UNTRUSTED)
      .then(() => {
        const container = root.current;
        if (!live || !container) return;
        neutralize(staging);
        container.replaceChildren(...staging.childNodes);
        setState('shown');
        if (quote) markQuote(container, quote)?.scrollIntoView?.({ block: 'center' });
      })
      .catch(() => live && setState('failed'));
    return () => {
      live = false;
    };
  }, [blob, quote]);

  if (state === 'failed') return <p className="text-muted">Could not load this file.</p>;
  return (
    <>
      {state === 'loading' && <p className="text-muted">Loading…</p>}
      <div ref={root} className="font-serif leading-relaxed" />
    </>
  );
}
