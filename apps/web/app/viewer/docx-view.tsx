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
// comes after the file's styles and is !important so a file can't hide the highlight. The
// palette values are read from the page and written in literally: a var() would resolve inside
// the shadow root, where the file's own CSS could redefine it.
function markerCss() {
  const palette = getComputedStyle(document.documentElement);
  const color = (name: string) => palette.getPropertyValue(name).trim();
  return `mark[data-quote] { background: ${color('--color-marker')} !important; color: ${color('--color-ink')} !important; }`;
}

// Even a fixed-position host resolves against this frame and is clipped to it.
const FRAME = { contain: 'layout paint', position: 'relative', overflow: 'hidden' } as const;

function styleElement(css: string) {
  const style = document.createElement('style');
  style.textContent = css;
  return style;
}

export default function DocxView({ blob, quote }: RendererProps) {
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  const [unmarked, setUnmarked] = useState(false);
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
        // own. In a shadow root they reach only the document and its host, and the frame around
        // the host keeps even fixed-position content inside the panel. :root matches nothing in a
        // shadow tree, so docx-preview's theme variables are moved to :host.
        const styles = Array.from(staging.querySelectorAll('style'));
        for (const style of styles) {
          style.remove();
          style.textContent = (style.textContent ?? '').replace(/:root\b/g, ':host');
        }
        const body = document.createElement('div');
        body.append(...staging.childNodes);
        const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
        shadow.replaceChildren(...styles, body, styleElement(markerCss()));
        setState('shown');
        // The searched root holds no <style>, so the quote can't match a font name in the CSS.
        if (!quote) return;
        const mark = markQuote(body, quote);
        if (mark) mark.scrollIntoView?.({ block: 'center' });
        else setUnmarked(true);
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
      {unmarked && <p className="text-muted">Couldn&apos;t mark the exact passage on this page</p>}
      {/* The file's CSS can style its own shadow host, so the containment sits on a parent it
          can't reach, as a literal style rather than Tailwind's overridable variables. */}
      <div data-docx-frame="" style={FRAME}>
        <div ref={root} data-docx-host="" className="font-serif leading-relaxed" />
      </div>
    </>
  );
}
