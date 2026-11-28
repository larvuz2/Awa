/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The conversation with the agent, drawn the way Claude Code draws one: the user's messages as
 * bubbles on the right, the agent's as plain flowing text with its tool calls, specialists, and
 * decisions between the paragraphs, and the composer at the foot.
 *
 * An agent message's text and its tool calls are stored apart, so the order they happened in comes
 * from the anchors `useWorkspace` records as events arrive ({@link segmentsOf}); a message written
 * before the page opened has none and reads tools first, then specialists, then text, then the
 * decisions it proposed. While the agent works and nothing is streaming, a row plays the motion of
 * its state; a message sent while the agent is busy says it is queued. The list follows new
 * content down unless the reader has scrolled up by hand (a wheel, a touch, a key, or the
 * scrollbar), in which case a "Jump to latest" pill offers the way back; a scroll the layout
 * causes on its own, such as a tool run folding up, never unsticks it.
 * @module
 */
import type { Message, ToolCall } from '@awa/core';
import { ArrowDown, Sparkles } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AgentMotion, AwaMark, STATE_LABEL } from '../../motion/index.ts';
import { timeAgo } from '../../lib/format.ts';
import type { Anchor } from '../../lib/useWorkspace.ts';
import { useApp } from '../state.tsx';
import { useNow } from '../ui.tsx';
import { Composer } from './Composer.tsx';
import { DecisionCard } from './DecisionCard.tsx';
import { Markdown } from './Markdown.tsx';
import { SubagentCard } from './SubagentCard.tsx';
import { ToolGroup } from './ToolRow.tsx';

/** A piece of an agent message, in the order it is drawn. */
export type Segment =
  | { kind: 'text'; text: string }
  | { kind: 'tools'; tools: ToolCall[] }
  | { kind: 'subagent'; id: string }
  | { kind: 'decision'; id: string };

/**
 * Lays an agent message out in the order it happened.
 *
 * @param m The message.
 * @param anchors Where each item arrived in the text, for items seen arriving.
 * @returns The segments; items without an anchor take their default place.
 */
export function segmentsOf(m: Message, anchors: Anchor[] = []): Segment[] {
  const anchored = new Set(anchors.map((a) => `${a.kind}:${a.id}`));
  const tools = new Map(m.tools.map((t) => [t.id, t]));
  const out: Segment[] = [];
  const pushTool = (t: ToolCall) => {
    const last = out[out.length - 1];
    if (last?.kind === 'tools') last.tools.push(t);
    else out.push({ kind: 'tools', tools: [t] });
  };
  for (const t of m.tools) if (!anchored.has(`tool:${t.id}`)) pushTool(t);
  for (const id of m.subagentIds) if (!anchored.has(`subagent:${id}`)) out.push({ kind: 'subagent', id });
  let cursor = 0;
  for (const a of anchors) {
    const offset = Math.min(a.offset, m.text.length);
    if (offset > cursor) {
      const slice = m.text.slice(cursor, offset);
      if (slice.trim()) out.push({ kind: 'text', text: slice });
      cursor = offset;
    }
    if (a.kind === 'tool') {
      const t = tools.get(a.id);
      if (t) pushTool(t);
    } else if (a.kind === 'subagent') {
      if (m.subagentIds.includes(a.id)) out.push({ kind: 'subagent', id: a.id });
    } else if (m.decisionIds.includes(a.id)) {
      out.push({ kind: 'decision', id: a.id });
    }
  }
  const rest = m.text.slice(cursor);
  if (rest.trim()) out.push({ kind: 'text', text: rest });
  for (const id of m.decisionIds) if (!anchored.has(`decision:${id}`)) out.push({ kind: 'decision', id });
  return out;
}

/**
 * Renders the row that stands in while the agent works and writes nothing yet.
 *
 * @returns The motion of the agent's state and its word, shimmering.
 */
function Thinking() {
  const { snapshot } = useApp();
  const state = snapshot.agentState === 'idle' || snapshot.agentState === 'income' ? 'thinking' : snapshot.agentState;
  return (
    <div className="awa-arrive flex items-center gap-3 py-1" role="status">
      <AgentMotion state={state} className="w-8 text-mist" />
      <span className="awa-shimmer-text text-sm font-medium text-mist/80">{STATE_LABEL[state]}…</span>
    </div>
  );
}

/**
 * Renders one message: a bubble for the user, segments for the agent.
 *
 * @param autonomous The agent wrote it on its own, not in answer to the user.
 * @param working The agent is still writing this message.
 */
function MessageView({ message: m, anchors, autonomous, working, now }: { message: Message; anchors?: Anchor[]; autonomous: boolean; working: boolean; now: number }) {
  const { snapshot } = useApp();
  if (m.role === 'user') {
    return (
      <div className="awa-arrive flex justify-end">
        <div className="max-w-[85%] rounded-[20px] rounded-br-md bg-surface-3 px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap text-mist ring-1 ring-inset ring-line">{m.text}</div>
      </div>
    );
  }
  const segments = segmentsOf(m, anchors);
  const last = segments[segments.length - 1];
  const toolRunning = m.tools.some((t) => t.status === 'running');
  const showThinking = working && !toolRunning && (!last || last.kind !== 'text');
  return (
    <article className="space-y-3">
      {autonomous ? (
        <div className="flex items-center gap-2 text-[11px] font-medium tracking-wide text-mist/35">
          <Sparkles className="size-3 text-amber/70" aria-hidden />
          <span className="uppercase">Worked on its own</span>
          <span aria-hidden>·</span>
          <span>{timeAgo(m.at, now)}</span>
        </div>
      ) : null}
      {segments.map((s, i) => {
        switch (s.kind) {
          case 'text':
            return <Markdown key={`t${i}`} text={s.text} streaming={working && i === segments.length - 1} />;
          case 'tools':
            return <ToolGroup key={`g${s.tools[0].id}`} tools={s.tools} />;
          case 'subagent': {
            const a = snapshot.subagents.find((x) => x.id === s.id);
            return a ? <SubagentCard key={s.id} subagent={a} now={now} /> : null;
          }
          case 'decision': {
            const d = snapshot.decisions.find((x) => x.id === s.id);
            return d ? <DecisionCard key={s.id} decision={d} now={now} /> : null;
          }
        }
      })}
      {showThinking ? <Thinking /> : null}
    </article>
  );
}

