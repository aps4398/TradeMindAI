import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  BrainCircuit,
  CandlestickChart,
  History,
  LayoutDashboard,
  PieChart,
  Settings,
  ShieldAlert,
  X,
} from 'lucide-react';

export type NavSection =
  | 'overview'
  | 'markets'
  | 'analyst'
  | 'terminal'
  | 'strategy'
  | 'backtesting'
  | 'portfolio'
  | 'risk'
  | 'journal'
  | 'settings';

export const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'markets', label: 'Live Markets', icon: Activity },
  { id: 'analyst', label: 'AI Market Analyst', icon: BrainCircuit },
  { id: 'terminal', label: 'Trading Terminal', icon: CandlestickChart },
  { id: 'strategy', label: 'Strategy Lab', icon: Bot },
  { id: 'backtesting', label: 'Backtesting', icon: History },
  { id: 'portfolio', label: 'Portfolio', icon: PieChart },
  { id: 'risk', label: 'Risk Management', icon: ShieldAlert },
  { id: 'journal', label: 'Trade Journal', icon: BookOpen },
  { id: 'settings', label: 'Settings', icon: Settings },
];

interface SidebarProps {
  active: NavSection;
  onSelect: (section: NavSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  botStatus: 'STOPPED' | 'RUNNING' | 'PAUSED';
  tradingHalted: boolean;
}

export function Sidebar({
  active,
  onSelect,
  mobileOpen,
  onCloseMobile,
  botStatus,
  tradingHalted,
}: SidebarProps) {
  const navContent = (
    <div className="flex h-full flex-col justify-between bg-white dark:bg-[#0D1017] border-r border-slate-200 dark:border-[#1E2533]">
      <div>
        <div className="flex h-14 items-center justify-between border-b border-slate-200 px-5 dark:border-[#1E2533]">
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

        <nav className="space-y-0.5 p-3">
          {NAV_ITEMS.map((item) => {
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
                className={`flex w-full items-center justify-between rounded-md px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                  isActive
                    ? 'bg-blue-600/12 text-blue-600 dark:bg-blue-500/15 dark:text-blue-400'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-[#161B26] dark:hover:text-slate-100'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'strategy' && botStatus === 'RUNNING' && (
                  <span className="text-[11px] font-medium text-emerald-500">Active</span>
                )}
                {item.id === 'risk' && tradingHalted && (
                  <span className="text-[11px] font-medium text-red-500">Halted</span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 p-4 text-xs text-slate-500 dark:border-[#1E2533] dark:text-slate-400">
        <p className="font-medium text-slate-700 dark:text-slate-300">Paper Execution Only</p>
        <p className="mt-0.5 leading-relaxed">
          Simulated USD ledger. No real-money orders are transmitted.
        </p>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden w-60 shrink-0 lg:block">{navContent}</aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/60"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 w-64 max-w-[80vw]">{navContent}</aside>
        </div>
      )}
    </>
  );
}
