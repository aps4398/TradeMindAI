import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { BUILTIN_STRATEGIES } from '../shared/strategies.ts';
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
import { AuthGate } from './components/AuthGate.tsx';
import { Sidebar, type NavSection } from './components/Sidebar.tsx';
import { TopBar } from './components/TopBar.tsx';
import { auth } from './lib/firebase.ts';
import {
  addBotLogInFirestore,
  appendAIChatPairInFirestore,
  authedFetch,
  cancelPendingOrderInFirestore,
  clearAIChatInFirestore,
  createAlertInFirestore,
  DEFAULT_BOT_CONFIG,
  DEFAULT_RISK_SETTINGS,
  deleteAlertInFirestore,
  deleteCustomStrategyInFirestore,
  ensureUserAccountInitialized,
  executeTradeViaServerAndFirestore,
  markAlertTriggeredInFirestore,
  markAllNotificationsReadInFirestore,
  resetDemoAccountInFirestore,
  saveBacktestInFirestore,
  saveCustomStrategyInFirestore,
  subscribeUserTradingState,
  toggleTradingHaltInFirestore,
  updateBotConfigInFirestore,
  updateHoldingBracketsInFirestore,
  updateRiskSettingsInFirestore,
} from './lib/firestoreStore.ts';
import { AIAnalystView } from './views/AIAnalystView.tsx';
import { BacktestingView } from './views/BacktestingView.tsx';
import { LiveMarketsView } from './views/LiveMarketsView.tsx';
import { OverviewView } from './views/OverviewView.tsx';
import { PortfolioView } from './views/PortfolioView.tsx';
import { RiskManagementView } from './views/RiskManagementView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { StrategyLabView } from './views/StrategyLabView.tsx';
import { TradeJournalView } from './views/TradeJournalView.tsx';
import { TradingTerminalView } from './views/TradingTerminalView.tsx';

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [accountLoading, setAccountLoading] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('overview');
  const [selectedSymbol, setSelectedSymbol] = useState<TradingPair>('BTC/USDT');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Public Market Data State
  const [tickers, setTickers] = useState<TickerSnapshot[]>([]);
  const [dataSource, setDataSource] = useState<DataSource>('BINANCE_LIVE');
  const [opportunities, setOpportunities] = useState<TradingOpportunity[]>([]);

  // Per-User Cloud Firestore Trading State
  const [rawAccount, setRawAccount] = useState<AccountState | null>(null);
  const [riskSettings, setRiskSettings] = useState<RiskSettings>(DEFAULT_RISK_SETTINGS);
  const [botConfig, setBotConfig] = useState<BotConfig>(DEFAULT_BOT_CONFIG);
  const [rawHoldings, setRawHoldings] = useState<Holding[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [journal, setJournal] = useState<TradeJournalEntry[]>([]);
  const [equityHistory, setEquityHistory] = useState<EquityPoint[]>([]);
  const [strategies, setStrategies] = useState<StrategyConfig[]>(BUILTIN_STRATEGIES);
  const [backtestRuns, setBacktestRuns] = useState<BacktestResult[]>([]);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const [priceAlerts, setPriceAlerts] = useState<PriceAlert[]>([]);
  const [botLogs, setBotLogs] = useState<BotLogEntry[]>([]);
  const [aiMessages, setAiMessages] = useState<AIChatMessage[]>([]);

  const [backtestPreset, setBacktestPreset] = useState<{
    strategyId: string;
    symbol: TradingPair;
    timeframe: Timeframe;
  } | null>(null);

  // Trigger locks to prevent duplicate fills
  const triggerInFlightRef = useRef(false);
  const firedTriggerKeysRef = useRef<Set<string>>(new Set());
  const botTickInFlightRef = useRef(false);

  // 1. Firebase Authentication Observer
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setRawAccount(null);
        setRawHoldings([]);
        setOrders([]);
        setJournal([]);
        setEquityHistory([]);
        setStrategies(BUILTIN_STRATEGIES);
        setBacktestRuns([]);
        setNotifications([]);
        setPriceAlerts([]);
        setBotLogs([]);
        setAiMessages([]);
        setAccountLoading(false);
        setInitError(null);
        firedTriggerKeysRef.current.clear();
      }
    });
    return unsub;
  }, []);

  // 2. Per-User Firestore Initialization & Real-Time Listeners
  const bootUserFirestore = useCallback(async (currentUser: User) => {
    setAccountLoading(true);
    setInitError(null);
    try {
      await ensureUserAccountInitialized(currentUser);
    } catch (err) {
      setInitError(err instanceof Error ? err.message : 'Unable to initialize $100,000 demo ledger.');
      setAccountLoading(false);
      return () => {};
    }

    const unsub = subscribeUserTradingState(currentUser.uid, {
      onAccount: (acct, rs, bc) => {
        setRawAccount(acct);
        setRiskSettings(rs);
        setBotConfig(bc);
        setAccountLoading(false);
      },
      onHoldings: setRawHoldings,
      onOrders: setOrders,
      onJournal: setJournal,
      onEquity: setEquityHistory,
      onCustomStrategies: setStrategies,
      onBacktests: setBacktestRuns,
      onNotifications: setNotifications,
      onAlerts: setPriceAlerts,
      onBotLogs: setBotLogs,
      onAIMessages: setAiMessages,
    });

    return unsub;
  }, []);

  useEffect(() => {
    if (!user) return;
    let active = true;
    let unsub: (() => void) | undefined;

    void bootUserFirestore(user).then((fn) => {
      if (active) {
        unsub = fn;
      } else {
        fn();
      }
    });

    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, [user, bootUserFirestore]);

  // 3. Theme Sync
  useEffect(() => {
    const theme = riskSettings.theme || 'dark';
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [riskSettings.theme]);

  // 4. Public Live Market Data (REST + WebSocket)
  useEffect(() => {
    let closedByUser = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;

    const loadInitialMarkets = async () => {
      try {
        const [mktRes, oppRes] = await Promise.all([
          fetch('/api/markets'),
          fetch('/api/markets/opportunities'),
        ]);
        if (mktRes.ok) {
          const data = (await mktRes.json()) as {
            tickers: TickerSnapshot[];
            dataSource: DataSource;
          };
          setTickers(data.tickers);
          setDataSource(data.dataSource);
        }
        if (oppRes.ok) {
          const oppData = (await oppRes.json()) as { opportunities: TradingOpportunity[] };
          setOpportunities(oppData.opportunities || []);
        }
      } catch {
        // retry via interval
      }
    };

    void loadInitialMarkets();

    const connectWs = () => {
      try {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        ws = new WebSocket(`${proto}//${window.location.host}/ws`);
        ws.onmessage = (event) => {
          try {
            const msg = JSON.parse(String(event.data)) as {
              event: string;
              data: { tickers?: TickerSnapshot[]; dataSource?: DataSource };
            };
            if (msg.event === 'TICKERS' && msg.data.tickers) {
              setTickers(msg.data.tickers);
              if (msg.data.dataSource) setDataSource(msg.data.dataSource);
            }
          } catch {
            // ignore malformed frame
          }
        };
        ws.onclose = () => {
          if (!closedByUser) {
            reconnectTimer = setTimeout(connectWs, 4000);
          }
        };
      } catch {
        // ignore ws error
      }
    };

    connectWs();

    const poll = setInterval(async () => {
      try {
        const res = await fetch('/api/markets');
        if (res.ok) {
          const data = (await res.json()) as {
            tickers: TickerSnapshot[];
            dataSource: DataSource;
          };
          setTickers(data.tickers);
          setDataSource(data.dataSource);
        }
      } catch {
        // ignore poll failure
      }
    }, 10000);

    const oppPoll = setInterval(async () => {
      try {
        const res = await fetch('/api/markets/opportunities');
        if (res.ok) {
          const data = (await res.json()) as { opportunities: TradingOpportunity[] };
          setOpportunities(data.opportunities || []);
        }
      } catch {
        // ignore
      }
    }, 45000);

    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearInterval(poll);
      clearInterval(oppPoll);
      if (ws) ws.close();
    };
  }, []);

  // 5. Real-Time Mark-to-Market Valuation
  const liveComputed = useMemo(() => {
    if (!rawAccount) return null;
    const priceMap = new Map(tickers.map((t) => [t.symbol, t.price]));
    let holdingsValue = 0;
    let totalCostBasis = 0;

    const marked = rawHoldings.map((h) => {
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

    const totalEquity = rawAccount.availableCash + holdingsValue;
    const unrealizedPnl = holdingsValue - totalCostBasis;
    const todaysPnl = totalEquity - rawAccount.dailyStartEquity;
    const dailyPnlPct =
      rawAccount.dailyStartEquity > 0 ? (todaysPnl / rawAccount.dailyStartEquity) * 100 : 0;
    const totalReturnPct =
      rawAccount.initialCapital > 0
        ? ((totalEquity - rawAccount.initialCapital) / rawAccount.initialCapital) * 100
        : 0;
    const peakEquity = Math.max(rawAccount.peakEquity, totalEquity);
    const currentDrawdownPct =
      peakEquity > 0 ? Math.max(0, ((peakEquity - totalEquity) / peakEquity) * 100) : 0;

    const closedTrades = journal.filter((j) => j.status === 'CLOSED');
    const winningTrades = closedTrades.filter((j) => j.realizedPnl > 0).length;
    const winRatePct =
      closedTrades.length > 0 ? (winningTrades / closedTrades.length) * 100 : 0;

    const holdings: Holding[] = marked.map((h) => ({
      ...h,
      allocationPct: totalEquity > 0 ? (h.marketValue / totalEquity) * 100 : 0,
    }));

    const account: AccountState = {
      ...rawAccount,
      holdingsValue,
      totalEquity,
      unrealizedPnl,
      todaysPnl,
      dailyPnlPct,
      totalReturnPct,
      winRatePct,
      activePositionsCount: holdings.length,
      currentDrawdownPct,
      maxDrawdownPct: Math.max(rawAccount.maxDrawdownPct, currentDrawdownPct),
    };

    return { account, holdings };
  }, [rawAccount, rawHoldings, tickers, journal]);

  // 6. Live Price Trigger Monitor (Pending Limit Fills, SL/TP Brackets, Price Alerts)
  useEffect(() => {
    if (!user || !liveComputed || tickers.length === 0) return;
    if (triggerInFlightRef.current) return;

    const priceMap = new Map(tickers.map((t) => [t.symbol, t.price]));
    const pendingLimit = orders.find((o) => {
      if (o.status !== 'PENDING' || o.limitPrice === null) return false;
      if (firedTriggerKeysRef.current.has(`lim_${o.id}`)) return false;
      const p = priceMap.get(o.symbol);
      if (!p) return false;
      return (o.side === 'BUY' && p <= o.limitPrice) || (o.side === 'SELL' && p >= o.limitPrice);
    });

    const bracketHolding = liveComputed.holdings.find((h) => {
      const p = priceMap.get(h.symbol);
      if (!p) return false;
      const slHit = h.stopLoss !== null && p <= h.stopLoss;
      const tpHit = h.takeProfit !== null && p >= h.takeProfit;
      if (!slHit && !tpHit) return false;
      const key = `brk_${h.symbol}_${h.updatedAt}`;
      return !firedTriggerKeysRef.current.has(key);
    });

    const triggeredAlert = riskSettings.priceAlertsEnabled
      ? priceAlerts.find((a) => {
          if (a.triggered || firedTriggerKeysRef.current.has(`alt_${a.id}`)) return false;
          const p = priceMap.get(a.symbol);
          if (!p) return false;
          return (a.condition === 'ABOVE' && p >= a.targetPrice) || (a.condition === 'BELOW' && p <= a.targetPrice);
        })
      : undefined;

    if (!pendingLimit && !bracketHolding && !triggeredAlert) return;

    const runTriggers = async () => {
      triggerInFlightRef.current = true;
      try {
        if (pendingLimit) {
          const trigKey = `lim_${pendingLimit.id}`;
          firedTriggerKeysRef.current.add(trigKey);
          await executeTradeViaServerAndFirestore({
            uid: user.uid,
            account: liveComputed.account,
            holdings: liveComputed.holdings,
            riskSettings,
            journal,
            existingPendingOrderId: pendingLimit.id,
            clientOrderId: trigKey,
            payload: {
              symbol: pendingLimit.symbol,
              side: pendingLimit.side,
              type: 'LIMIT',
              quantity: pendingLimit.quantity,
              limitPrice: pendingLimit.limitPrice,
              stopLoss: pendingLimit.stopLoss,
              takeProfit: pendingLimit.takeProfit,
              strategyName: pendingLimit.strategyName,
              reason: `Limit ${pendingLimit.side} filled at $${pendingLimit.limitPrice?.toLocaleString()}`,
            },
          });
        } else if (bracketHolding) {
          const p = priceMap.get(bracketHolding.symbol)!;
          const slHit = bracketHolding.stopLoss !== null && p <= bracketHolding.stopLoss;
          const trigKey = `brk_${bracketHolding.symbol}_${bracketHolding.updatedAt}`;
          firedTriggerKeysRef.current.add(trigKey);
          await executeTradeViaServerAndFirestore({
            uid: user.uid,
            account: liveComputed.account,
            holdings: liveComputed.holdings,
            riskSettings,
            journal,
            clientOrderId: trigKey,
            payload: {
              symbol: bracketHolding.symbol,
              side: 'SELL',
              type: 'MARKET',
              quantity: bracketHolding.quantity,
              strategyName: slHit ? 'Stop-Loss Guard' : 'Take-Profit Target',
              reason: slHit
                ? `Stop-loss triggered @ $${p.toLocaleString()}`
                : `Take-profit triggered @ $${p.toLocaleString()}`,
            },
          });
        } else if (triggeredAlert) {
          const p = priceMap.get(triggeredAlert.symbol)!;
          firedTriggerKeysRef.current.add(`alt_${triggeredAlert.id}`);
          await markAlertTriggeredInFirestore(user.uid, triggeredAlert, p);
        }
      } catch (err) {
        console.error('[TRIGGER_ERR]', err instanceof Error ? err.message : err);
      } finally {
        triggerInFlightRef.current = false;
      }
    };

    void runTriggers();
  }, [user, liveComputed, tickers, orders, priceAlerts, riskSettings, journal]);

  // 7. Automated Paper Trading Bot Runner
  const executeBotTick = useCallback(async () => {
    if (!user || !liveComputed || botTickInFlightRef.current) return;
    botTickInFlightRef.current = true;
    try {
      const strategy =
        strategies.find((s) => s.id === botConfig.strategyId) || strategies[0];
      if (!strategy) return;

      const evalRes = await authedFetch('/api/bot/evaluate', {
        method: 'POST',
        body: JSON.stringify({
          strategy,
          pairs: botConfig.pairs,
        }),
      });
      if (!evalRes.ok) return;
      const evalData = (await evalRes.json()) as {
        evaluations: Array<{
          symbol: TradingPair;
          signal: 'BUY' | 'SELL' | 'HOLD';
          reason: string;
          price: number;
        }>;
        timestamp: string;
      };

      let workingAccount = liveComputed.account;
      let workingHoldings = liveComputed.holdings;
      let totalTradesDelta = 0;
      let pnlDeltaTotal = 0;

      for (const ev of evalData.evaluations) {
        const existingPos = workingHoldings.find((h) => h.symbol === ev.symbol);
        let actionTaken = 'Monitored (No trade)';
        let orderId: string | null = null;

        if (ev.signal === 'BUY' && !existingPos && ev.price > 0) {
          const targetUsd = Math.min(
            workingAccount.availableCash * 0.95,
            workingAccount.totalEquity * (botConfig.maxPositionPct / 100)
          );
          const qty = Number((targetUsd / ev.price).toFixed(6));
          if (qty * ev.price >= 25) {
            const sl = Number((ev.price * (1 - botConfig.stopLossPct / 100)).toFixed(4));
            const tp = Number((ev.price * (1 + botConfig.takeProfitPct / 100)).toFixed(4));
            const tradeRes = await executeTradeViaServerAndFirestore({
              uid: user.uid,
              account: workingAccount,
              holdings: workingHoldings,
              riskSettings,
              journal,
              payload: {
                symbol: ev.symbol,
                side: 'BUY',
                type: 'MARKET',
                quantity: qty,
                stopLoss: sl,
                takeProfit: tp,
                strategyName: `Bot: ${strategy.name}`,
                reason: ev.reason,
              },
            });
            if (tradeRes.success && tradeRes.order) {
              orderId = tradeRes.order.id;
              totalTradesDelta += 1;
              actionTaken = `Executed BUY ${qty} ${ev.symbol} @ $${tradeRes.order.filledPrice?.toLocaleString()}`;
              workingAccount = {
                ...workingAccount,
                availableCash: Math.max(0, workingAccount.availableCash - qty * ev.price),
              };
            } else {
              actionTaken = `Blocked by Risk Engine: ${tradeRes.error || 'Rejected'}`;
            }
          }
        } else if (ev.signal === 'SELL' && existingPos && existingPos.quantity > 0) {
          const tradeRes = await executeTradeViaServerAndFirestore({
            uid: user.uid,
            account: workingAccount,
            holdings: workingHoldings,
            riskSettings,
            journal,
            payload: {
              symbol: ev.symbol,
              side: 'SELL',
              type: 'MARKET',
              quantity: existingPos.quantity,
              strategyName: `Bot: ${strategy.name}`,
              reason: ev.reason,
            },
          });
          if (tradeRes.success && tradeRes.order) {
            orderId = tradeRes.order.id;
            totalTradesDelta += 1;
            pnlDeltaTotal += tradeRes.realizedPnlDelta || 0;
            actionTaken = `Executed SELL ${existingPos.quantity} ${ev.symbol} @ $${tradeRes.order.filledPrice?.toLocaleString()}`;
            workingHoldings = workingHoldings.filter((h) => h.symbol !== ev.symbol);
          } else {
            actionTaken = `Sell rejected: ${tradeRes.error || 'Rejected'}`;
          }
        }

        await addBotLogInFirestore(user.uid, {
          timestamp: evalData.timestamp,
          symbol: ev.symbol,
          signal: ev.signal,
          price: ev.price,
          reason: ev.reason,
          actionTaken,
          orderId,
        });
      }

      await updateBotConfigInFirestore(user.uid, {
        ...botConfig,
        totalTrades: botConfig.totalTrades + totalTradesDelta,
        botPnl: Math.round((botConfig.botPnl + pnlDeltaTotal) * 10000) / 10000,
        lastTickAt: evalData.timestamp,
      });
    } catch (err) {
      console.error('[BOT_TICK_ERR]', err instanceof Error ? err.message : err);
    } finally {
      botTickInFlightRef.current = false;
    }
  }, [user, liveComputed, strategies, botConfig, riskSettings, journal]);

  useEffect(() => {
    if (!user || botConfig.status !== 'RUNNING') return;
    const ms = Math.max(10000, (botConfig.intervalSec || 30) * 1000);
    const timer = setInterval(() => {
      void executeBotTick();
    }, ms);
    return () => clearInterval(timer);
  }, [user, botConfig.status, botConfig.intervalSec, executeBotTick]);

  // Mutation Handlers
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
    if (!user || !liveComputed) {
      return { success: false, error: 'Account session is not ready.' };
    }
    return executeTradeViaServerAndFirestore({
      uid: user.uid,
      account: liveComputed.account,
      holdings: liveComputed.holdings,
      riskSettings,
      journal,
      payload,
    });
  };

  const handleCancelOrder = async (id: string) => {
    if (!user) return;
    await cancelPendingOrderInFirestore(user.uid, id);
  };

  const handleUpdateBrackets = async (
    symbol: TradingPair,
    stopLoss: number | null,
    takeProfit: number | null
  ) => {
    if (!user) return;
    await updateHoldingBracketsInFirestore(user.uid, symbol, stopLoss, takeProfit);
  };

  const handleUpdateRiskSettings = async (patch: Partial<RiskSettings>) => {
    if (!user) return;
    await updateRiskSettingsInFirestore(user.uid, riskSettings, patch);
  };

  const handleToggleHalt = async (halted: boolean, reason?: string) => {
    if (!user) return;
    await toggleTradingHaltInFirestore(user.uid, halted, reason);
  };

  const handleSaveStrategy = async (
    payload: Omit<StrategyConfig, 'id' | 'isBuiltin' | 'createdAt'>
  ) => {
    if (!user) return;
    await saveCustomStrategyInFirestore(user.uid, payload);
  };

  const handleDeleteStrategy = async (id: string) => {
    if (!user) return;
    await deleteCustomStrategyInFirestore(user.uid, id);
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
    if (!user) throw new Error('Authentication required.');
    const strat = strategies.find((s) => s.id === payload.strategyId);
    const res = await authedFetch('/api/backtest', {
      method: 'POST',
      body: JSON.stringify({ ...payload, strategy: strat }),
    });
    const data = (await res.json()) as { result?: BacktestResult; error?: string };
    if (!res.ok || !data.result) {
      throw new Error(data.error || 'Backtest execution failed.');
    }
    await saveBacktestInFirestore(user.uid, data.result);
    return data.result;
  };

  const handleUpdateBotConfig = async (patch: Partial<BotConfig>) => {
    if (!user) return;
    const nextStrategy = patch.strategyId
      ? strategies.find((s) => s.id === patch.strategyId)
      : undefined;
    const next: BotConfig = {
      ...botConfig,
      ...patch,
      strategyName: nextStrategy ? nextStrategy.name : patch.strategyName ?? botConfig.strategyName,
    };
    await updateBotConfigInFirestore(user.uid, next);
  };

  const handleSetBotStatus = async (status: 'RUNNING' | 'PAUSED' | 'STOPPED') => {
    if (!user) return;
    const now = new Date().toISOString();
    await updateBotConfigInFirestore(user.uid, {
      ...botConfig,
      status,
      startedAt: status === 'RUNNING' && !botConfig.startedAt ? now : botConfig.startedAt,
    });
    if (status === 'RUNNING') {
      void executeBotTick();
    }
  };

  const handleCreateAlert = async (
    symbol: TradingPair,
    condition: 'ABOVE' | 'BELOW',
    targetPrice: number
  ) => {
    if (!user) return;
    await createAlertInFirestore(user.uid, symbol, condition, targetPrice);
  };

  const handleDeleteAlert = async (id: string) => {
    if (!user) return;
    await deleteAlertInFirestore(user.uid, id);
  };

  const handleMarkAllRead = async () => {
    if (!user) return;
    await markAllNotificationsReadInFirestore(user.uid, notifications);
  };

  const handleResetAccount = async () => {
    if (!user) return;
    firedTriggerKeysRef.current.clear();
    await resetDemoAccountInFirestore(user.uid);
  };

  const handleSignOut = async () => {
    await signOut(auth);
  };

  // Render Gates
  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090B0F] text-sm text-slate-400">
        Verifying session...
      </div>
    );
  }

  if (!user) {
    return <AuthGate />;
  }

  if (accountLoading || !liveComputed) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-[#090B0F] p-6 text-center text-sm text-slate-300">
        {initError ? (
          <>
            <p className="font-semibold text-red-400">Failed to load $100,000 Demo Account</p>
            <p className="max-w-md text-xs text-slate-500">{initError}</p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void bootUserFirestore(user)}
                className="rounded bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
              >
                Retry Sync
              </button>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                className="rounded border border-[#1E2533] px-4 py-2 text-xs font-medium text-slate-300 hover:bg-[#161B26]"
              >
                Sign Out
              </button>
            </div>
          </>
        ) : (
          <span className="text-slate-400">
            Synchronizing Cloud Firestore &amp; $100,000 Virtual Capital Ledger...
          </span>
        )}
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
        botStatus={botConfig.status}
        tradingHalted={account.tradingHalted}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeSection={activeSection}
          tickers={tickers}
          dataSource={dataSource}
          notifications={notifications}
          traderName={riskSettings.traderName}
          userEmail={user.email}
          onOpenMobileNav={() => setMobileNavOpen(true)}
          onSelectSymbolAndNavigate={(sym, sec = 'terminal') => {
            setSelectedSymbol(sym);
            setActiveSection(sec);
          }}
          onNavigate={setActiveSection}
          onMarkAllRead={handleMarkAllRead}
          onSignOut={handleSignOut}
        />

        <main className="mx-auto w-full max-w-[1600px] flex-1 p-4 sm:p-6">
          {activeSection === 'overview' && (
            <OverviewView
              account={account}
              holdings={holdings}
              tickers={tickers}
              dataSource={dataSource}
              equityHistory={equityHistory}
              journal={journal}
              opportunities={opportunities}
              riskSettings={riskSettings}
              onNavigate={setActiveSection}
              onOpenPairInTerminal={(sym) => {
                setSelectedSymbol(sym);
                setActiveSection('terminal');
              }}
            />
          )}

          {activeSection === 'markets' && (
            <LiveMarketsView
              tickers={tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              onOpenInTerminal={(sym) => {
                setSelectedSymbol(sym);
                setActiveSection('terminal');
              }}
              priceAlerts={priceAlerts}
              onCreateAlert={handleCreateAlert}
              onDeleteAlert={handleDeleteAlert}
              theme={riskSettings.theme}
            />
          )}

          {activeSection === 'analyst' && (
            <AIAnalystView
              selectedSymbol={selectedSymbol}
              aiMessages={aiMessages}
              account={account}
              holdings={holdings}
              journal={journal}
              onAppendChatPair={(userContent, assistantContent, sym) =>
                appendAIChatPairInFirestore(user.uid, userContent, assistantContent, sym)
              }
              onClearChat={() => clearAIChatInFirestore(user.uid)}
            />
          )}

          {activeSection === 'terminal' && (
            <TradingTerminalView
              tickers={tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              account={account}
              holdings={holdings}
              orders={orders}
              riskSettings={riskSettings}
              onPlaceOrder={handlePlaceOrder}
              onCancelOrder={handleCancelOrder}
              onUpdateBrackets={handleUpdateBrackets}
            />
          )}

          {activeSection === 'strategy' && (
            <StrategyLabView
              strategies={strategies}
              botConfig={botConfig}
              botLogs={botLogs}
              account={account}
              holdings={holdings}
              onSaveStrategy={handleSaveStrategy}
              onDeleteStrategy={handleDeleteStrategy}
              onUpdateBotConfig={handleUpdateBotConfig}
              onSetBotStatus={handleSetBotStatus}
              onBotTickNow={executeBotTick}
              onSendToBacktest={(strategyId, symbol, timeframe) => {
                setBacktestPreset({ strategyId, symbol, timeframe });
                setActiveSection('backtesting');
              }}
            />
          )}

          {activeSection === 'backtesting' && (
            <BacktestingView
              strategies={strategies}
              backtestRuns={backtestRuns}
              onRunBacktest={handleRunBacktest}
              initialPreset={backtestPreset}
              theme={riskSettings.theme}
            />
          )}

          {activeSection === 'portfolio' && (
            <PortfolioView
              account={account}
              holdings={holdings}
              orders={orders}
              equityHistory={equityHistory}
              theme={riskSettings.theme}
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
              riskSettings={riskSettings}
              onUpdateRiskSettings={handleUpdateRiskSettings}
              onToggleHalt={handleToggleHalt}
            />
          )}

          {activeSection === 'journal' && <TradeJournalView journal={journal} />}

          {activeSection === 'settings' && (
            <SettingsView
              riskSettings={riskSettings}
              userEmail={user.email}
              userId={user.uid}
              onUpdateRiskSettings={handleUpdateRiskSettings}
              onResetAccount={handleResetAccount}
              onSignOut={handleSignOut}
            />
          )}
        </main>
      </div>
    </div>
  );
}
