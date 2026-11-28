/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * The dynamic right panel: Earnings (the default), Decisions, Agents, Library, and Connectors, with
 * tabs that react to what the agent does.
 *
 * {@link usePanelSignals} follows the event stream and turns it into signals on the tabs, each
 * played once: verified income makes the Earnings tab glow; a decision that needs approval pulses
 * the Decisions badge and, if the user has not touched the tabs for a while, brings the tab
 * forward; a new specialist pulses the Agents badge; new evidence counts up on the Library tab
 * until it is opened. The same signals drive the phone's bottom tab bar. In a panel too narrow
 * for five names, only the open tab is named and the others show their icon.
 * @module
 */
import { Bot, ChartNoAxesColumn, Images, PanelRightClose, Scale, SlidersHorizontal, type LucideIcon } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { PanelTab } from '../state.tsx';
import { useApp } from '../state.tsx';
import { useToast } from '../Toasts.tsx';
import { Badge } from '../ui.tsx';
import { Agents } from './Agents.tsx';
import { Connectors } from './Connectors.tsx';
import { Decisions } from './Decisions.tsx';
import { Earnings } from './Earnings.tsx';
import { Library } from './Library.tsx';

/** Each tab's icon and name. */
export const TABS: { id: PanelTab; label: string; icon: LucideIcon }[] = [
  { id: 'earnings', label: 'Earnings', icon: ChartNoAxesColumn },
  { id: 'decisions', label: 'Decisions', icon: Scale },
  { id: 'agents', label: 'Agents', icon: Bot },
  { id: 'library', label: 'Library', icon: Images },
  { id: 'connectors', label: 'Settings', icon: SlidersHorizontal },
];

/** How long the tabs must go untouched before an approval brings its tab forward. */
const IDLE_BEFORE_SWITCH_MS = 45_000;

/** What the tabs show beyond their names. */
export interface PanelSignals {
  /** A count per tab, zero for none. */
  badges: Record<PanelTab, number>;
  /** Tabs whose badge should breathe now. */
  pulse: Partial<Record<PanelTab, number>>;
  /** Bumped on each glow, as a React key that replays the animation. */
  glow: Partial<Record<PanelTab, number>>;
  /** Records that the user chose a tab, which holds off automatic switching. */
  touched: () => void;
}

/**
 * Follows the events and turns them into tab signals.
 *
 * @param tab The tab on screen.
 * @param show Brings a tab forward, for an approval while the user is away from the tabs.
 * @param allowSwitch Whether automatic switching is allowed at all (it is not on a phone, where the
 *   chat would vanish under the reader).
 */
export function usePanelSignals(tab: PanelTab | 'chat', show: (tab: PanelTab) => void, allowSwitch: boolean): PanelSignals {
  const { ws, snapshot } = useApp();
  const toast = useToast();
  const [pulse, setPulse] = useState<Partial<Record<PanelTab, number>>>({});
  const [glow, setGlow] = useState<Partial<Record<PanelTab, number>>>({});
  const [unseen, setUnseen] = useState(0);
  const lastTouch = useRef(Date.now());
  const announced = useRef(new Set<string>());
  const tabRef = useRef(tab);
  useEffect(() => {
    tabRef.current = tab;
    if (tab === 'library') setUnseen(0);
  }, [tab]);

  const bump = useCallback((set: typeof setPulse, t: PanelTab) => set((p) => ({ ...p, [t]: (p[t] ?? 0) + 1 })), []);

  useEffect(
    () =>
      ws.onEvent((e) => {
        if (e.type === 'ledger.entry' && e.entry.kind === 'income' && e.entry.amountCents > 0) {
          bump(setGlow, 'earnings');
        } else if (e.type === 'decision.updated' && e.decision.status === 'awaiting_approval') {
          if (announced.current.has(e.decision.id)) return;
          announced.current.add(e.decision.id);
          bump(setPulse, 'decisions');
          if (tabRef.current !== 'decisions') {
            toast({ tone: 'info', title: 'Your approval is needed', body: e.decision.title });
            if (allowSwitch && Date.now() - lastTouch.current > IDLE_BEFORE_SWITCH_MS) show('decisions');
          }
        } else if (e.type === 'subagent.updated' && e.subagent.status === 'spawning') {
          bump(setPulse, 'agents');
        } else if (e.type === 'library.added') {
          if (tabRef.current !== 'library') setUnseen((n) => n + 1);
          bump(setPulse, 'library');
        }
      }),
    [ws, bump, show, allowSwitch, toast],
  );

  return {
    badges: {
      earnings: 0,
      decisions: snapshot.decisions.filter((d) => d.status === 'awaiting_approval').length,
      agents: snapshot.subagents.filter((a) => a.status === 'spawning' || a.status === 'working').length,
      library: unseen,
      connectors: 0,
    },
    pulse,
    glow,
    touched: () => {
      lastTouch.current = Date.now();
    },
  };
}

/**
 * Renders a tab's content.
 *
 * @returns The tab's view.
 */
export function PanelContent({ tab }: { tab: PanelTab }) {
  switch (tab) {
    case 'earnings':
      return <Earnings />;
    case 'decisions':
      return <Decisions />;
    case 'agents':
      return <Agents />;
    case 'library':
      return <Library />;
    case 'connectors':
      return <Connectors />;
  }
}

/** Props of {@link Panel}. */
export interface PanelProps {
  tab: PanelTab;
  onTab: (tab: PanelTab) => void;
  signals: PanelSignals;
  onCollapse: () => void;
}

/** Badge tone of each tab. */
const BADGE_TONE: Record<PanelTab, 'loss' | 'amber' | 'violet'> = {
  earnings: 'amber',
  decisions: 'loss',
  agents: 'violet',
  library: 'amber',
  connectors: 'violet',
};

/**
 * Renders the desktop panel: its tab row and the chosen tab, scrolling on its own.
 *
 * @returns The panel's column.
 */
export function Panel({ tab, onTab, signals, onCollapse }: PanelProps) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [tab]);
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-1 border-b border-line px-2 py-2" role="tablist" aria-label="Panel">
        {TABS.map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={`${t.id}-${signals.glow[t.id] ?? 0}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls="awa-panel"
              title={t.label}
              onClick={() => {
                signals.touched();
                onTab(t.id);
              }}
              className={`relative flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-[12.5px] font-medium transition ${
                active ? 'bg-surface-3 text-mist' : 'text-mist/50 hover:bg-white/[0.04] hover:text-mist/85'
              } ${signals.glow[t.id] && !active ? 'awa-glow' : ''}`}
            >
              <Icon className="size-3.5 shrink-0" aria-hidden />
              <span className={active ? 'truncate' : 'sr-only @min-[540px]:not-sr-only @min-[540px]:truncate'}>{t.label}</span>
              <span key={signals.pulse[t.id] ?? 0}>
                <Badge count={signals.badges[t.id]} pulse={Boolean(signals.pulse[t.id])} tone={BADGE_TONE[t.id]} />
              </span>
            </button>
          );
        })}
        <button type="button" onClick={onCollapse} className="ml-auto rounded-lg p-1.5 text-mist/40 hover:bg-white/5 hover:text-mist" aria-label="Hide the panel" title="Hide the panel">
          <PanelRightClose className="size-4" />
        </button>
      </div>
      <div ref={scroller} id="awa-panel" role="tabpanel" className="awa-scroll min-h-0 flex-1 overflow-y-auto px-4 pt-4 pb-10">
        <PanelContent tab={tab} />
      </div>
    </div>
  );
}

