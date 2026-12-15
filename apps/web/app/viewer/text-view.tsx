'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Markdown from 'react-markdown';
import { markQuote } from './mark-quote';
import type { RendererProps } from './viewer-panel';

type MarkdownNode = { type: string; children?: MarkdownNode[] };

// The file's raw HTML is shown as the text it is, never parsed (no rehype-raw), so nothing in
// it runs and the reader still sees everything the file contains.
function rawHtmlAsText() {
  const visit = (node: MarkdownNode) => {
    if (node.type === 'html') node.type = 'text';
    node.children?.forEach(visit);
  };
  return visit;
}

// Links and images would make the browser fetch or navigate to addresses chosen by the
// document, so both become plain text.
const SAFE_COMPONENTS = {
  a: ({ children }: { children?: ReactNode }) => <span className="underline">{children}</span>,
  img: ({ alt }: { alt?: string }) => <span>{alt}</span>,
};

export default function TextView({ blob, quote, markdown }: RendererProps & { markdown: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [unmarked, setUnmarked] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    blob.text().then((t) => current && setText(t));
    return () => {
      current = false;
    };
  }, [blob]);

  useEffect(() => {
    if (text === null || !quote || !root.current) return;
    // Strict Mode runs effects twice in development; marking again would nest the marks.
    if (root.current.querySelector('mark[data-quote]')) return;
    const mark = markQuote(root.current, quote);
    if (mark) mark.scrollIntoView?.({ block: 'center' });
    else setUnmarked(true);
  }, [text, quote]);

  if (text === null) return <p className="text-muted">Loading…</p>;
  return (
    <>
      {unmarked && <p className="text-muted">Couldn&apos;t mark the exact passage on this page</p>}
      <div ref={root} className="font-serif leading-relaxed">
        {markdown ? (
          <div className="space-y-3 [&_h1]:text-title [&_h1]:font-semibold [&_h2]:text-heading [&_h2]:font-semibold [&_li]:ml-5 [&_ol]:list-decimal [&_ul]:list-disc">
            <Markdown remarkPlugins={[rawHtmlAsText]} components={SAFE_COMPONENTS}>
              {text}
            </Markdown>
          </div>
        ) : (
          <pre className="font-serif whitespace-pre-wrap">{text}</pre>
        )}
      </div>
    </>
  );
}