/** How many messages draw before "Show earlier". */
const PAGE = 30;

/**
 * Renders the conversation and its composer.
 *
 * Consumes `messages`, `subagents`, `decisions`, `agentState`, and `paused` from the snapshot,
 * and the anchors of the workspace.
 *
 * @returns A full-height column: the scrolling list over the composer.
 */
export function Conversation() {
  const { ws, snapshot } = useApp();
  const now = useNow(30_000);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [shown, setShown] = useState(PAGE);

  const messages = snapshot.messages;
  const visible = messages.slice(Math.max(0, messages.length - shown));
  const lastMessage = messages[messages.length - 1];
  const busy = snapshot.agentState !== 'idle' && snapshot.agentState !== 'income';
  const writing = messages.some((m) => m.role === 'agent' && !m.done);
  const waiting = lastMessage?.role === 'user' && !snapshot.paused;
  const pendingTurn = busy && !writing && (!lastMessage || lastMessage.role === 'user' || lastMessage.done);
  const queued = waiting && writing;

  const toBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    stick.current = true;
    setAtBottom(true);
  }, []);

  useLayoutEffect(() => {
    toBottom();
  }, [toBottom]);

  useEffect(() => {
    const el = content.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (stick.current) toBottom();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [toBottom]);

  /** When the reader last scrolled by hand; only such a scroll may unstick the list. */
  const intent = useRef(0);
  const markIntent = () => {
    intent.current = Date.now();
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
    if (near) {
      stick.current = true;
      setAtBottom(true);
    } else if (Date.now() - intent.current < 600) {
      stick.current = false;
      setAtBottom(false);
    } else if (stick.current) {
      toBottom();
    }
  };

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div
        ref={scroller}
        onScroll={onScroll}
        onWheel={markIntent}
        onTouchMove={markIntent}
        onPointerDown={markIntent}
        onKeyDown={markIntent}
        className="awa-scroll min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]"
        aria-label="Conversation"
      >
        <div ref={content} className="mx-auto w-full max-w-[780px] space-y-7 px-4 pt-6 pb-8 sm:px-6">
          {messages.length > shown ? (
            <div className="flex justify-center">
              <button type="button" onClick={() => setShown((n) => n + PAGE)} className="rounded-full border border-line px-3 py-1 text-xs text-mist/50 hover:text-mist">
                Show earlier messages
              </button>
            </div>
          ) : null}
          {messages.length === 0 && !busy ? <Welcome /> : null}
          {visible.map((m, i) => {
            const index = messages.length - visible.length + i;
            const prev = messages[index - 1];
            return (
              <MessageView
                key={m.id}
                message={m}
                anchors={ws.anchors[m.id]}
                autonomous={m.role === 'agent' && (!prev || prev.role === 'agent')}
                working={m.role === 'agent' && !m.done}
                now={now}
              />
            );
          })}
          {pendingTurn ? <Thinking /> : null}
          {queued ? (
            <p className="awa-arrive -mt-4 flex items-center gap-2 text-[12px] text-mist/40" role="status">
              <span className="size-1.5 rounded-full bg-amber/70" aria-hidden />
              Queued. Your agent answers as soon as it finishes the task above.
            </p>
          ) : null}
        </div>
      </div>
      {!atBottom ? (
        <div className="pointer-events-none absolute inset-x-0 flex justify-center" style={{ bottom: 'var(--composer-h, 140px)' }}>
          <button
            type="button"
            onClick={() => toBottom(true)}
            className="awa-pop pointer-events-auto mb-3 inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-2/95 px-3 py-1.5 text-xs font-medium text-mist/80 shadow-lg backdrop-blur hover:text-mist"
          >
            <ArrowDown className="size-3.5" aria-hidden />
            Jump to latest
          </button>
        </div>
      ) : null}
      <ComposerDock onSent={() => toBottom(true)} />
    </div>
  );
}

/**
 * Renders the composer at the foot, publishing its height so the "Jump to latest" pill sits just
 * above it whatever the composer's size.
 *
 * @returns The composer in a gradient fade.
 */
function ComposerDock({ onSent }: { onSent: () => void }) {
  const dock = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dock.current;
    if (!el) return;
    const parent = el.parentElement;
    const ro = new ResizeObserver(() => parent?.style.setProperty('--composer-h', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={dock} className="relative shrink-0 bg-gradient-to-t from-surface-0 via-surface-0 to-surface-0/0 pt-2">
      <Composer onSent={onSent} />
    </div>
  );
}

/**
 * Renders the conversation's first screen: the mark and a line about what the agent does.
 *
 * @returns A centered welcome.
 */
function Welcome() {
  return (
    <div className="flex flex-col items-center py-16 text-center">
      <AwaMark motion="horizon" className="w-24 text-mist" />
      <h2 className="mt-6 text-xl font-semibold text-mist">Your agent is ready</h2>
      <p className="mt-2 max-w-sm text-sm leading-relaxed text-mist/50">
        It looks for opportunities, tests them on paper, and runs the ones that pass your limits. Ask it anything below.
      </p>
    </div>
  );
}
