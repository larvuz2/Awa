/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The composer at the foot of the conversation, as in Claude Code: a textarea that grows with
 * what is typed, Enter to send and Shift+Enter for a new line, and a send button.
 *
 * With nothing typed it offers suggestions (the questions people ask their agent first). While
 * the agent is paused it is disabled and says why, with the way to resume beside it, since a
 * paused agent takes no new turns. Composition events are respected, so Enter that confirms an
 * input method's candidate never sends.
 * @module
 */
import { ArrowUp, Play } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useApp } from '../state.tsx';
import { messageOf, useToast } from '../Toasts.tsx';
import { Button } from '../ui.tsx';

/** What the composer suggests with nothing typed. */
export const SUGGESTIONS = ['How much did I make this week?', 'What are you working on?', 'Find new opportunities', 'Be more conservative'];

/**
 * Renders the composer.
 *
 * Consumes `paused` and `agentState` from the snapshot, and sends through the workspace's
 * `sendMessage`.
 *
 * @param onSent Called after a message is accepted, so the conversation can follow it down.
 * @returns The suggestion row and the input.
 */
export function Composer({ onSent }: { onSent?: () => void }) {
  const { ws, snapshot, client } = useApp();
  const toast = useToast();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const paused = snapshot.paused;

  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = '0px';
    el.style.height = `${Math.min(220, el.scrollHeight)}px`;
  }, [text]);

  const send = async (value: string) => {
    const clean = value.trim();
    if (!clean || sending || paused) return;
    setSending(true);
    try {
      await ws.sendMessage(clean);
      setText('');
      onSent?.();
    } catch (err) {
      toast({ tone: 'error', title: 'Message not sent', body: messageOf(err) });
    } finally {
      setSending(false);
      area.current?.focus();
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send(text);
    }
  };

  const resume = async () => {
    try {
      await ws.setPaused(false);
    } catch (err) {
      toast({ tone: 'error', title: 'Could not resume', body: messageOf(err) });
    }
  };

  return (
    <div className="mx-auto w-full max-w-[780px] px-3 pb-3 sm:px-5 sm:pb-5">
      {!text && !paused ? (
        <div className="awa-no-scrollbar -mx-3 mb-2 flex gap-2 overflow-x-auto px-3 sm:mx-0 sm:flex-wrap sm:px-0">
          {SUGGESTIONS.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => void send(s)}
              disabled={sending}
              className="shrink-0 rounded-full border border-line bg-surface-1 px-3 py-1.5 text-[12.5px] text-mist/65 transition hover:border-amber/40 hover:text-mist"
            >
              {s}
            </button>
          ))}
        </div>
      ) : null}
      <div
        className={`rounded-[22px] border bg-surface-1 shadow-[0_18px_60px_-28px_rgb(0_0_0/0.9)] transition focus-within:border-[#3a3a4d] ${paused ? 'border-line opacity-90' : 'border-line'}`}
      >
        {paused ? (
          <div className="flex items-center gap-3 px-4 py-3.5">
            <p className="min-w-0 flex-1 text-sm text-mist/55">Your agent is paused, so it takes no new work. Resume it to send a message.</p>
            <Button size="sm" variant="secondary" onClick={() => void resume()}>
              <Play className="size-3.5" aria-hidden />
              Resume
            </Button>
          </div>
        ) : (
          <div className="flex items-end gap-2 p-2 pl-4">
            <label htmlFor="awa-composer" className="sr-only">
              Message your agent
            </label>
            <textarea
              id="awa-composer"
              ref={area}
              rows={1}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={onKeyDown}
              placeholder="Ask your agent anything, or tell it what to do…"
              className="awa-scroll max-h-[220px] min-h-[24px] flex-1 resize-none bg-transparent py-2 text-[15px] leading-6 text-mist outline-none placeholder:text-mist/30 focus-visible:outline-none"
            />
            <button
              type="button"
              onClick={() => void send(text)}
              disabled={!text.trim() || sending}
              aria-label="Send"
              className={`grid size-9 shrink-0 place-items-center rounded-full transition ${text.trim() ? 'awa-gradient text-white shadow-[0_4px_18px_-4px_rgb(255_75_110/0.7)] hover:brightness-110' : 'bg-surface-3 text-mist/30'}`}
            >
              <ArrowUp className="size-4" strokeWidth={2.5} />
            </button>
          </div>
        )}
      </div>
      <p className="mt-2 hidden text-center text-[11px] text-mist/25 sm:block">
        Enter to send · Shift+Enter for a new line{client.mode === 'demo' ? ' · Demo agent with paper money' : ' · Your agent proposes; the risk engine and you decide'}
      </p>
    </div>
  );
}
