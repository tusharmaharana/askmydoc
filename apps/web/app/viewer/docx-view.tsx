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

// Tailwind's classes don't reach into the shadow root, so the marker colour is set here. It
// comes after the file's styles and is !important so a file can't hide the highlight.
const MARKER_CSS = 'mark[data-quote] { background: #EFE45A !important; color: #1B2A41 !important; }';

function styleElement(css: string) {
  const style = document.createElement('style');
  style.textContent = css;
  return style;
}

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
        const host = root.current;
        if (!live || !host) return;
        neutralize(staging);
        // docx-preview writes file values into its CSS unescaped, so a file can add rules of its
        // own. In a shadow root they reach only the document; the host's containment keeps even
        // fixed-position content inside the panel.
        const styles = Array.from(staging.querySelectorAll('style'));
        for (const style of styles) {
          style.remove();
          style.textContent = (style.textContent ?? '').replace(/:root\b/g, ':host');
        }
        const body = document.createElement('div');
        body.append(...staging.childNodes);
        const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
        shadow.replaceChildren(...styles, body, styleElement(MARKER_CSS));
        setState('shown');
        // The searched root holds no <style>, so the quote can't match a font name in the CSS.
        if (quote) markQuote(body, quote)?.scrollIntoView?.({ block: 'center' });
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
      <div
        ref={root}
        data-docx-host=""
        className="contain-layout contain-paint font-serif leading-relaxed"
      />
    </>
  );
}
