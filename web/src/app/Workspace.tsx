/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The workspace's layout, the shape of Claude Code: the conversation in the middle and the dynamic
 * panel on the right, on a desktop; on a phone (under 1024px), one view at a time with a bottom
 * tab bar of Chat, Earnings, Decisions, Agents, Library, and Connectors.
 *
 * The panel can be dragged wider or narrower by its edge (360 to 640px) and hidden altogether;
 * both choices are remembered in this browser only, as a convenience. The tab signals
 * (`usePanelSignals`) are shared by the panel's tabs and the phone's tab bar.
 * @module
 */
import { MessagesSquare } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Conversation } from './conversation/Conversation.tsx';
import { Panel, PanelContent, TABS, usePanelSignals } from './panel/Panel.tsx';
import type { PanelTab } from './state.tsx';
import { TopBar } from './TopBar.tsx';
import { Badge } from './ui.tsx';

/** Reads a remembered preference, or the fallback when storage is unavailable. */
function remembered<T>(key: string, fallback: T, parse: (raw: string) => T | null): T {
  try {
    const raw = window.localStorage.getItem(key);
    return raw === null ? fallback : (parse(raw) ?? fallback);
  } catch {
    return fallback;
  }
}

/** Remembers a preference, quietly doing nothing where storage is unavailable. */
function remember(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    /* A private window or blocked storage forgets the preference, which is all it is. */
  }
}

const MIN_PANEL = 360;
const MAX_PANEL = 640;

/** Props of {@link Workspace}. */
export interface WorkspaceProps {
  desktop: boolean;
  tab: PanelTab | 'chat';
  onTab: (tab: PanelTab | 'chat') => void;
}

/**
 * Renders the workspace.
 *
 * @returns The top bar over the conversation and the panel, or a phone's single view and tab bar.
 */
export function Workspace({ desktop, tab, onTab }: WorkspaceProps) {
  const [width, setWidth] = useState(() => remembered('awa.panelWidth', 420, (r) => (Number.isFinite(Number(r)) ? Math.min(MAX_PANEL, Math.max(MIN_PANEL, Number(r))) : null)));
  const [open, setOpen] = useState(() => remembered('awa.panelOpen', true, (r) => r === 'true'));
  const [dragging, setDragging] = useState(false);
  const start = useRef<{ x: number; width: number } | null>(null);
  const panelTab: PanelTab = tab === 'chat' ? 'earnings' : tab;

  const show = useCallback(
    (t: PanelTab) => {
      if (!desktop) return;
      setOpen(true);
      onTab(t);
    },
    [desktop, onTab],
  );
  const signals = usePanelSignals(desktop ? panelTab : tab, show, desktop && open);

  useEffect(() => remember('awa.panelOpen', String(open)), [open]);
  useEffect(() => {
    if (desktop && tab === 'chat') onTab('earnings');
  }, [desktop, tab, onTab]);

  const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, width };
    setDragging(true);
  };
  const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    setWidth(Math.min(MAX_PANEL, Math.max(MIN_PANEL, start.current.width + (start.current.x - e.clientX))));
  };
  const onUp = () => {
    if (!start.current) return;
    start.current = null;
    setDragging(false);
    remember('awa.panelWidth', String(width));
  };

  if (desktop) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <TopBar onShowPanel={open ? undefined : () => setOpen(true)} />
        <div className={`flex min-h-0 flex-1 ${dragging ? 'select-none' : ''}`}>
          <main className="min-w-0 flex-1">
            <Conversation />
          </main>
          {open ? (
            <>
              <div
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize the panel"
                data-dragging={dragging}
                onPointerDown={onDown}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
                className="awa-resize relative -mr-1.5 w-1.5 shrink-0"
              />
              <aside className="@container min-h-0 shrink-0 border-l border-line bg-surface-0" style={{ width }} aria-label="Your agent's work">
                <Panel tab={panelTab} onTab={onTab} signals={signals} onCollapse={() => setOpen(false)} />
              </aside>
            </>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TopBar />
      <main className="min-h-0 flex-1">
        {tab === 'chat' ? (
          <Conversation />
        ) : (
          <div key={tab} className="awa-scroll awa-fade-in h-full overflow-y-auto px-4 pt-4 pb-8">
            <PanelContent tab={tab} />
          </div>
        )}
      </main>
      <nav className="shrink-0 border-t border-line bg-surface-0/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl" aria-label="Views">
        <div className="grid grid-cols-6">
          {[{ id: 'chat' as const, label: 'Chat', icon: MessagesSquare }, ...TABS].map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            const badge = t.id === 'chat' ? 0 : signals.badges[t.id];
            const glow = t.id === 'chat' ? 0 : (signals.glow[t.id] ?? 0);
            const pulse = t.id === 'chat' ? 0 : (signals.pulse[t.id] ?? 0);
            return (
              <button
                key={`${t.id}-${glow}`}
                type="button"
                onClick={() => {
                  signals.touched();
                  onTab(t.id);
                }}
                aria-current={active ? 'page' : undefined}
                className={`relative flex h-14 min-w-0 flex-col items-center justify-center gap-1 rounded-none text-[10px] font-medium ${active ? 'text-mist' : 'text-mist/40'} ${glow && !active ? 'awa-glow' : ''}`}
              >
                {active ? <span className="awa-gradient absolute top-0 h-0.5 w-8 rounded-full" aria-hidden /> : null}
                <span className="relative">
                  <Icon className="size-5" aria-hidden />
                  <span key={pulse} className="absolute -top-1.5 -right-2.5">
                    <Badge count={badge} pulse={pulse > 0} tone={t.id === 'decisions' ? 'loss' : t.id === 'agents' ? 'violet' : 'amber'} />
                  </span>
                </span>
                <span className="max-w-full truncate px-0.5">{t.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
