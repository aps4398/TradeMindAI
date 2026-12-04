import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  AccountState,
  AIChatMessage,
  AppNotification,
  BacktestResult,
  BotConfig,
  BotLogEntry,
  DataSource,
  EquityPoint,
  Holding,
  OrderRecord,
  PriceAlert,
  RiskSettings,
  StrategyConfig,
  TickerSnapshot,
  Timeframe,
  TradeJournalEntry,
  TradingOpportunity,
  TradingPair,
} from '../shared/types.ts';
import { Sidebar, type NavSection } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { OverviewView } from './views/OverviewView.tsx';
import { LiveMarketsView } from './views/LiveMarketsView.tsx';
import { TradingTerminalView } from './views/TradingTerminalView.tsx';
import { AIAnalystView } from './views/AIAnalystView.tsx';
import { StrategyLabView } from './views/StrategyLabView.tsx';
import { BacktestingView } from './views/BacktestingView.tsx';
import { PortfolioView } from './views/PortfolioView.tsx';
import { RiskManagementView } from './views/RiskManagementView.tsx';
import { TradeJournalView } from './views/TradeJournalView.tsx';
import { SettingsView } from './views/SettingsView.tsx';

interface BootstrapPayload {
  tickers: TickerSnapshot[];
  dataSource: DataSource;
  account: AccountState;
  holdings: Holding[];
  orders: OrderRecord[];
  journal: TradeJournalEntry[];
  equityHistory: EquityPoint[];
  riskSettings: RiskSettings;
  strategies: StrategyConfig[];
  backtestRuns: BacktestResult[];
  botConfig: BotConfig;
  botLogs: BotLogEntry[];
  notifications: AppNotification[];
  priceAlerts: PriceAlert[];
  aiMessages: AIChatMessage[];
  opportunities: TradingOpportunity[];
}

