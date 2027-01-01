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

function getLanguage(codeNode: HastNode | null): string {
  const raw = codeNode?.properties?.className;
  const classes = Array.isArray(raw)
    ? raw.map((item) => String(item))
    : typeof raw === 'string'
      ? raw.split(/\s+/)
      : [];
  const languageClass = classes.find((item) => item.startsWith('language-'));
  return languageClass ? languageClass.slice('language-'.length) : '';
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

function CodeBlock({
  code,
  language,
  children,
}: {
  code: string;
  language: string;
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
    <div className="group/code my-3 overflow-hidden rounded-lg border border-slate-700/70 bg-[#1e1f22]">
      <div className="flex items-center justify-between gap-2 border-b border-slate-700/60 bg-[#25272b] px-3 py-1.5">
        <span className="font-mono text-[11px] font-medium uppercase tracking-wide text-slate-400">
          {language || 'код'}
        </span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          title={copied ? 'Скопировано' : 'Копировать код'}
          className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[11px] text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
        >
          {copied ? (
            <Check size={12} className="text-emerald-400" />
          ) : (
            <Copy size={12} />
          )}
          <span>{copied ? 'Скопировано' : 'Копировать'}</span>
        </button>
      </div>
      <pre className="overflow-x-auto p-3 font-mono text-[12.5px] leading-relaxed text-slate-200">
        {children}
      </pre>
    </div>
  );
}

const components: Components = {
  h1: ({ children }) => (
    <h1 className="mb-2.5 mt-5 text-lg font-semibold text-slate-50 first:mt-0">{children}</h1>
  ),
  h2: ({ children }) => (
    <h2 className="mb-2 mt-4 text-base font-semibold text-slate-50 first:mt-0">{children}</h2>
  ),
  h3: ({ children }) => (
    <h3 className="mb-1.5 mt-3.5 text-[15px] font-semibold text-slate-100 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="mb-1.5 mt-3 text-sm font-semibold text-slate-100 first:mt-0">{children}</h4>
  ),
  h5: ({ children }) => (
    <h5 className="mb-1 mt-2.5 text-sm font-semibold text-slate-200 first:mt-0">{children}</h5>
  ),
  h6: ({ children }) => (
    <h6 className="mb-1 mt-2.5 text-xs font-semibold uppercase tracking-wide text-slate-300 first:mt-0">
      {children}
    </h6>
  ),
  p: ({ children }) => <p className="my-2.5 first:mt-0 last:mb-0">{children}</p>,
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
        className={`my-2.5 space-y-1 ${
          isTaskList
            ? 'list-none pl-1'
            : 'list-disc pl-5 marker:text-slate-500'
        } ${className ?? ''}`}
      >
        {children}
      </ul>
    );
  },
  ol: ({ children, className }) => (
    <ol className={`my-2.5 list-decimal space-y-1 pl-5 marker:text-slate-500 ${className ?? ''}`}>
      {children}
    </ol>
  ),
  li: ({ children, className }) => {
    const isTask = className?.includes('task-list-item');
    return (
      <li className={`${isTask ? 'flex items-start gap-1.5' : 'pl-0.5'} ${className ?? ''}`}>
        {children}
      </li>
    );
  },
  input: ({ node: _node, ...props }) => (
    <input
      {...props}
      disabled
      className="mt-1 h-3.5 w-3.5 shrink-0 accent-blue-500"
    />
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-3 rounded-r-md border-l-2 border-blue-400/60 bg-blue-500/[0.07] px-3 py-2 text-slate-300 italic [&>p]:my-1">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="my-4 border-slate-700/70" />,
  strong: ({ children }) => <strong className="font-semibold text-slate-100">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="text-slate-500 line-through">{children}</del>,
  img: ({ src, alt, title }) => (
    <img
      src={src}
      alt={alt ?? ''}
      title={title}
      className="my-2 max-w-full rounded-lg border border-slate-700/70"
    />
  ),
  table: ({ children }) => (
    <div className="my-3 max-w-full overflow-x-auto rounded-lg border border-slate-700/70">
      <table className="w-full border-collapse text-left text-[13px]">{children}</table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="bg-white/[0.04] text-slate-200">{children}</thead>
  ),
  tbody: ({ children }) => <tbody className="divide-y divide-slate-700/50">{children}</tbody>,
  tr: ({ children }) => <tr className="transition hover:bg-white/[0.03]">{children}</tr>,
  th: ({ children }) => (
    <th className="border-b border-slate-700/70 px-3 py-2 font-semibold">{children}</th>
  ),
  td: ({ children }) => <td className="px-3 py-2 align-top text-slate-300">{children}</td>,
  pre: ({ children, node }) => {
    const codeNode = findCodeChild(node);
    const code = extractText(codeNode);
    const language = getLanguage(codeNode);
    return (
      <CodeBlock code={code} language={language}>
        {children}
      </CodeBlock>
    );
  },
};

const remarkPlugins = [remarkGfm, remarkBreaks];

const inlineComponents: Components = {
  p: ({ children }) => <>{children}</>,
  a: ({ children }) => (
    <span className="underline decoration-dotted underline-offset-2">{children}</span>
  ),
  strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  del: ({ children }) => <del className="line-through">{children}</del>,
  br: () => <br />,
};

interface MarkdownContentProps {
  content: string;
  className?: string;
  /** Крупная типографика для обзорщика спецификации (объединённый раздел `Alt+3`); дефолт не меняется. */
  size?: 'default' | 'large';
  /**
   * Инлайн-режим для заголовков/подписей внутри ссылок: без блочной обёртки и
   * типографики по умолчанию, вложенные markdown-ссылки рендерятся как текст.
   */
  inline?: boolean;
}

const LARGE_TYPOGRAPHY_CLASSES =
  'text-[15px] leading-7 [&_h1]:text-[22px] [&_h2]:text-[18px] [&_h3]:text-[16px] [&_h3]:leading-6 [&_h4]:text-[15px] [&_p]:my-3 [&_ul]:my-3 [&_ol]:my-3 [&_li]:text-[15px] [&_table]:text-sm [&_pre]:text-[13px]';

export const MarkdownContent = memo(function MarkdownContent({
  content,
  className = '',
  size = 'default',
  inline = false,
}: MarkdownContentProps) {
  if (inline) {
    return (
      <span className={`markdown-body min-w-0 break-words ${className}`}>
        <ReactMarkdown remarkPlugins={remarkPlugins} components={inlineComponents}>
          {content}
        </ReactMarkdown>
      </span>
    );
  }
  return (
    <div
      className={`markdown-body min-w-0 break-words text-sm leading-relaxed text-slate-200 ${
        size === 'large' ? LARGE_TYPOGRAPHY_CLASSES : ''
      } ${className}`}
    >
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
