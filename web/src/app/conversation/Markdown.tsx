/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The agent's text as light Markdown: paragraphs, headings, bullet and numbered lists, fenced
 * code, `inline code`, **bold**, *italic*, and links.
 *
 * It is parsed into React elements, never set as HTML, so nothing the agent writes can inject
 * markup; a link is kept only for `https:` addresses and opens in a new tab. The parser is a
 * line scanner rather than a full CommonMark implementation because the agent writes short
 * messages, and it has to re-parse on every streamed delta without a dependency's weight. Text
 * still being written ends in the amber caret (`.awa-caret`) on its last block.
 * @module
 */
import { Fragment, type ReactNode } from 'react';

/** A block of the text. */
type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; text: string }
  | { kind: 'ul' | 'ol'; items: string[] }
  | { kind: 'code'; text: string };

/** Splits text into blocks. */
function parseBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: 'p', text: para.join(' ') });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    if (trimmed.startsWith('```')) {
      flush();
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) body.push(lines[i++]);
      blocks.push({ kind: 'code', text: body.join('\n') });
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    const heading = /^#{1,4}\s+(.*)$/.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({ kind: 'h', text: heading[1] });
      continue;
    }
    const bullet = /^[-*•]\s+(.*)$/.exec(trimmed);
    const numbered = /^\d+[.)]\s+(.*)$/.exec(trimmed);
    if (bullet || numbered) {
      flush();
      const kind = bullet ? 'ul' : 'ol';
      const item = (bullet ?? numbered)?.[1] ?? '';
      const last = blocks[blocks.length - 1];
      if (last && last.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (!para.length && last && (last.kind === 'ul' || last.kind === 'ol') && /^\s{2,}/.test(line)) {
      last.items[last.items.length - 1] += ` ${trimmed}`;
      continue;
    }
    para.push(trimmed);
  }
  flush();
  return blocks;
}

/** The inline syntax, in order of precedence. */
const INLINE = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\[[^\]]+\]\([^)\s]+\))|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)/g;

/**
 * Renders inline Markdown.
 *
 * @returns Text and elements.
 */
export function renderInline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(INLINE)) {
    const at = match.index;
    if (at > last) out.push(text.slice(last, at));
    const token = match[0];
    if (match[1]) {
      out.push(
        <code key={key++} className="rounded-md bg-white/[0.07] px-1.5 py-0.5 font-mono text-[0.86em] text-dawn/90">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (match[2]) {
      out.push(
        <strong key={key++} className="font-semibold text-mist">
          {renderInline(token.slice(2, -2))}
        </strong>,
      );
    } else if (match[3]) {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      const href = link?.[2] ?? '';
      if (link && /^https:\/\//.test(href)) {
        out.push(
          <a key={key++} href={href} target="_blank" rel="noreferrer noopener" className="text-amber underline decoration-amber/40 underline-offset-2 hover:decoration-amber">
            {link[1]}
          </a>,
        );
      } else {
        out.push(link?.[1] ?? token);
      }
    } else {
      out.push(
        <em key={key++} className="italic">
          {token.slice(1, -1)}
        </em>,
      );
    }
    last = at + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Props of {@link Markdown}. */
export interface MarkdownProps {
  text: string;
  /** Shows the caret at the end, for text still being written. */
  streaming?: boolean;
  className?: string;
}

/**
 * Renders the agent's text.
 *
 * @returns A `div` of blocks; an empty streaming text renders the caret alone.
 */
export function Markdown({ text, streaming = false, className = '' }: MarkdownProps) {
  const blocks = parseBlocks(text);
  if (blocks.length === 0) return streaming ? <span className="awa-caret" aria-hidden /> : null;
  const caretAt = streaming ? blocks.length - 1 : -1;
  return (
    <div className={`space-y-3 text-[15px] leading-[1.7] text-mist/85 ${className}`}>
      {blocks.map((b, i) => {
        const caret = i === caretAt ? 'awa-caret' : '';
        switch (b.kind) {
          case 'p':
            return (
              <p key={i} className={caret}>
                {renderInline(b.text)}
              </p>
            );
          case 'h':
            return (
              <p key={i} className={`pt-1 font-semibold text-mist ${caret}`}>
                {renderInline(b.text)}
              </p>
            );
          case 'code':
            return (
              <pre key={i} className={`awa-scroll overflow-x-auto rounded-xl border border-line bg-surface-1 p-3 font-mono text-[13px] leading-relaxed text-mist/80 ${caret}`}>
                {b.text}
              </pre>
            );
          case 'ul':
          case 'ol': {
            const List = b.kind === 'ul' ? 'ul' : 'ol';
            return (
              <List key={i} className={`space-y-1.5 pl-5 ${b.kind === 'ul' ? 'list-disc marker:text-amber/70' : 'list-decimal marker:text-mist/45 marker:tabular'}`}>
                {b.items.map((item, j) => (
                  <li key={j} className={`pl-1 ${caret && j === b.items.length - 1 ? caret : ''}`}>
                    <Fragment>{renderInline(item)}</Fragment>
                  </li>
                ))}
              </List>
            );
          }
        }
      })}
    </div>
  );
}
