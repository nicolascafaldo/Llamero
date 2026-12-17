import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, Search, X } from 'lucide-react';
import { DOC_CHAPTERS } from '../siteData';
import { CodeBlock } from '../components/CodeBlock';

interface DocsPageProps {
  initialChapterId?: string;
}

export function DocsPage({ initialChapterId }: DocsPageProps) {
  const [activeId, setActiveId] = useState<string>(
    initialChapterId && DOC_CHAPTERS.some((c) => c.id === initialChapterId)
      ? initialChapterId
      : DOC_CHAPTERS[0].id
  );
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (initialChapterId && DOC_CHAPTERS.some((c) => c.id === initialChapterId)) {
      setActiveId(initialChapterId);
    }
  }, [initialChapterId]);

  const filteredChapters = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return DOC_CHAPTERS;
    return DOC_CHAPTERS.filter((chapter) => {
      if (
        chapter.title.toLowerCase().includes(q) ||
        chapter.summary.toLowerCase().includes(q)
      ) {
        return true;
      }
      return chapter.blocks.some((b) => {
        if (b.text?.toLowerCase().includes(q)) return true;
        if (b.items?.some((item) => item.toLowerCase().includes(q))) return true;
        if (b.rows?.some((row) => row.some((cell) => cell.toLowerCase().includes(q)))) {
          return true;
        }
        return false;
      });
    });
  }, [query]);

  const activeChapter =
    filteredChapters.find((c) => c.id === activeId) ||
    filteredChapters[0] ||
    DOC_CHAPTERS[0];

  const activeIdx = DOC_CHAPTERS.findIndex((c) => c.id === activeChapter.id);
  const prevChapter = activeIdx > 0 ? DOC_CHAPTERS[activeIdx - 1] : null;
  const nextChapter =
    activeIdx >= 0 && activeIdx < DOC_CHAPTERS.length - 1
      ? DOC_CHAPTERS[activeIdx + 1]
      : null;

  return (
    <div className="max-w-7xl mx-auto px-6 sm:px-8 pt-10 sm:pt-14 pb-24">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12">
        {/* Left Sticky Sidebar Navigation */}
        <aside className="lg:col-span-3 space-y-6 lg:sticky lg:top-20 lg:self-start">
          <div className="space-y-3">
            <div className="text-xs font-mono text-ink-muted">
              Documentation · {DOC_CHAPTERS.length} Chapters
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-ink-muted" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter chapters..."
                aria-label="Filter documentation chapters"
                className="w-full border border-border-subtle bg-surface pl-9 pr-8 py-2 text-xs font-mono text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear documentation filter"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-ink-muted hover:text-ink cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          <nav aria-label="Documentation chapters" className="border-t border-border-subtle pt-4">
            {filteredChapters.length === 0 ? (
              <div className="py-4 text-xs text-ink-muted">
                No chapters matched &ldquo;{query}&rdquo;.
              </div>
            ) : (
              <ul className="space-y-1">
                {filteredChapters.map((chapter) => {
                  const selected = chapter.id === activeChapter.id;
                  return (
                    <li key={chapter.id}>
                      <button
                        type="button"
                        onClick={() => setActiveId(chapter.id)}
                        className={`w-full text-left px-3 py-2.5 text-sm transition-colors flex items-baseline gap-2.5 cursor-pointer ${
                          selected
                            ? 'bg-surface border border-border-subtle text-ink font-medium'
                            : 'border border-transparent text-ink-muted hover:text-ink hover:bg-surface/60'
                        }`}
                      >
                        <span
                          className={`font-mono text-[11px] tabular-nums shrink-0 ${
                            selected ? 'text-accent' : 'text-ink-muted'
                          }`}
                        >
                          {chapter.index}
                        </span>
                        <span className="truncate">{chapter.title}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </nav>
        </aside>

        {/* Main Chapter Content */}
        <article className="lg:col-span-9 min-w-0">
          {filteredChapters.length === 0 ? (
            <div className="border border-border-subtle bg-surface p-10 text-center space-y-3">
              <div className="kinetic-heading text-xl text-ink">No matching documentation</div>
              <p className="text-sm text-ink-muted">
                Try searching for models.yaml, Vulkan, MCP, OAuth, systemd, or proxy.
              </p>
              <button
                type="button"
                onClick={() => setQuery('')}
                className="border border-border-strong px-4 py-2 text-xs font-mono text-ink hover:border-accent hover:text-accent cursor-pointer"
              >
                Reset Filter
              </button>
            </div>
          ) : (
            <div className="space-y-8">
              <header className="space-y-4 border-b border-border-subtle pb-8">
                <div className="flex items-center gap-2.5 text-xs font-mono text-ink-muted tabular-nums">
                  <span>Chapter {activeChapter.index}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeChapter.readTime}</span>
                  <span aria-hidden="true">·</span>
                  <span>Llamero Manual</span>
                </div>
                <h1 className="kinetic-heading text-3xl sm:text-4xl text-ink text-balance">
                  {activeChapter.index}. {activeChapter.title}
                </h1>
                <p className="text-base text-ink-secondary leading-relaxed max-w-3xl">
                  {activeChapter.summary}
                </p>
              </header>

              <div className="space-y-6">
                {activeChapter.blocks.map((block, idx) => {
                  if (block.type === 'heading') {
                    return (
                      <h2
                        key={idx}
                        className="kinetic-heading text-xl sm:text-2xl text-ink pt-4"
                      >
                        {block.text}
                      </h2>
                    );
                  }

                  if (block.type === 'paragraph') {
                    return (
                      <p
                        key={idx}
                        className="text-[15px] sm:text-base text-ink-secondary leading-[1.7] max-w-3xl"
                      >
                        {block.text}
                      </p>
                    );
                  }

                  if (block.type === 'code' && block.text) {
                    return (
                      <CodeBlock
                        key={idx}
                        code={block.text}
                        filename={block.filename}
                        language={block.language}
                      />
                    );
                  }

                  if (block.type === 'list' && block.items) {
                    return (
                      <ul
                        key={idx}
                        className="space-y-3 border border-border-subtle bg-surface p-6 max-w-3xl"
                      >
                        {block.items.map((item, itemIdx) => (
                          <li
                            key={itemIdx}
                            className="flex items-start gap-3 text-sm sm:text-[15px] text-ink-secondary leading-relaxed"
                          >
                            <span className="font-mono text-xs text-accent tabular-nums pt-1 shrink-0">
                              {String(itemIdx + 1).padStart(2, '0')}
                            </span>
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    );
                  }

                  if (block.type === 'table' && block.headers && block.rows) {
                    return (
                      <div
                        key={idx}
                        className="overflow-x-auto border border-border-subtle bg-surface"
                      >
                        <table className="w-full text-left border-collapse text-sm">
                          <thead>
                            <tr className="border-b border-border-subtle bg-elevated/60 text-xs font-mono text-ink-muted">
                              {block.headers.map((h) => (
                                <th key={h} className="py-3 px-4 font-medium whitespace-nowrap">
                                  {h}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border-subtle">
                            {block.rows.map((row, rIdx) => (
                              <tr key={rIdx} className="align-top">
                                {row.map((cell, cIdx) => (
                                  <td
                                    key={cIdx}
                                    className={`py-3 px-4 leading-relaxed ${
                                      cIdx === 0
                                        ? 'font-mono text-xs text-ink whitespace-nowrap'
                                        : 'text-xs sm:text-sm text-ink-secondary'
                                    }`}
                                  >
                                    {cell}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    );
                  }

                  return null;
                })}
              </div>

              {/* Chapter Pagination */}
              <nav
                aria-label="Chapter pagination"
                className="pt-10 mt-12 border-t border-border-subtle flex flex-wrap items-center justify-between gap-4"
              >
                {prevChapter ? (
                  <button
                    type="button"
                    onClick={() => setActiveId(prevChapter.id)}
                    className="inline-flex items-center gap-2 text-sm text-ink-secondary hover:text-accent transition-colors cursor-pointer"
                  >
                    <ArrowLeft className="h-4 w-4" />
                    <span>
                      {prevChapter.index}. {prevChapter.title}
                    </span>
                  </button>
                ) : (
                  <span />
                )}

                {nextChapter && (
                  <button
                    type="button"
                    onClick={() => setActiveId(nextChapter.id)}
                    className="inline-flex items-center gap-2 text-sm font-medium text-ink hover:text-accent transition-colors cursor-pointer"
                  >
                    <span>
                      {nextChapter.index}. {nextChapter.title}
                    </span>
                    <ArrowRight className="h-4 w-4" />
                  </button>
                )}
              </nav>
            </div>
          )}
        </article>
      </div>
    </div>
  );
}
