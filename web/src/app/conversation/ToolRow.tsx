/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tool calls as the conversation shows them, the way Claude Code does: one compact monospace
 * row per call with a status mark, the tool's name in words, and a one-line summary of its input,
 * which opens to show the result.
 *
 * A run of several finished calls folds into one row ("Used 5 tools") so a long investigation
 * does not push the answer off screen; while any call in the run is still going, every row shows.
 * @module
 */
import type { ToolCall } from '@awa/core';
import { Check, ChevronRight, LoaderCircle, X } from 'lucide-react';
import { useState } from 'react';
import { humanizeTool } from '../../lib/format.ts';

/**
 * Renders a tool call's status: an amber spinner while running, a green check, or a sunset cross.
 *
 * @returns An icon labeled for assistive technology.
 */
export function ToolStatus({ status }: { status: ToolCall['status'] }) {
  if (status === 'running') return <LoaderCircle className="awa-spin size-3.5 text-amber" aria-label="Running" />;
  if (status === 'ok') return <Check className="size-3.5 text-gain" strokeWidth={2.5} aria-label="Done" />;
  return <X className="size-3.5 text-loss" strokeWidth={2.5} aria-label="Failed" />;
}

/**
 * Renders one tool call, expandable to its result once it has one.
 *
 * @returns A row and, when open, the result beneath it.
 */
export function ToolRow({ tool }: { tool: ToolCall }) {
  const [open, setOpen] = useState(false);
  const expandable = Boolean(tool.result);
  return (
    <div className="awa-arrive font-mono text-[12.5px]">
      <button
        type="button"
        onClick={() => expandable && setOpen((o) => !o)}
        aria-expanded={expandable ? open : undefined}
        className={`group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left ${expandable ? 'hover:bg-white/[0.04]' : 'cursor-default'}`}
      >
        <span className="grid size-4 shrink-0 place-items-center">
          <ToolStatus status={tool.status} />
        </span>
        <span className={`shrink-0 font-medium ${tool.status === 'running' ? 'awa-shimmer-text text-mist' : 'text-mist/90'}`}>{humanizeTool(tool.name)}</span>
        <span className="min-w-0 flex-1 truncate text-mist/40">{tool.summary}</span>
        {expandable ? (
          <ChevronRight className={`size-3.5 shrink-0 text-mist/30 transition group-hover:text-mist/60 ${open ? 'rotate-90' : ''}`} aria-hidden />
        ) : null}
      </button>
      {open && tool.result ? (
        <div className="awa-fade-in ml-[18px] flex gap-2 border-l border-line py-1 pr-2 pl-4 text-mist/55">
          <span className="text-mist/25" aria-hidden>
            ⎿
          </span>
          <span className="min-w-0 break-words whitespace-pre-wrap">{tool.result}</span>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Renders a run of tool calls, folded into one row when several are finished.
 *
 * @returns The rows, or the folded summary.
 */
export function ToolGroup({ tools }: { tools: ToolCall[] }) {
  const [open, setOpen] = useState(false);
  const running = tools.some((t) => t.status === 'running');
  if (tools.length <= 3 || running || open) {
    return (
      <div className="-mx-2 space-y-px">
        {tools.length > 3 && open ? (
          <button type="button" onClick={() => setOpen(false)} className="px-2 py-1 font-mono text-[11px] text-mist/35 hover:text-mist/60">
            Hide {tools.length} tool calls
          </button>
        ) : null}
        {tools.map((t) => (
          <ToolRow key={t.id} tool={t} />
        ))}
      </div>
    );
  }
  const failed = tools.filter((t) => t.status === 'error').length;
  const names = [...new Set(tools.map((t) => humanizeTool(t.name)))];
  return (
    <div className="-mx-2">
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={false}
        className="group flex w-full min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 text-left font-mono text-[12.5px] hover:bg-white/[0.04]"
      >
        <span className="grid size-4 shrink-0 place-items-center">
          <ToolStatus status={failed ? 'error' : 'ok'} />
        </span>
        <span className="shrink-0 font-medium text-mist/90">Used {tools.length} tools</span>
        <span className="min-w-0 flex-1 truncate text-mist/40">{names.join(', ')}</span>
        <ChevronRight className="size-3.5 shrink-0 text-mist/30 group-hover:text-mist/60" aria-hidden />
      </button>
    </div>
  );
}