export default function App() {
  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [selectedSymbol, setSelectedSymbol] = useState<TradingPair>('BTC/USDT');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  const [state, setState] = useState<BootstrapPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [backtestPreset, setBacktestPreset] = useState<{
    strategyId: string;
    symbol: TradingPair;
    timeframe: Timeframe;
  } | null>(null);

  const fetchBootstrap = useCallback(async () => {
    try {
      const res = await fetch('/api/bootstrap');
      if (!res.ok) throw new Error(`Server returned HTTP ${res.status}`);
      const data = (await res.json()) as BootstrapPayload;
      setState(data);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to connect to TradeMind backend.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void fetchBootstrap();
  }, [fetchBootstrap]);

  // Sync Tailwind dark mode class with persisted riskSettings.theme
  useEffect(() => {
    const theme = state?.riskSettings.theme || 'dark';
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [state?.riskSettings.theme]);

  // Real-time WebSocket subscription to /ws
  useEffect(() => {
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${proto}//${window.location.host}/ws`;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closedByUser = false;

    const connect = () => {
      try {
        ws = new WebSocket(wsUrl);
        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(String(event.data)) as {
              event: string;
              data: Record<string, unknown>;
            };
            if (msg.event === 'TICKERS') {
              const tickers = msg.data.tickers as TickerSnapshot[];
              const dataSource = msg.data.dataSource as DataSource;
              setState((prev) => (prev ? { ...prev, tickers, dataSource } : prev));
            } else if (msg.event === 'STATE_SYNC') {
              setState((prev) => (prev ? { ...prev, ...msg.data } : prev));
            }
          } catch {
            // ignore malformed frame
          }
        };
        ws.onclose = () => {
          if (!closedByUser) {
            reconnectTimer = setTimeout(connect, 4000);
          }
        };
      } catch {
        // ignore ws connect error
      }
    };

    connect();

    // Fallback REST ticker poll in case WebSocket is unavailable
    const poll = setInterval(async () => {
      try {
        const res = await fetch('/api/markets');
        if (res.ok) {
          const data = (await res.json()) as { tickers: TickerSnapshot[]; dataSource: DataSource };
          setState((prev) =>
            prev ? { ...prev, tickers: data.tickers, dataSource: data.dataSource } : prev
          );
        }
      } catch {
        // ignore
      }
    }, 10000);

    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(poll);
      if (ws) ws.close();
    };
  }, []);

  // Dynamically re-mark holdings & account metrics against live ticker prices
  const liveComputed = useMemo(() => {
    if (!state) return null;
    const priceMap = new Map(state.tickers.map((t) => [t.symbol, t.price]));
    let holdingsValue = 0;
    let totalCostBasis = 0;

    const rawHoldings = state.holdings.map((h) => {
      const currentPrice = priceMap.get(h.symbol) ?? h.currentPrice;
      const marketValue = h.quantity * currentPrice;
      const unrealizedPnl = marketValue - h.costBasis;
      const unrealizedPnlPct = h.costBasis > 0 ? (unrealizedPnl / h.costBasis) * 100 : 0;
      holdingsValue += marketValue;
      totalCostBasis += h.costBasis;
      return {
        ...h,
        currentPrice,
        marketValue,
        unrealizedPnl,
        unrealizedPnlPct,
      };
    });

    const totalEquity = state.account.availableCash + holdingsValue;
    const unrealizedPnl = holdingsValue - totalCostBasis;
    const todaysPnl = totalEquity - state.account.dailyStartEquity;
    const dailyPnlPct =
      state.account.dailyStartEquity > 0
        ? (todaysPnl / state.account.dailyStartEquity) * 100
        : 0;
    const totalReturnPct =
      state.account.initialCapital > 0
        ? ((totalEquity - state.account.initialCapital) / state.account.initialCapital) * 100
        : 0;
    const peakEquity = Math.max(state.account.peakEquity, totalEquity);
    const currentDrawdownPct =
      peakEquity > 0 ? Math.max(0, ((peakEquity - totalEquity) / peakEquity) * 100) : 0;

    const holdings: Holding[] = rawHoldings.map((h) => ({
      ...h,
      allocationPct: totalEquity > 0 ? (h.marketValue / totalEquity) * 100 : 0,
    }));

    const account: AccountState = {
      ...state.account,
      holdingsValue,
      totalEquity,
      unrealizedPnl,
      todaysPnl,
      dailyPnlPct,
      totalReturnPct,
      currentDrawdownPct,
      maxDrawdownPct: Math.max(state.account.maxDrawdownPct, currentDrawdownPct),
    };

    return { account, holdings };
  }, [state]);

  // Mutation handlers
  const handlePlaceOrder = async (payload: {
    symbol: TradingPair;
    side: 'BUY' | 'SELL';
    type: 'MARKET' | 'LIMIT';
    quantity: number;
    limitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    reason?: string;
  }) => {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      success: boolean;
      error?: string;
      order?: OrderRecord;
      account?: AccountState;
      holdings?: Holding[];
      orders?: OrderRecord[];
      journal?: TradeJournalEntry[];
      equityHistory?: EquityPoint[];
      notifications?: AppNotification[];
    };

    setState((prev) =>
      prev
        ? {
            ...prev,
            account: data.account ?? prev.account,
            holdings: data.holdings ?? prev.holdings,
            orders: data.orders ?? prev.orders,
            journal: data.journal ?? prev.journal,
            equityHistory: data.equityHistory ?? prev.equityHistory,
            notifications: data.notifications ?? prev.notifications,
          }
        : prev
    );

    return {
      success: Boolean(data.success),
      error: data.error,
      order: data.order,
    };
  };

  const handleCancelOrder = async (id: string) => {
    const res = await fetch(`/api/orders/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      const data = (await res.json()) as { orders: OrderRecord[] };
      setState((prev) => (prev ? { ...prev, orders: data.orders } : prev));
    }
  };

  const handleUpdateBrackets = async (
    symbol: TradingPair,
    stopLoss: number | null,
    takeProfit: number | null
  ) => {
    const res = await fetch('/api/holdings/brackets', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, stopLoss, takeProfit }),
    });
    if (res.ok) {
      const data = (await res.json()) as { account: AccountState; holdings: Holding[] };
      setState((prev) =>
        prev ? { ...prev, account: data.account, holdings: data.holdings } : prev
      );
    }
  };

  const handleUpdateRiskSettings = async (patch: Partial<RiskSettings>) => {
    const res = await fetch('/api/risk/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        riskSettings: RiskSettings;
        notifications: AppNotification[];
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              riskSettings: data.riskSettings,
              notifications: data.notifications,
            }
          : prev
      );
    }
  };

  const handleToggleHalt = async (halted: boolean, reason?: string) => {
    const res = await fetch('/api/risk/halt', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ halted, reason }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        account: AccountState;
        notifications: AppNotification[];
      };
      setState((prev) =>
        prev ? { ...prev, account: data.account, notifications: data.notifications } : prev
      );
    }
  };

  const handleSaveStrategy = async (
    payload: Omit<StrategyConfig, 'id' | 'isBuiltin' | 'createdAt'>
  ) => {
    const res = await fetch('/api/strategies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      const data = (await res.json()) as { strategies: StrategyConfig[] };
      setState((prev) => (prev ? { ...prev, strategies: data.strategies } : prev));
    }
  };

  const handleDeleteStrategy = async (id: string) => {
    const res = await fetch(`/api/strategies/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      const data = (await res.json()) as { strategies: StrategyConfig[] };
      setState((prev) => (prev ? { ...prev, strategies: data.strategies } : prev));
    }
  };

  const handleRunBacktest = async (payload: {
    symbol: TradingPair;
    timeframe: Timeframe;
    strategyId: string;
    startDate: string;
    endDate: string;
    initialCapital: number;
    feePct: number;
    slippagePct: number;
  }) => {
    const res = await fetch('/api/backtest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = (await res.json()) as {
      result?: BacktestResult;
      backtestRuns?: BacktestResult[];
      error?: string;
    };
    if (!res.ok || !data.result) {
      throw new Error(data.error || 'Backtest execution failed.');
    }
    setState((prev) =>
      prev ? { ...prev, backtestRuns: data.backtestRuns || prev.backtestRuns } : prev
    );
    return data.result;
  };

  const handleUpdateBotConfig = async (patch: Partial<BotConfig>) => {
    const res = await fetch('/api/bot/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const data = (await res.json()) as { botConfig: BotConfig };
      setState((prev) => (prev ? { ...prev, botConfig: data.botConfig } : prev));
    }
  };

  const handleSetBotStatus = async (status: 'RUNNING' | 'PAUSED' | 'STOPPED') => {
    const res = await fetch('/api/bot/status', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
    if (res.ok) {
      const data = (await res.json()) as Partial<BootstrapPayload>;
      setState((prev) => (prev ? { ...prev, ...data } : prev));
    }
  };

  const handleBotTickNow = async () => {
    const res = await fetch('/api/bot/tick', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as Partial<BootstrapPayload>;
      setState((prev) => (prev ? { ...prev, ...data } : prev));
    }
  };

  const handleCreateAlert = async (
    symbol: TradingPair,
    condition: 'ABOVE' | 'BELOW',
    targetPrice: number
  ) => {
    const res = await fetch('/api/alerts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ symbol, condition, targetPrice }),
    });
    if (res.ok) {
      const data = (await res.json()) as {
        priceAlerts: PriceAlert[];
        notifications: AppNotification[];
      };
      setState((prev) =>
        prev
          ? {
              ...prev,
              priceAlerts: data.priceAlerts,
              notifications: data.notifications,
            }
          : prev
      );
    }
  };

  const handleDeleteAlert = async (id: string) => {
    const res = await fetch(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    if (res.ok) {
      const data = (await res.json()) as { priceAlerts: PriceAlert[] };
      setState((prev) => (prev ? { ...prev, priceAlerts: data.priceAlerts } : prev));
    }
  };

  const handleMarkAllRead = async () => {
    const res = await fetch('/api/notifications/read-all', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as { notifications: AppNotification[] };
      setState((prev) => (prev ? { ...prev, notifications: data.notifications } : prev));
    }
  };

  const handleResetAccount = async () => {
    const res = await fetch('/api/account/reset', { method: 'POST' });
    if (res.ok) {
      const data = (await res.json()) as Partial<BootstrapPayload>;
      setState((prev) => (prev ? { ...prev, ...data } : prev));
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090B0F] text-sm text-slate-400">
        Initializing TradeMind AI Trading OS &amp; $100,000 Demo Ledger...
      </div>
    );
  }

  if (loadError || !state || !liveComputed) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#090B0F] p-6 text-center text-sm text-slate-300">
        <p className="font-semibold text-red-400">Failed to initialize TradeMind AI</p>
        <p className="text-xs text-slate-500">{loadError}</p>
        <button
          type="button"
          onClick={() => {
            setLoading(true);
            void fetchBootstrap();
          }}
          className="rounded bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
        >
          Retry Connection
        </button>
      </div>
    );
  }

  const { account, holdings } = liveComputed;

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-[#090B0F] dark:text-slate-100">
      <Sidebar
        active={activeSection}
        onSelect={setActiveSection}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        botStatus={state.botConfig.status}
        tradingHalted={account.tradingHalted}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeSection={activeSection}
          tickers={state.tickers}
          dataSource={state.dataSource}
          notifications={state.notifications}
          traderName={state.riskSettings.traderName}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onSelectSymbolAndNavigate={(sym, sec = 'terminal') => {
            setSelectedSymbol(sym);
            setActiveSection(sec);
          }}
          onNavigate={setActiveSection}
          onMarkAllRead={handleMarkAllRead}
        />

        <main className="mx-auto w-full max-w-[1600px] flex-1 p-4 sm:p-6">
          {activeSection === 'overview' && (
            <OverviewView
              account={account}
              holdings={holdings}
              tickers={state.tickers}
              dataSource={state.dataSource}
              equityHistory={state.equityHistory}
              journal={state.journal}
              opportunities={state.opportunities}
              riskSettings={state.riskSettings}
              onNavigate={setActiveSection}
              onOpenPairInTerminal={(sym) => {
                setSelectedSymbol(sym);
                setActiveSection('terminal');
              }}
            />
          )}

          {activeSection === 'markets' && (
            <LiveMarketsView
              tickers={state.tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              onOpenInTerminal={(sym) => {
                setSelectedSymbol(sym);
                setActiveSection('terminal');
              }}
              priceAlerts={state.priceAlerts}
              onCreateAlert={handleCreateAlert}
              onDeleteAlert={handleDeleteAlert}
              theme={state.riskSettings.theme}
            />
          )}

          {activeSection === 'analyst' && (
            <AIAnalystView
              selectedSymbol={selectedSymbol}
              aiMessages={state.aiMessages}
              onMessagesUpdated={(aiMessages) =>
                setState((prev) => (prev ? { ...prev, aiMessages } : prev))
              }
            />
          )}

          {activeSection === 'terminal' && (
            <TradingTerminalView
              tickers={state.tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              account={account}
              holdings={holdings}
              orders={state.orders}
              riskSettings={state.riskSettings}
              onPlaceOrder={handlePlaceOrder}
              onCancelOrder={handleCancelOrder}
              onUpdateBrackets={handleUpdateBrackets}
            />
          )}

          {activeSection === 'strategy' && (
            <StrategyLabView
              strategies={state.strategies}
              botConfig={state.botConfig}
              botLogs={state.botLogs}
              onSaveStrategy={handleSaveStrategy}
              onDeleteStrategy={handleDeleteStrategy}
              onUpdateBotConfig={handleUpdateBotConfig}
              onSetBotStatus={handleSetBotStatus}
              onBotTickNow={handleBotTickNow}
              onSendToBacktest={(strategyId, symbol, timeframe) => {
                setBacktestPreset({ strategyId, symbol, timeframe });
                setActiveSection('backtesting');
              }}
            />
          )}

          {activeSection === 'backtesting' && (
            <BacktestingView
              strategies={state.strategies}
              backtestRuns={state.backtestRuns}
              onRunBacktest={handleRunBacktest}
              initialPreset={backtestPreset}
              theme={state.riskSettings.theme}
            />
          )}

          {activeSection === 'portfolio' && (
            <PortfolioView
              account={account}
              holdings={holdings}
              orders={state.orders}
              equityHistory={state.equityHistory}
              theme={state.riskSettings.theme}
              onOpenInTerminal={(sym) => {
                setSelectedSymbol(sym);
                setActiveSection('terminal');
              }}
            />
          )}

          {activeSection === 'risk' && (
            <RiskManagementView
              account={account}
              holdings={holdings}
              riskSettings={state.riskSettings}
              onUpdateRiskSettings={handleUpdateRiskSettings}
              onToggleHalt={handleToggleHalt}
            />
          )}

          {activeSection === 'journal' && <TradeJournalView journal={state.journal} />}

          {activeSection === 'settings' && (
            <SettingsView
              riskSettings={state.riskSettings}
              onUpdateRiskSettings={handleUpdateRiskSettings}
              onResetAccount={handleResetAccount}
            />
          )}
        </main>
      </div>
    </div>
  );
}
