import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { Check, Copy } from 'lucide-react';

interface HastNode {
  type?: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

function findCodeChild(node: unknown): HastNode | null {
  if (!node || typeof node !== 'object') return null;
  const element = node as HastNode;
  if (!Array.isArray(element.children)) return null;
  for (const child of element.children) {
    if (child && typeof child === 'object' && (child as HastNode).tagName === 'code') {
      return child;
    }
  }
  return null;
}

function extractText(node: HastNode | null): string {
  if (!node) return '';
  if (typeof node.value === 'string') return node.value;
  if (!Array.isArray(node.children)) return '';
  return node.children.map((child) => extractText(child)).join('');
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  document.body.removeChild(textarea);
}

function CompactCodeBlock({
  code,
  children,
}: {
  code: string;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
    },
    [],
  );

  const handleCopy = async () => {
    try {
      await copyText(code);
      setCopied(true);
      if (timeoutRef.current !== null) window.clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      // Буфер обмена может быть недоступен (например, вне безопасного контекста).
    }
  };

  return (
    <div className="group/code relative my-1 overflow-hidden rounded-md border border-slate-700/60 bg-[#1e1f22]">
      <button
        type="button"
        onClick={() => void handleCopy()}
        title={copied ? 'Скопировано' : 'Копировать код'}
        aria-label={copied ? 'Скопировано' : 'Копировать код'}
        className="absolute right-1 top-1 flex items-center rounded bg-[#1e1f22]/90 p-0.5 text-slate-500 opacity-0 transition hover:bg-white/10 hover:text-slate-100 focus-visible:opacity-100 group-hover/code:opacity-100"
      >
        {copied ? (
          <Check size={11} className="text-emerald-400" />
        ) : (
          <Copy size={11} />
        )}
      </button>
      <pre className="overflow-x-auto px-2 py-1 pr-6 font-mono text-[11.5px] leading-[1.35] text-slate-200">
        {children}
      </pre>
    </div>
  );
}

const components: Components = {
  h1: ({ children }) => (
    <h1 className="mb-1 mt-2 text-[14px] font-semibold text-slate-50 first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-1 mt-2 text-[13.5px] font-semibold text-slate-50 first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-0.5 mt-1.5 text-[13px] font-semibold text-slate-100 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-0.5 mt-1.5 text-[12.5px] font-semibold text-slate-100 first:mt-0">
      {children}
    </h4>
  ),
  h5: ({ children }) => (
    <h5 className="mb-0.5 mt-1 text-[12px] font-semibold text-slate-200 first:mt-0">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="mb-0.5 mt-1 text-[11px] font-semibold uppercase tracking-wide text-slate-300 first:mt-0">
      {children}
    </h6>
  ),
  p: ({ children }) => <p className="my-1 first:mt-0 last:mb-0">{children}</p>,
  a: ({ children, href }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      className="font-medium text-blue-400 underline decoration-blue-400/40 underline-offset-2 transition hover:text-blue-300 hover:decoration-blue-300"
    >
      {children}
    </a>
  ),
  ul: ({ children, className }) => {
    const isTaskList = className?.includes('contains-task-list');
    return (
      <ul
        className={`my-1 space-y-0.5 ${
          isTaskList ? 'list-none pl-0.5' : 'list-disc pl-4 marker:text-slate-500'
        } ${className ?? ''}`}
      >
        {children}
      </ul>
    );
  },
  ol: ({ children, className }) => (
    <ol className={`my-1 list-decimal space-y-0.5 pl-4 marker:text-slate-500 ${className ?? ''}`}>
      {children}
    </ol>
  ),
  li: ({ children, className }) => {
    const isTask = className?.includes('task-list-item');
    return (
      <li className={`${isTask ? 'flex items-start gap-1' : 'pl-0.5'} ${className ?? ''}`}>
        {children}
      </li>
    );
  },
  input: ({ node: _node, ...props }) => (
    <input {...props} disabled className="mt-0.5 h-3 w-3 shrink-0 accent-blue-500" />
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-1 rounded-r-md border-l-2 border-blue-400/60 bg-blue-500/[0.07] px-2 py-1 text-slate-300 italic [&>p]:my-0.5">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-1.5 border-slate-700/70" />,
  strong: ({ children }) => <strong className="font-semibold text-slate-100">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-slate-500 line-through">{children}</del>,
  img: ({ src, alt, title }) => (
    <img
      src={src}
      alt={alt ?? ''}
      title={title}
      className="my-1 max-w-full rounded-md border border-slate-700/70"
    />
  ),
  table: ({ children }) => (
    <div className="my-1 max-w-full overflow-x-auto rounded-md border border-slate-700/70">
      <table className="w-full border-collapse text-left text-[11.5px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-white/[0.04] text-slate-200">{children}</thead>
  ),
  tbody: ({ children }) => <tbody className="divide-y divide-slate-700/50">{children}</tbody>,
  tr: ({ children }) => <tr className="transition hover:bg-white/[0.03]">{children}</tr>,
  th: ({ children }) => (
    <th className="border-b border-slate-700/70 px-1.5 py-1 font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="px-1.5 py-1 align-top text-slate-300">{children}</td>,
  pre: ({ children, node }) => {
    const codeNode = findCodeChild(node);
    const code = extractText(codeNode);
    return <CompactCodeBlock code={code}>{children}</CompactCodeBlock>;
  },
};

const remarkPlugins = [remarkGfm, remarkBreaks];

interface HintMarkdownProps {
  content: string;
}

/** Компактный markdown-viewer для подсказки LLM в карточке подтверждения. */
export const HintMarkdown = memo(function HintMarkdown({ content }: HintMarkdownProps) {
  return (
    <div className="markdown-body min-w-0 break-words text-[13px] leading-[1.35] text-slate-200 [&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-black/30 [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-px [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[11.5px]">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={[[rehypeHighlight, { detect: false }]]}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
