import Link from "next/link";
import type { Components } from "react-markdown";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

import { LegalFooter } from "@/components/brand/legal-footer";

const markdownComponents: Components = {
  h1: ({ children }) => (
    <h1 className="font-[family-name:var(--font-heading)] text-3xl font-bold tracking-[-0.02em] text-[var(--copalla-navy)]">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="mt-10 font-[family-name:var(--font-heading)] text-xl font-semibold tracking-[-0.01em] text-[var(--copalla-navy)]">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="mt-6 font-[family-name:var(--font-heading)] text-lg font-semibold text-[var(--copalla-navy)]">
      {children}
    </h3>
  ),
  p: ({ children }) => (
    <p className="mt-4 text-sm leading-relaxed text-[var(--tf-text-secondary)] sm:text-base">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="mt-4 list-disc space-y-2 pl-5 text-sm leading-relaxed text-[var(--tf-text-secondary)] sm:text-base">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="mt-4 list-decimal space-y-2 pl-5 text-sm leading-relaxed text-[var(--tf-text-secondary)] sm:text-base">
      {children}
    </ol>
  ),
  li: ({ children }) => <li className="pl-1">{children}</li>,
  strong: ({ children }) => (
    <strong className="font-semibold text-[var(--tf-text-primary)]">
      {children}
    </strong>
  ),
  a: ({ href, children }) => (
    <a
      href={href}
      className="text-[var(--copalla-teal)] underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
    >
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="mt-4 -mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[28rem] border-collapse text-left text-sm text-[var(--tf-text-secondary)]">
        {children}
      </table>
    </div>
  ),
  thead: ({ children }) => (
    <thead className="border-b border-[var(--tf-border)] bg-[var(--tf-bg-surface)]">
      {children}
    </thead>
  ),
  tbody: ({ children }) => <tbody>{children}</tbody>,
  tr: ({ children }) => (
    <tr className="border-b border-[var(--tf-border)]">{children}</tr>
  ),
  th: ({ children }) => (
    <th className="px-3 py-2 font-sans text-xs font-semibold uppercase tracking-wide text-[var(--copalla-navy)]">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="px-3 py-2 align-top font-sans tabular-nums">{children}</td>
  ),
  hr: () => <hr className="my-8 border-[var(--tf-border)]" />,
};

export function LegalDocumentPage({ markdown }: { markdown: string }) {
  return (
    <div className="flex min-h-full flex-1 flex-col bg-[var(--tf-bg-page)] text-[var(--tf-text-primary)]">
      <header className="border-b border-[var(--tf-border)] px-4 py-6 sm:px-6">
        <div className="mx-auto w-full max-w-3xl">
          <Link
            href="/"
            className="inline-flex focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--copalla-navy)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--tf-bg-page)]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- brand SVG logo; not a photo */}
            <img
              src="/brand/jelillow-logo-horizontal-primary.svg"
              alt="Jelillow"
              width={160}
              height={48}
              className="h-auto w-[140px] sm:w-[160px]"
            />
          </Link>
        </div>
      </header>

      <article className="mx-auto w-full max-w-3xl flex-1 px-4 py-10 sm:px-6 sm:py-12">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={markdownComponents}
        >
          {markdown}
        </ReactMarkdown>
      </article>

      <LegalFooter className="border-t border-[var(--tf-border)]" />
    </div>
  );
}
