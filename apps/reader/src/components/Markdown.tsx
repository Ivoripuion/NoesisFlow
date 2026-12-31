import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

const REMARK_PLUGINS = [remarkGfm]

const components: Components = {
  p: ({ children }) => (
    <p className="mb-2.5 leading-relaxed last:mb-0">{children}</p>
  ),
  h1: ({ children }) => (
    <h1 className="text-on-surface mt-3.5 mb-2 text-base font-semibold first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-on-surface mt-3 mb-1.5 text-[15px] font-semibold first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-on-surface mt-2.5 mb-1 text-sm font-semibold first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-on-surface mt-2 mb-1 text-sm font-medium first:mt-0">
      {children}
    </h4>
  ),
  ul: ({ children }) => (
    <ul className="mb-2.5 list-disc space-y-1 pl-5 last:mb-0">{children}</ul>
  ),
  ol: ({ children }) => (
    <ol className="mb-2.5 list-decimal space-y-1 pl-5 last:mb-0">{children}</ol>
  ),
  li: ({ children }) => <li className="pl-0.5 leading-relaxed">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="border-primary/50 bg-primary/5 my-2.5 rounded-r-lg border-l-[3px] py-1.5 pl-3 pr-2 opacity-90">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-outline-variant/60 my-3" />,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-primary decoration-primary/40 hover:decoration-primary underline underline-offset-2"
    >
      {children}
    </a>
  ),
  code: ({ node: _node, inline, className, children, ...props }) =>
    inline ? (
      <code
        className="bg-on-surface/10 rounded px-1.5 py-0.5 font-mono text-[0.88em]"
        {...props}
      >
        {children}
      </code>
    ) : (
      <code className={className} {...props}>
        {children}
      </code>
    ),
  pre: ({ children }) => (
    <pre className="bg-on-surface/5 border-outline-variant/50 my-2.5 overflow-x-auto rounded-lg border p-3 font-mono text-xs leading-relaxed">
      {children}
    </pre>
  ),
  table: ({ children }) => (
    <div className="my-2.5 overflow-x-auto rounded-lg">
      <table className="w-full border-collapse text-xs">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border-outline-variant/60 bg-surface-variant/60 border px-2.5 py-1.5 text-left font-semibold">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border-outline-variant/60 border px-2.5 py-1.5 align-top">
      {children}
    </td>
  ),
}

interface MarkdownProps {
  content: string
}

export const Markdown: React.FC<MarkdownProps> = ({ content }) => (
  <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={components}>
    {content}
  </ReactMarkdown>
)
