/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The Library tab, the agent's screenshot vault: the evidence it kept of what it saw and did
 * (pages it acted on, reports, charts), as a masonry of thumbnails with a kind filter and a search,
 * and a lightbox that shows one item with its caption, tags, time, and the decision it backs.
 *
 * It reads `library` (newest first) and `decisions` from the snapshot. Item addresses may be
 * `data:` SVG the engine generated or `https:` files; both are drawn with `<img>`, which runs no
 * script inside an SVG, so an item can never act on the page.
 * @module
 */
import type { LibraryItem, LibraryKind } from '@awa/core';
import { ChartArea, FileText, Image, Images, Scale, Search, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { capitalize, shortDateTime, timeAgo } from '../../lib/format.ts';
import { useApp } from '../state.tsx';
import { EmptyState, useNow } from '../ui.tsx';

const KINDS: { id: LibraryKind | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'screenshot', label: 'Screenshots' },
  { id: 'report', label: 'Reports' },
  { id: 'chart', label: 'Charts' },
  { id: 'document', label: 'Documents' },
];

const KIND_ICON = { screenshot: Image, report: FileText, chart: ChartArea, document: FileText } as const;

/**
 * Renders one item in a lightbox over the page.
 *
 * Escape and the backdrop close it, focus moves to its close button and back to the thumbnail
 * when it closes.
 *
 * @returns A dialog in a portal.
 */
function Lightbox({ item, onClose }: { item: LibraryItem; onClose: () => void }) {
  const { snapshot, openTab } = useApp();
  const close = useRef<HTMLButtonElement>(null);
  const decision = item.decisionId ? snapshot.decisions.find((d) => d.id === item.decisionId) : undefined;
  const Icon = KIND_ICON[item.kind] ?? Image;

  useEffect(() => {
    const previous = document.activeElement;
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, [onClose]);

  return createPortal(
    <div className="awa-fade-in fixed inset-0 z-[80] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={item.title}
        onClick={(e) => e.stopPropagation()}
        className="awa-pop flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-line bg-surface-1 shadow-2xl"
      >
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <Icon className="size-4 shrink-0 text-mist/50" aria-hidden />
          <p className="min-w-0 flex-1 truncate text-sm font-medium text-mist">{item.title}</p>
          <button ref={close} type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1.5 text-mist/50 hover:bg-white/5 hover:text-mist">
            <X className="size-4" />
          </button>
        </div>
        <div className="awa-scroll min-h-0 flex-1 overflow-auto bg-surface-0">
          <img src={item.url} alt={item.caption || item.title} className="mx-auto block h-auto w-full max-w-3xl" />
        </div>
        <div className="space-y-2 border-t border-line px-4 py-3">
          {item.caption ? <p className="text-[13px] leading-relaxed text-mist/70">{item.caption}</p> : null}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-[11px] text-mist/40">{shortDateTime(item.at)}</span>
            {item.tags.map((t) => (
              <span key={t} className="rounded-md bg-surface-3 px-1.5 py-0.5 text-[11px] text-mist/55">
                #{t}
              </span>
            ))}
          </div>
          {decision ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                openTab('decisions');
              }}
              className="flex w-full items-center gap-2 rounded-xl bg-surface-2 px-3 py-2 text-left text-[12.5px] text-mist/75 hover:bg-surface-3"
            >
              <Scale className="size-3.5 shrink-0 text-amber" aria-hidden />
              <span className="min-w-0 flex-1 truncate">Backs the decision: {decision.title}</span>
              <span className="text-[11px] text-mist/40">Open</span>
            </button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Renders the Library tab.
 *
 * @returns The filter row, the search, and the thumbnails.
 */
export function Library() {
  const { snapshot } = useApp();
  const now = useNow(60_000);
  const [kind, setKind] = useState<LibraryKind | 'all'>('all');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<LibraryItem | null>(null);
  const closeBox = useCallback(() => setOpen(null), []);

  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return snapshot.library.filter(
      (i) =>
        (kind === 'all' || i.kind === kind) &&
        (!q || i.title.toLowerCase().includes(q) || i.caption.toLowerCase().includes(q) || i.tags.some((t) => t.toLowerCase().includes(q))),
    );
  }, [snapshot.library, kind, query]);

  const present = new Set(snapshot.library.map((i) => i.kind));

  return (
    <div className="space-y-4">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-mist/35" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the vault"
          aria-label="Search the library"
          className="h-9 w-full rounded-xl border border-line bg-surface-1 pr-3 pl-8 text-[13px] text-mist outline-none placeholder:text-mist/30 focus:border-[#3a3a4d]"
        />
      </div>
      <div className="awa-no-scrollbar -mx-1 flex gap-1.5 overflow-x-auto px-1" role="group" aria-label="Filter by kind">
        {KINDS.filter((k) => k.id === 'all' || present.has(k.id)).map((k) => (
          <button
            key={k.id}
            type="button"
            onClick={() => setKind(k.id)}
            aria-pressed={kind === k.id}
            className={`shrink-0 rounded-full px-3 py-1 text-[12px] font-medium transition ${kind === k.id ? 'bg-mist text-midnight' : 'bg-surface-2 text-mist/55 hover:text-mist'}`}
          >
            {k.label}
          </button>
        ))}
      </div>
      {items.length ? (
        <div className="awa-masonry columns-2">
          {items.map((item) => {
            const Icon = KIND_ICON[item.kind] ?? Image;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setOpen(item)}
                className="awa-arrive group block w-full overflow-hidden rounded-xl border border-line bg-surface-1 text-left transition hover:border-[#3a3a4d]"
              >
                <div className="overflow-hidden bg-surface-0">
                  <img src={item.url} alt="" loading="lazy" className="block h-auto w-full transition duration-300 group-hover:scale-[1.02]" />
                </div>
                <div className="px-2.5 py-2">
                  <p className="line-clamp-2 text-[12px] leading-snug font-medium text-mist/85">{item.title}</p>
                  <p className="mt-1 flex items-center gap-1 text-[10.5px] text-mist/35">
                    <Icon className="size-3" aria-hidden />
                    {capitalize(item.kind)} · {timeAgo(item.at, now)}
                  </p>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <EmptyState icon={<Images className="size-4" />} title={snapshot.library.length ? 'Nothing matches' : 'The vault is empty'}>
          {snapshot.library.length ? 'Try another word or kind.' : 'Your agent keeps a screenshot of every page it acts on, and the reports behind its decisions.'}
        </EmptyState>
      )}
      {open ? <Lightbox item={open} onClose={closeBox} /> : null}
    </div>
  );
}
