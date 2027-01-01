import { memo, useCallback, useEffect, useMemo, useState, type MouseEvent } from 'react';
import type { Components } from 'hast-util-to-jsx-runtime';
import {
  createMarkdownRenderer,
  ensureKatexLoaded,
  hasMathDelimiters,
  isKatexLoaded,
} from './markdownRenderer';

const sharedRenderer = createMarkdownRenderer({
  markdown: { gfm: true, math: true, preserveCitations: true },
  components: {
    a: ({ href, children, ...props }) => {
      const isCitation = typeof href === 'string' && href.startsWith('#citation-');
      if (isCitation) {
        const evId = href.slice('#citation-'.length);
        return (
          <a
            href={href}
            data-citation-id={evId}
            className="inline-flex items-center px-1 py-0.2 rounded bg-accent-tint text-accent font-mono text-[10.5px] font-medium hover:underline mx-0.5 no-underline"
            {...props}
          >
            {children}
          </a>
        );
      }
      if (!href) {
        return <span className="break-words">{children}</span>;
      }
      return (
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-accent underline underline-offset-2 hover:text-accent-bright break-words"
          {...props}
        >
          {children}
        </a>
      );
    },
    table: ({ children, ...props }) => (
      <div className="my-2 overflow-x-auto rounded-lg border border-hairline">
        <table className="w-full border-collapse text-[12px]" {...props}>
          {children}
        </table>
      </div>
    ),
    th: ({ children, ...props }) => (
      <th
        className="border-b border-hairline bg-desk px-2.5 py-1.5 text-left font-semibold text-ink"
        {...props}
      >
        {children}
      </th>
    ),
    td: ({ children, ...props }) => (
      <td className="border-b border-hairline/70 px-2.5 py-1.5 text-ink-secondary" {...props}>
        {children}
      </td>
    ),
    pre: ({ children, ...props }) => (
      <pre
        className="chat-markdown-codeblock my-2 overflow-x-auto rounded-lg border border-hairline bg-desk p-3 font-mono text-[12px] leading-relaxed text-ink"
        {...props}
      >
        {children}
      </pre>
    ),
    code: ({ className, children, ...props }) => {
      const isBlock = typeof className === 'string' && className.includes('language-');
      if (isBlock) {
        return (
          <code className={className} {...props}>
            {children}
          </code>
        );
      }
      return (
        <code
          className="rounded bg-recessed px-1 py-0.5 font-mono text-[12px] text-ink"
          {...props}
        >
          {children}
        </code>
      );
    },
    ul: ({ children, ...props }) => (
      <ul className="list-disc pl-5 space-y-1 my-1.5" {...props}>
        {children}
      </ul>
    ),
    ol: ({ children, ...props }) => (
      <ol className="list-decimal pl-5 space-y-1 my-1.5" {...props}>
        {children}
      </ol>
    ),
    blockquote: ({ children, ...props }) => (
      <blockquote
        className="border-l-2 border-hairline-strong pl-3 my-2 text-ink-muted italic"
        {...props}
      >
        {children}
      </blockquote>
    ),
    h1: ({ children, ...props }) => (
      <h1 className="font-editorial text-[19px] font-semibold text-ink mt-3 mb-1.5" {...props}>
        {children}
      </h1>
    ),
    h2: ({ children, ...props }) => (
      <h2 className="font-editorial text-[16.5px] font-semibold text-ink mt-2.5 mb-1" {...props}>
        {children}
      </h2>
    ),
    h3: ({ children, ...props }) => (
      <h3 className="text-[14.5px] font-semibold text-ink mt-2 mb-1" {...props}>
        {children}
      </h3>
    ),
  } satisfies Partial<Components>,
});

export interface ChatMarkdownProps {
  text: string;
  className?: string;
  cacheResult?: boolean;
  onCitationClick?: (citationId: string) => void;
}

export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  className,
  cacheResult = true,
  onCitationClick,
}: ChatMarkdownProps) {
  const needsMath = useMemo(() => hasMathDelimiters(text), [text]);
  const [katexReady, setKatexReady] = useState<boolean>(() => isKatexLoaded());

  useEffect(() => {
    if (!needsMath || katexReady) return;
    let cancelled = false;
    void ensureKatexLoaded().then((loaded) => {
      if (!cancelled && loaded) setKatexReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [needsMath, katexReady]);

  const mathVersion = needsMath && katexReady ? 1 : 0;

  const rendered = useMemo(() => {
    if (!cacheResult) {
      const streamed = sharedRenderer.parseStreaming(text);
      return sharedRenderer.elementStreaming(streamed);
    }
    const entry = sharedRenderer.parse(text);
    const element = sharedRenderer.element(entry);
    sharedRenderer.remember(entry);
    return element;
  }, [text, cacheResult, mathVersion]);

  const handleClick = useCallback(
    (e: MouseEvent<HTMLDivElement>) => {
      if (!onCitationClick) return;
      const target = e.target as HTMLElement | null;
      const anchor = target?.closest<HTMLAnchorElement>('a[data-citation-id]');
      if (anchor) {
        e.preventDefault();
        const id = anchor.dataset.citationId;
        if (id) onCitationClick(id);
      }
    },
    [onCitationClick],
  );

  return (
    <div
      className={`chat-markdown text-[13.5px] leading-[1.68] space-y-2 break-words ${className ?? ''}`}
      onClick={onCitationClick ? handleClick : undefined}
    >
      {rendered}
    </div>
  );
});
