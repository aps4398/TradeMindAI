import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  BrainCircuit,
  CandlestickChart,
  ClipboardList,
  Cpu,
  History,
  LayoutDashboard,
  LineChart,
  Link2,
  Newspaper,
  PieChart,
  Radar,
  Settings,
  ShieldAlert,
  Shuffle,
  SlidersHorizontal,
  Target,
  X,
  Zap,
} from 'lucide-react';
import type { AccountMode } from '../../shared/types.ts';

export type NavSection =
  | 'overview'
  | 'markets'
  | 'charts'
  | 'orders'
  | 'terminal'
  | 'portfolio'
  | 'risk'
  | 'strategy'
  | 'backtesting'
  | 'optimizer'
  | 'montecarlo'
  | 'journal'
  | 'connections'
  | 'settings'
  | 'predictions'
  | 'accuracy'
  | 'analyst'
  | 'signals'
  | 'sentiment'
  | 'anomalies';

export const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  group: 'INTELLIGENCE' | 'EXECUTION' | 'ACCOUNTS';
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', group: 'INTELLIGENCE', icon: LayoutDashboard },
  { id: 'analyst', label: 'AI Research Analyst', group: 'INTELLIGENCE', icon: BrainCircuit },
  { id: 'predictions', label: 'AI Predictions', group: 'INTELLIGENCE', icon: Cpu },
  { id: 'accuracy', label: 'Accuracy Tracker', group: 'INTELLIGENCE', icon: Target },
  { id: 'signals', label: 'AI Signals', group: 'INTELLIGENCE', icon: Zap },
  { id: 'sentiment', label: 'Market Sentiment', group: 'INTELLIGENCE', icon: Newspaper },
  { id: 'anomalies', label: 'Market Scanner', group: 'INTELLIGENCE', icon: Radar },

  { id: 'markets', label: 'Live Markets', group: 'EXECUTION', icon: Activity },
  { id: 'charts', label: 'Charts', group: 'EXECUTION', icon: LineChart },
  { id: 'terminal', label: 'Trading Terminal', group: 'EXECUTION', icon: CandlestickChart },
  { id: 'orders', label: 'Order Management', group: 'EXECUTION', icon: ClipboardList },
  { id: 'strategy', label: 'Strategy Center', group: 'EXECUTION', icon: Bot },
  { id: 'backtesting', label: 'Backtesting', group: 'EXECUTION', icon: History },
  { id: 'optimizer', label: 'Strategy Optimizer', group: 'EXECUTION', icon: SlidersHorizontal },
  { id: 'montecarlo', label: 'Monte Carlo Simulator', group: 'EXECUTION', icon: Shuffle },

  { id: 'portfolio', label: 'Portfolio', group: 'ACCOUNTS', icon: PieChart },
  { id: 'risk', label: 'Risk Management', group: 'ACCOUNTS', icon: ShieldAlert },
  { id: 'journal', label: 'Trade Journal', group: 'ACCOUNTS', icon: BookOpen },
  { id: 'connections', label: 'Connections', group: 'ACCOUNTS', icon: Link2 },
  { id: 'settings', label: 'Settings', group: 'ACCOUNTS', icon: Settings },
];

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  botStatus: 'STOPPED' | 'RUNNING' | 'PAUSED';
  tradingHalted: boolean;
  accountMode: AccountMode;
  realReady: boolean;
}

export function Sidebar({
  active,
  onSelect,
  mobileOpen,
  onCloseMobile,
  botStatus,
  tradingHalted,
  accountMode,
  realReady,
}: SidebarProps) {
  const intelItems = NAV_ITEMS.filter((i) => i.group === 'INTELLIGENCE');
  const execItems = NAV_ITEMS.filter((i) => i.group === 'EXECUTION');
  const acctItems = NAV_ITEMS.filter((i) => i.group === 'ACCOUNTS');

  const renderGroup = (title: string, items: typeof NAV_ITEMS) => (
    <div>
      <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
        {title}
      </div>
      <div className="space-y-0.5">
        {items.map((item) => {
          const Icon = item.icon;
          const isActive = active === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              className={`flex w-full items-center justify-between rounded-md px-3 py-2 text-[13px] font-medium transition-colors whitespace-nowrap ${
                isActive
                  ? 'bg-blue-600/12 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#161B26] dark:hover:text-slate-100'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === 'strategy' && botStatus === 'RUNNING' && (
                <span className="text-[11px] font-medium text-emerald-500">Active</span>
              )}
              {item.id === 'risk' && tradingHalted && (
                <span className="text-[11px] font-medium text-red-500">Halted</span>
              )}
              {item.id === 'connections' && realReady && (
                <span className="text-[11px] font-medium text-emerald-500">Live</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const navContent = (
    <div className="flex h-full flex-col justify-between bg-white dark:bg-[#0D1017] border-r border-slate-200 dark:border-[#1E2533]">
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-slate-200 px-5 dark:border-[#1E2533]">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded bg-blue-600 text-white">
              <BarChart3 className="h-4 w-4" />
            </div>
            <span className="font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              TradeMind AI
            </span>
          </div>
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-[#161B26] lg:hidden"
            aria-label="Close navigation"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-3 overflow-y-auto p-3">
          {renderGroup('Intelligence & Research', intelItems)}
          {renderGroup('Markets & Execution', execItems)}
          {renderGroup('Portfolio & Accounts', acctItems)}
        </nav>
      </div>

      <div className="shrink-0 border-t border-slate-200 p-4 text-xs text-slate-500 dark:border-[#1E2533] dark:text-slate-400">
        <p className="font-medium text-slate-700 dark:text-slate-300">
          {accountMode === 'DEMO'
            ? 'Demo Mode ($100k Virtual)'
            : realReady
              ? 'Real Broker Mode Active'
              : 'Real Mode (Setup Required)'}
        </p>
        <p className="mt-0.5 leading-relaxed">
          {accountMode === 'DEMO'
            ? 'Simulated USD ledger. Probabilistic forecasts are never guaranteed.'
            : 'Real orders require pre-trade risk checks and explicit confirmation.'}
        </p>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden w-64 shrink-0 lg:block">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-68 max-w-[82vw]">{navContent}</aside>
        </div>
      )}
    </>
  );
}
