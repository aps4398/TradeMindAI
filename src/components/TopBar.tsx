import { useState } from 'react';
import { Bell, CheckCheck, LogOut, Menu, Search, User } from 'lucide-react';
import type {
  AccountMode,
  AppNotification,
  DataSource,
  FeedHealthSnapshot,
  TickerSnapshot,
  TradingPair,
} from '../../shared/types.ts';
import { formatDateTime, formatPct, formatPrice } from '../utils/format.ts';
import { NAV_ITEMS, type NavSection } from './Sidebar.tsx';

interface TopBarProps {
  activeSection: NavSection;
  tickers: TickerSnapshot[];
  dataSource: DataSource;
  feedHealth: FeedHealthSnapshot | null;
  accountMode: AccountMode;
  realReady: boolean;
  onChangeMode: (mode: AccountMode) => void;
  notifications: AppNotification[];
  traderName: string;
  userEmail: string | null;
  onOpenMobileNav: () => void;
  onSelectSymbolAndNavigate: (symbol: TradingPair, section?: NavSection) => void;
  onNavigate: (section: NavSection) => void;
  onMarkAllRead: () => Promise<void>;
  onSignOut: () => Promise<void>;
}

export function TopBar({
  activeSection,
  tickers,
  dataSource,
  feedHealth,
  accountMode,
  realReady,
  onChangeMode,
  notifications,
  traderName,
  userEmail,
  onOpenMobileNav,
  onSelectSymbolAndNavigate,
  onNavigate,
  onMarkAllRead,
  onSignOut,
}: TopBarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const activeTitle = NAV_ITEMS.find((i) => i.id === activeSection)?.label || 'Overview';
  const unreadCount = notifications.filter((n) => !n.isRead).length;

  const filteredTickers = tickers.filter(
    (t) =>
      t.symbol.toLowerCase().includes(searchQuery.toLowerCase()) ||
      t.name.toLowerCase().includes(searchQuery.toLowerCase())
  );

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 backdrop-blur dark:border-[#1E2533] dark:bg-[#0D1017]/95 sm:px-6">
      {/* Left: Mobile menu + Section context + Search Market */}
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileNav}
          className="rounded-md p-2 text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-[#161B26] lg:hidden"
          aria-label="Open menu"
        >
          <Menu className="h-4 w-4" />
        </button>

        <h1 className="font-display text-sm font-semibold text-slate-900 dark:text-white whitespace-nowrap shrink-0 sm:text-base">
          {activeTitle}
        </h1>

        <div className="relative hidden md:block ml-2 w-56 lg:w-64">
          <div className="flex items-center rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-[#1E2533] dark:bg-[#131822]">
            <Search className="h-3.5 w-3.5 text-slate-400 shrink-0" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onBlur={() => setTimeout(() => setSearchOpen(false), 180)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              placeholder="Search market (BTC, SOL...)"
              className="ml-2 w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-500 focus:outline-none dark:text-slate-100"
            />
          </div>

          {searchOpen && (
            <div className="absolute left-0 top-full z-40 mt-1.5 w-72 rounded-md border border-slate-200 bg-white shadow-lg dark:border-[#1E2533] dark:bg-[#10141C]">
              <div className="border-b border-slate-100 px-3 py-1.5 text-[11px] font-medium text-slate-500 dark:border-[#1E2533]">
                Jump to Trading Terminal
              </div>
              <div className="max-h-64 overflow-y-auto py-1">
                {filteredTickers.length === 0 ? (
                  <div className="px-3 py-2 text-xs text-slate-500">No matching pairs</div>
                ) : (
                  filteredTickers.map((t) => (
                    <button
                      key={t.symbol}
                      type="button"
                      onMouseDown={() => {
                        onSelectSymbolAndNavigate(t.symbol, 'terminal');
                        setSearchQuery('');
                        setSearchOpen(false);
                      }}
                      className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-slate-50 dark:hover:bg-[#161B26]"
                    >
                      <div>
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          {t.symbol}
                        </span>
                        <span className="ml-2 text-slate-500">{t.name}</span>
                      </div>
                      <div className="text-right font-mono tabular-nums">
                        <div className="text-slate-900 dark:text-slate-100">
                          {formatPrice(t.price)}
                        </div>
                        <div
                          className={
                            t.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                          }
                        >
                          {formatPct(t.change24hPct)}
                        </div>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Right: Dual-Mode Switcher, Banner, Feed Freshness, Notifications, Profile */}
      <div className="flex items-center gap-2 shrink-0">
        {/* Mode Switcher */}
        <div className="flex items-center rounded border border-slate-200 bg-slate-100 p-0.5 text-[11px] dark:border-[#1E2533] dark:bg-[#161B26]">
          <button
            type="button"
            onClick={() => onChangeMode('DEMO')}
            className={`rounded px-2 py-0.5 font-semibold transition-colors ${
              accountMode === 'DEMO'
                ? 'bg-amber-600 text-white'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            DEMO
          </button>
          <button
            type="button"
            onClick={() => onChangeMode('REAL')}
            className={`flex items-center gap-1 rounded px-2 py-0.5 font-semibold transition-colors ${
              accountMode === 'REAL'
                ? realReady
                  ? 'bg-emerald-600 text-white'
                  : 'bg-red-600 text-white'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                realReady ? 'bg-emerald-300' : 'bg-slate-400'
              }`}
            />
            <span>REAL</span>
          </button>
        </div>

        {/* Persistent Account Banner */}
        {accountMode === 'DEMO' ? (
          <>
            <div className="hidden xl:flex items-center rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-amber-600 dark:text-amber-400 whitespace-nowrap">
              DEMO ACCOUNT – $100,000 VIRTUAL CAPITAL
            </div>
            <div className="flex xl:hidden items-center rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] font-semibold text-amber-600 dark:text-amber-400 whitespace-nowrap">
              DEMO $100K
            </div>
          </>
        ) : realReady ? (
          <button
            type="button"
            onClick={() => onNavigate('connections')}
            className="hidden sm:flex items-center rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-emerald-600 dark:text-emerald-400 whitespace-nowrap"
          >
            REAL ACCOUNT – LIVE BROKER EXECUTION
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onNavigate('connections')}
            className="hidden sm:flex items-center rounded border border-red-500/40 bg-red-500/10 px-2.5 py-1 text-[11px] font-semibold tracking-wide text-red-500 whitespace-nowrap"
          >
            REAL ACCOUNT – CONNECTION REQUIRED
          </button>
        )}

        {/* Feed Freshness */}
        <div
          className="hidden sm:flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 whitespace-nowrap"
          title={
            feedHealth
              ? `Last live update: ${feedHealth.lastLiveUpdateAt || 'None'} (${feedHealth.staleAgeSec}s ago)`
              : undefined
          }
        >
          <span
            className={`h-2 w-2 rounded-full ${
              feedHealth?.isStale
                ? 'bg-amber-500'
                : dataSource === 'BINANCE_LIVE'
                  ? 'bg-emerald-500'
                  : 'bg-amber-500'
            }`}
          />
          <span>
            {feedHealth?.isStale
              ? `Delayed (${feedHealth.staleAgeSec}s)`
              : dataSource === 'BINANCE_LIVE'
                ? 'Binance Live'
                : 'Simulated Feed'}
          </span>
        </div>

        {/* Notifications Popover */}
        <div className="relative">
          <button
            type="button"
            onClick={() => setNotifOpen((prev) => !prev)}
            className="relative flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]"
            aria-label="Notifications"
          >
            <Bell className="h-4 w-4" />
            {unreadCount > 0 && (
              <span className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 font-mono text-[10px] font-bold text-white">
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {notifOpen && (
            <div className="absolute right-0 top-full z-50 mt-2 w-80 sm:w-96 rounded-md border border-slate-200 bg-white shadow-xl dark:border-[#1E2533] dark:bg-[#10141C]">
              <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2.5 dark:border-[#1E2533]">
                <span className="text-xs font-semibold text-slate-900 dark:text-white">
                  Notifications ({unreadCount} unread)
                </span>
                <button
                  type="button"
                  onClick={() => void onMarkAllRead()}
                  className="flex items-center gap-1 text-[11px] font-medium text-blue-600 hover:text-blue-500 dark:text-blue-400"
                >
                  <CheckCheck className="h-3.5 w-3.5" />
                  <span>Mark all read</span>
                </button>
              </div>
              <div className="max-h-80 divide-y divide-slate-100 overflow-y-auto dark:divide-[#1E2533]">
                {notifications.length === 0 ? (
                  <div className="px-4 py-6 text-center text-xs text-slate-500">
                    No notifications yet.
                  </div>
                ) : (
                  notifications.slice(0, 15).map((n) => (
                    <div
                      key={n.id}
                      className={`px-4 py-3 text-xs ${
                        n.isRead ? 'opacity-70' : 'bg-blue-500/5'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`font-semibold ${
                            n.severity === 'error'
                              ? 'text-red-500'
                              : n.severity === 'warning'
                                ? 'text-amber-500'
                                : n.severity === 'success'
                                  ? 'text-emerald-500'
                                  : 'text-slate-900 dark:text-slate-100'
                          }`}
                        >
                          {n.title}
                        </span>
                        <span className="font-mono text-[10px] text-slate-500 whitespace-nowrap">
                          {formatDateTime(n.createdAt)}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-600 dark:text-slate-400">{n.message}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}
        </div>

        {/* User Profile */}
        <button
          type="button"
          onClick={() => onNavigate('settings')}
          title={userEmail || traderName}
          className="flex items-center gap-2 rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26] whitespace-nowrap"
        >
          <User className="h-3.5 w-3.5 text-slate-400" />
          <span className="hidden sm:inline max-w-[120px] truncate">{traderName}</span>
        </button>

        {/* Sign Out */}
        <button
          type="button"
          onClick={() => void onSignOut()}
          title="Sign out"
          aria-label="Sign out"
          className="flex h-9 w-9 items-center justify-center rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-red-500 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26] dark:hover:text-red-400"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
