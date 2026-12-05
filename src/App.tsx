import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { computeClientHoldingMetrics } from '../shared/instrumentRegistry.ts';
import { BUILTIN_STRATEGIES } from '../shared/strategies.ts';
import type {
  AccountMode,
  AccountState,
  AIChatMessage,
  AISignalRecord,
  AppNotification,
  AuditLogEntry,
  BacktestResult,
  BotConfig,
  BotLogEntry,
  BrokerConnectionSummary,
  DataSource,
  EquityPoint,
  FeedHealthSnapshot,
  Holding,
  MonteCarloResult,
  OrderIntent,
  OrderRecord,
  OrderType,
  PositionSide,
  PriceAlert,
  PricePredictionRecord,
  RealAccountSnapshot,
  RiskSettings,
  StrategyConfig,
  StrategyExperimentResult,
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
  appendAuditLogInFirestore,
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
  finalizePredictionOutcomeInFirestore,
  markAlertTriggeredInFirestore,
  markAllNotificationsReadInFirestore,
  resetDemoAccountInFirestore,
  saveAISignalInFirestore,
  saveBacktestInFirestore,
  saveCustomStrategyInFirestore,
  saveMonteCarloInFirestore,
  savePredictionInFirestore,
  saveStrategyExperimentInFirestore,
  subscribeUserTradingState,
  toggleTradingHaltInFirestore,
  updateBotConfigInFirestore,
  updateHoldingBracketsInFirestore,
  updateRiskSettingsInFirestore,
  updateSignalExecutionInFirestore,
} from './lib/firestoreStore.ts';
import { AccountConnectionsView } from './views/AccountConnectionsView.tsx';
import { AIAnalystView } from './views/AIAnalystView.tsx';
import { AIPredictionsView } from './views/AIPredictionsView.tsx';
import { AISignalsView } from './views/AISignalsView.tsx';
import { AnomalyScannerView } from './views/AnomalyScannerView.tsx';
import { BacktestingView } from './views/BacktestingView.tsx';
import { ChartsWorkbenchView } from './views/ChartsWorkbenchView.tsx';
import { LiveMarketsView } from './views/LiveMarketsView.tsx';
import { MarketSentimentView } from './views/MarketSentimentView.tsx';
import { MonteCarloView } from './views/MonteCarloView.tsx';
import { OrderManagementView } from './views/OrderManagementView.tsx';
import { OverviewView } from './views/OverviewView.tsx';
import { PortfolioView } from './views/PortfolioView.tsx';
import { PredictionAccuracyView } from './views/PredictionAccuracyView.tsx';
import { RiskManagementView } from './views/RiskManagementView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { StrategyLabView } from './views/StrategyLabView.tsx';
import { StrategyOptimizerView } from './views/StrategyOptimizerView.tsx';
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
  const [accountMode, setAccountMode] = useState<AccountMode>('DEMO');

  // Public Market Data State
  const [tickers, setTickers] = useState<TickerSnapshot[]>([]);
  const [dataSource, setDataSource] = useState<DataSource>('BINANCE_LIVE');
  const [feedHealth, setFeedHealth] = useState<FeedHealthSnapshot | null>(null);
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
  const [predictions, setPredictions] = useState<PricePredictionRecord[]>([]);
  const [aiSignals, setAiSignals] = useState<AISignalRecord[]>([]);
  const [strategyExperiments, setStrategyExperiments] = useState<StrategyExperimentResult[]>([]);
  const [monteCarloRuns, setMonteCarloRuns] = useState<MonteCarloResult[]>([]);
  const [firestoreAuditLogs, setFirestoreAuditLogs] = useState<AuditLogEntry[]>([]);

  // Server-side Real Broker Connections & Audit State
  const [connections, setConnections] = useState<BrokerConnectionSummary[]>([]);
  const [vaultConfiguredViaEnv, setVaultConfiguredViaEnv] = useState(false);
  const [postgresActive, setPostgresActive] = useState(false);
  const [realSnapshot, setRealSnapshot] = useState<RealAccountSnapshot | null>(null);
  const [serverAuditLogs, setServerAuditLogs] = useState<AuditLogEntry[]>([]);

  const [backtestPreset, setBacktestPreset] = useState<{
    strategyId: string;
    symbol: TradingPair;
    timeframe: Timeframe;
  } | null>(null);

  // Trigger locks to prevent duplicate fills
  const triggerInFlightRef = useRef(false);
  const firedTriggerKeysRef = useRef<Set<string>>(new Set());
  const botTickInFlightRef = useRef(false);

  const realReady = useMemo(
    () =>
      connections.some(
        (c) => c.realTradingActive && c.status === 'CONNECTED' && !c.withdrawalEnabled
      ),
    [connections]
  );

  const mergedAuditLogs = useMemo(() => {
    const byId = new Map<string, AuditLogEntry>();
    for (const item of [...serverAuditLogs, ...firestoreAuditLogs]) {
      byId.set(item.id, item);
    }
    return Array.from(byId.values())
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, 120);
  }, [serverAuditLogs, firestoreAuditLogs]);

  // 1. Firebase Authentication Observer
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (nextUser) => {
      setUser(nextUser);
      setAuthReady(true);
      if (!nextUser) {
        setAccountMode('DEMO');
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
        setPredictions([]);
        setAiSignals([]);
        setStrategyExperiments([]);
        setMonteCarloRuns([]);
        setFirestoreAuditLogs([]);
        setConnections([]);
        setRealSnapshot(null);
        setServerAuditLogs([]);
        setAccountLoading(false);
        setInitError(null);
        firedTriggerKeysRef.current.clear();
      }
    });
    return unsub;
  }, []);

  const refreshConnectionsAndRealState = useCallback(async () => {
    if (!auth.currentUser) return;
    try {
      const [connRes, acctRes, auditRes] = await Promise.all([
        authedFetch('/api/connections'),
        authedFetch('/api/real/account'),
        authedFetch('/api/audit'),
      ]);
      if (connRes.ok) {
        const cData = (await connRes.json()) as {
          connections?: BrokerConnectionSummary[];
          vaultConfiguredViaEnv?: boolean;
          postgresActive?: boolean;
        };
        setConnections(cData.connections || []);
        setVaultConfiguredViaEnv(Boolean(cData.vaultConfiguredViaEnv));
        setPostgresActive(Boolean(cData.postgresActive));
      }
      if (acctRes.ok) {
        const aData = (await acctRes.json()) as { snapshot?: RealAccountSnapshot };
        setRealSnapshot(aData.snapshot || null);
      }
      if (auditRes.ok) {
        const lData = (await auditRes.json()) as { logs?: AuditLogEntry[] };
        setServerAuditLogs(lData.logs || []);
      }
    } catch {
      // non-blocking connection/real state refresh
    }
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
      onPredictions: setPredictions,
      onSignals: setAiSignals,
      onStrategyExperiments: setStrategyExperiments,
      onMonteCarloRuns: setMonteCarloRuns,
      onAuditLogs: setFirestoreAuditLogs,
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

    void refreshConnectionsAndRealState();

    return () => {
      active = false;
      if (unsub) unsub();
    };
  }, [user, bootUserFirestore, refreshConnectionsAndRealState]);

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
        const [mktRes, oppRes, healthRes] = await Promise.all([
          fetch('/api/markets'),
          fetch('/api/markets/opportunities'),
          fetch('/api/markets/health'),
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
        if (healthRes.ok) {
          const hData = (await healthRes.json()) as FeedHealthSnapshot;
          setFeedHealth(hData);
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
        const [res, healthRes] = await Promise.all([
          fetch('/api/markets'),
          fetch('/api/markets/health'),
        ]);
        if (res.ok) {
          const data = (await res.json()) as {
            tickers: TickerSnapshot[];
            dataSource: DataSource;
          };
          setTickers(data.tickers);
          setDataSource(data.dataSource);
        }
        if (healthRes.ok) {
          const hData = (await healthRes.json()) as FeedHealthSnapshot;
          setFeedHealth(hData);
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

  // 5. Real-Time Mark-to-Market Valuation (Two-Way Long & Short + Margin + Funding Carry)
  const liveComputed = useMemo(() => {
    if (!rawAccount) return null;
    const priceMap = new Map(tickers.map((t) => [t.symbol, t.price]));
    let holdingsValue = 0;
    let usedMargin = 0;
    let unrealizedPnl = 0;
    let longExposureUsd = 0;
    let shortExposureUsd = 0;
    let accruedFundingOpen = 0;

    const marked = rawHoldings.map((h) => {
      const currentPrice = priceMap.get(h.symbol) ?? h.currentPrice;
      const metrics = computeClientHoldingMetrics(h, currentPrice);
      holdingsValue += metrics.marketValue;
      usedMargin += metrics.marginUsed;
      unrealizedPnl += metrics.unrealizedPnl;
      accruedFundingOpen += metrics.accumulatedFunding;
      if (metrics.side === 'LONG') {
        longExposureUsd += metrics.marketValue;
      } else {
        shortExposureUsd += metrics.marketValue;
      }
      return metrics;
    });

    const totalEquity = rawAccount.availableCash + usedMargin + unrealizedPnl;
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
      holdingsValue: Math.round(holdingsValue * 10000) / 10000,
      totalEquity: Math.round(totalEquity * 10000) / 10000,
      unrealizedPnl: Math.round(unrealizedPnl * 10000) / 10000,
      todaysPnl: Math.round(todaysPnl * 10000) / 10000,
      dailyPnlPct,
      totalReturnPct,
      winRatePct,
      activePositionsCount: holdings.length,
      currentDrawdownPct,
      maxDrawdownPct: Math.max(rawAccount.maxDrawdownPct, currentDrawdownPct),
      usedMargin: Math.round(usedMargin * 10000) / 10000,
      freeMargin: rawAccount.availableCash,
      longExposureUsd: Math.round(longExposureUsd * 10000) / 10000,
      shortExposureUsd: Math.round(shortExposureUsd * 10000) / 10000,
      totalFundingPaid: Math.round(((rawAccount.totalFundingPaid || 0) + accruedFundingOpen) * 10000) / 10000,
    };

    return { account, holdings };
  }, [rawAccount, rawHoldings, tickers, journal]);

  // 6. Live Price Trigger Monitor (Pending Conditional/Limit/OCO Fills, SL/TP Brackets, Price Alerts)
  useEffect(() => {
    if (!user || !liveComputed || tickers.length === 0) return;
    if (triggerInFlightRef.current) return;

    const priceMap = new Map(tickers.map((t) => [t.symbol, t.price]));

    type PendingMatch = {
      order: OrderRecord;
      execType: OrderType;
      limitPrice: number | null;
      triggerPrice: number | null;
      reason: string;
    };

    let matchedPending: PendingMatch | null = null;
    for (const o of orders) {
      if (o.status !== 'PENDING' || firedTriggerKeysRef.current.has(`lim_${o.id}`)) continue;
      const p = priceMap.get(o.symbol);
      if (!p) continue;

      const lim = o.limitPrice ?? null;
      const trig = o.triggerPrice ?? null;
      const ocoTarget = o.ocoTargetPrice ?? null;
      const ocoStop = o.ocoStopPrice ?? null;

      if (o.type === 'LIMIT' && lim !== null) {
        if ((o.side === 'BUY' && p <= lim) || (o.side === 'SELL' && p >= lim)) {
          matchedPending = {
            order: o,
            execType: 'LIMIT',
            limitPrice: lim,
            triggerPrice: null,
            reason: `Limit ${o.side} filled at $${lim.toLocaleString()}`,
          };
          break;
        }
      } else if (o.type === 'STOP_MARKET' && trig !== null) {
        if ((o.side === 'BUY' && p >= trig) || (o.side === 'SELL' && p <= trig)) {
          matchedPending = {
            order: o,
            execType: 'MARKET',
            limitPrice: null,
            triggerPrice: null,
            reason: `Stop-Market ${o.side} triggered @ $${p.toLocaleString()} (trigger $${trig.toLocaleString()})`,
          };
          break;
        }
      } else if (o.type === 'STOP_LIMIT' && trig !== null && lim !== null) {
        const stopHit = (o.side === 'BUY' && p >= trig) || (o.side === 'SELL' && p <= trig);
        const limitSatisfied = (o.side === 'BUY' && p <= lim) || (o.side === 'SELL' && p >= lim);
        if (stopHit && limitSatisfied) {
          matchedPending = {
            order: o,
            execType: 'LIMIT',
            limitPrice: lim,
            triggerPrice: null,
            reason: `Stop-Limit ${o.side} triggered & filled @ $${lim.toLocaleString()}`,
          };
          break;
        }
      } else if (o.type === 'TAKE_PROFIT' && trig !== null) {
        if ((o.side === 'BUY' && p <= trig) || (o.side === 'SELL' && p >= trig)) {
          matchedPending = {
            order: o,
            execType: 'LIMIT',
            limitPrice: trig,
            triggerPrice: null,
            reason: `Take-Profit ${o.side} triggered @ $${trig.toLocaleString()}`,
          };
          break;
        }
      } else if (o.type === 'OCO' && ocoTarget !== null && ocoStop !== null) {
        const targetHit =
          (o.side === 'SELL' && p >= ocoTarget) ||
          (o.side === 'BUY' && p <= ocoTarget);
        const stopHit =
          (o.side === 'SELL' && p <= ocoStop) ||
          (o.side === 'BUY' && p >= ocoStop);
        if (targetHit) {
          matchedPending = {
            order: o,
            execType: 'LIMIT',
            limitPrice: ocoTarget,
            triggerPrice: null,
            reason: `OCO Target leg filled @ $${ocoTarget.toLocaleString()} (stop leg cancelled)`,
          };
          break;
        } else if (stopHit) {
          matchedPending = {
            order: o,
            execType: 'MARKET',
            limitPrice: null,
            triggerPrice: null,
            reason: `OCO Stop leg triggered @ $${p.toLocaleString()} (target leg cancelled)`,
          };
          break;
        }
      }
    }

    const liquidatedHolding = liveComputed.holdings.find((h) => {
      if (h.liquidationPrice === null || h.quantity <= 0) return false;
      const p = priceMap.get(h.symbol);
      if (!p) return false;
      const liqHit =
        h.side === 'LONG' ? p <= h.liquidationPrice : p >= h.liquidationPrice;
      if (!liqHit) return false;
      const key = `liq_${h.symbol}_${h.side}_${h.updatedAt}`;
      return !firedTriggerKeysRef.current.has(key);
    });

    const bracketHolding = liveComputed.holdings.find((h) => {
      const p = priceMap.get(h.symbol);
      if (!p) return false;
      const slHit =
        h.stopLoss !== null &&
        (h.side === 'LONG' ? p <= h.stopLoss : p >= h.stopLoss);
      const tpHit =
        h.takeProfit !== null &&
        (h.side === 'LONG' ? p >= h.takeProfit : p <= h.takeProfit);
      if (!slHit && !tpHit) return false;
      const key = `brk_${h.symbol}_${h.side}_${h.updatedAt}`;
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

    if (!liquidatedHolding && !matchedPending && !bracketHolding && !triggeredAlert) return;

    const runTriggers = async () => {
      triggerInFlightRef.current = true;
      try {
        if (liquidatedHolding) {
          const p = priceMap.get(liquidatedHolding.symbol)!;
          const trigKey = `liq_${liquidatedHolding.symbol}_${liquidatedHolding.side}_${liquidatedHolding.updatedAt}`;
          firedTriggerKeysRef.current.add(trigKey);
          const intent: OrderIntent =
            liquidatedHolding.side === 'LONG' ? 'CLOSE_LONG' : 'CLOSE_SHORT';
          const exSide = liquidatedHolding.side === 'LONG' ? 'SELL' : 'BUY';
          await executeTradeViaServerAndFirestore({
            uid: user.uid,
            account: liveComputed.account,
            holdings: liveComputed.holdings,
            riskSettings,
            journal,
            clientOrderId: trigKey,
            payload: {
              symbol: liquidatedHolding.symbol,
              side: exSide,
              positionSide: liquidatedHolding.side,
              intent,
              leverage: liquidatedHolding.leverage,
              type: 'MARKET',
              quantity: liquidatedHolding.quantity,
              isLiquidation: true,
              strategyName: 'Margin Liquidation Engine',
              reason: `Automatic ${liquidatedHolding.side} liquidation @ $${p.toLocaleString()} (Liq threshold $${liquidatedHolding.liquidationPrice?.toLocaleString()})`,
            },
          });
        } else if (matchedPending) {
          const { order: pending, execType, limitPrice: lim, triggerPrice: trig, reason } = matchedPending;
          const trigKey = `lim_${pending.id}`;
          firedTriggerKeysRef.current.add(trigKey);
          await executeTradeViaServerAndFirestore({
            uid: user.uid,
            account: liveComputed.account,
            holdings: liveComputed.holdings,
            riskSettings,
            journal,
            existingPendingOrderId: pending.id,
            clientOrderId: trigKey,
            payload: {
              symbol: pending.symbol,
              side: pending.side,
              positionSide: pending.positionSide,
              intent: pending.intent,
              leverage: pending.leverage,
              type: execType,
              quantity: pending.quantity,
              limitPrice: lim,
              triggerPrice: trig,
              stopLoss: pending.stopLoss,
              takeProfit: pending.takeProfit,
              strategyName: pending.strategyName,
              reason,
            },
          });
        } else if (bracketHolding) {
          const p = priceMap.get(bracketHolding.symbol)!;
          const slHit =
            bracketHolding.stopLoss !== null &&
            (bracketHolding.side === 'LONG'
              ? p <= bracketHolding.stopLoss
              : p >= bracketHolding.stopLoss);
          const trigKey = `brk_${bracketHolding.symbol}_${bracketHolding.side}_${bracketHolding.updatedAt}`;
          firedTriggerKeysRef.current.add(trigKey);
          const intent: OrderIntent =
            bracketHolding.side === 'LONG' ? 'CLOSE_LONG' : 'CLOSE_SHORT';
          const exSide = bracketHolding.side === 'LONG' ? 'SELL' : 'BUY';
          await executeTradeViaServerAndFirestore({
            uid: user.uid,
            account: liveComputed.account,
            holdings: liveComputed.holdings,
            riskSettings,
            journal,
            clientOrderId: trigKey,
            payload: {
              symbol: bracketHolding.symbol,
              side: exSide,
              positionSide: bracketHolding.side,
              intent,
              leverage: bracketHolding.leverage,
              type: 'MARKET',
              quantity: bracketHolding.quantity,
              strategyName: slHit ? 'Stop-Loss Guard' : 'Take-Profit Target',
              reason: slHit
                ? `${bracketHolding.side} Stop-loss triggered @ $${p.toLocaleString()}`
                : `${bracketHolding.side} Take-profit triggered @ $${p.toLocaleString()}`,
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
        const existingPos = workingHoldings.find((h) => h.symbol === ev.symbol && h.side === 'LONG');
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
                positionSide: 'LONG',
                intent: 'OPEN_LONG',
                leverage: 1,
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
              actionTaken = `Executed OPEN_LONG ${qty} ${ev.symbol} @ $${tradeRes.order.filledPrice?.toLocaleString()}`;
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
              positionSide: 'LONG',
              intent: 'CLOSE_LONG',
              leverage: existingPos.leverage,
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
            actionTaken = `Executed CLOSE_LONG ${existingPos.quantity} ${ev.symbol} @ $${tradeRes.order.filledPrice?.toLocaleString()}`;
            workingHoldings = workingHoldings.filter(
              (h) => !(h.symbol === ev.symbol && h.side === 'LONG')
            );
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
    positionSide?: PositionSide;
    intent?: OrderIntent;
    leverage?: number;
    type: OrderType;
    quantity: number;
    limitPrice?: number | null;
    triggerPrice?: number | null;
    ocoTargetPrice?: number | null;
    ocoStopPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    strategyName?: string;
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

  const handleCancelOrder = async (id: string, symbol?: string) => {
    if (!user) return;
    await cancelPendingOrderInFirestore(user.uid, id, symbol);
  };

  const handleRecordAudit = useCallback(
    async (entry: AuditLogEntry) => {
      setServerAuditLogs((prev) => [entry, ...prev.filter((p) => p.id !== entry.id)].slice(0, 120));
      if (user) {
        try {
          await appendAuditLogInFirestore(user.uid, {
            id: entry.id,
            mode: entry.mode,
            eventType: entry.eventType,
            symbol: entry.symbol,
            summary: entry.summary,
            details: entry.details,
          });
        } catch {
          // non-blocking Firestore audit backup
        }
      }
    },
    [user]
  );

  const handleExecuteRealOrder = async (payload: {
    connectionId?: string;
    clientOrderId: string;
    symbol: TradingPair;
    side: 'BUY' | 'SELL';
    positionSide?: PositionSide;
    intent?: OrderIntent;
    leverage?: number;
    type: OrderType;
    quantity: number;
    limitPrice?: number | null;
    triggerPrice?: number | null;
    ocoTargetPrice?: number | null;
    ocoStopPrice?: number | null;
    confirmedRealMoney: boolean;
  }): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await authedFetch('/api/real/orders', {
        method: 'POST',
        body: JSON.stringify({
          ...payload,
          riskSettings,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        error?: string;
        auditEntry?: AuditLogEntry;
      };
      if (data.auditEntry) {
        await handleRecordAudit(data.auditEntry);
      }
      if (!res.ok || !data.success) {
        return { ok: false, error: data.error || 'Real broker order failed.' };
      }
      await refreshConnectionsAndRealState();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Real execution failed.' };
    }
  };

  const handleCancelRealOrder = async (
    orderId: string,
    symbol?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    try {
      const qs = new URLSearchParams();
      if (symbol) qs.set('symbol', symbol);
      const res = await authedFetch(`/api/real/orders/${encodeURIComponent(orderId)}?${qs.toString()}`, {
        method: 'DELETE',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        auditEntry?: AuditLogEntry;
      };
      if (data.auditEntry) {
        await handleRecordAudit(data.auditEntry);
      }
      if (!res.ok || !data.ok) {
        return { ok: false, error: data.error || 'Real order cancellation failed.' };
      }
      await refreshConnectionsAndRealState();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Real order cancellation failed.' };
    }
  };

  const handleReconcileRealOrders = async () => {
    try {
      const res = await authedFetch('/api/real/orders/reconcile', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (res.ok) {
        const data = (await res.json()) as { snapshot?: RealAccountSnapshot };
        setRealSnapshot(data.snapshot || null);
      }
    } catch {
      // non-blocking reconcile
    }
  };

  const handleUpdateBrackets = async (
    symbol: TradingPair,
    stopLoss: number | null,
    takeProfit: number | null,
    side: PositionSide = 'LONG'
  ) => {
    if (!user) return;
    await updateHoldingBracketsInFirestore(user.uid, symbol, stopLoss, takeProfit, side);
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
        accountMode={accountMode}
        realReady={realReady}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeSection={activeSection}
          tickers={tickers}
          dataSource={dataSource}
          feedHealth={feedHealth}
          accountMode={accountMode}
          realReady={realReady}
          onChangeMode={setAccountMode}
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

          {activeSection === 'charts' && (
            <ChartsWorkbenchView
              tickers={tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              theme={riskSettings.theme}
              feedHealth={feedHealth}
              onNavigate={setActiveSection}
            />
          )}

          {activeSection === 'orders' && (
            <OrderManagementView
              accountMode={accountMode}
              onChangeMode={setAccountMode}
              tickers={tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              account={account}
              holdings={holdings}
              demoOrders={orders}
              riskSettings={riskSettings}
              connections={connections}
              realSnapshot={realSnapshot}
              onPlaceDemoOrder={handlePlaceOrder}
              onCancelDemoOrder={handleCancelOrder}
              onExecuteRealOrder={handleExecuteRealOrder}
              onCancelRealOrder={handleCancelRealOrder}
              onReconcileRealOrders={handleReconcileRealOrders}
              onNavigate={setActiveSection}
            />
          )}

          {activeSection === 'predictions' && (
            <AIPredictionsView
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              predictions={predictions}
              onSavePrediction={(pred) => savePredictionInFirestore(user.uid, pred)}
              account={account}
              holdings={holdings}
              journal={journal}
              theme={riskSettings.theme}
            />
          )}

          {activeSection === 'accuracy' && (
            <PredictionAccuracyView
              predictions={predictions}
              onFinalizeEvaluated={async (evaluated) => {
                for (const item of evaluated) {
                  await finalizePredictionOutcomeInFirestore(user.uid, item);
                }
              }}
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

          {activeSection === 'signals' && (
            <AISignalsView
              signals={aiSignals}
              account={account}
              holdings={holdings}
              riskSettings={riskSettings}
              onSaveSignals={async (sigs) => {
                for (const s of sigs) {
                  await saveAISignalInFirestore(user.uid, s);
                }
              }}
              onUpdateSignalExecution={(signalId, status, orderId) =>
                updateSignalExecutionInFirestore(user.uid, signalId, status, orderId)
              }
              onPlaceOrder={handlePlaceOrder}
            />
          )}

          {activeSection === 'sentiment' && <MarketSentimentView />}

          {activeSection === 'anomalies' && (
            <AnomalyScannerView
              onSelectSymbolAndNavigate={(sym, sec) => {
                setSelectedSymbol(sym);
                setActiveSection(sec);
              }}
            />
          )}

          {activeSection === 'optimizer' && (
            <StrategyOptimizerView
              experiments={strategyExperiments}
              onSaveExperiment={(exp) => saveStrategyExperimentInFirestore(user.uid, exp)}
              onSaveStrategy={handleSaveStrategy}
            />
          )}

          {activeSection === 'montecarlo' && (
            <MonteCarloView
              account={account}
              holdings={holdings}
              runs={monteCarloRuns}
              onSaveRun={(run) => saveMonteCarloInFirestore(user.uid, run)}
            />
          )}

          {activeSection === 'terminal' && (
            <TradingTerminalView
              accountMode={accountMode}
              feedHealth={feedHealth}
              connections={connections}
              realSnapshot={realSnapshot}
              tickers={tickers}
              selectedSymbol={selectedSymbol}
              onSelectSymbol={setSelectedSymbol}
              account={account}
              holdings={holdings}
              orders={orders}
              riskSettings={riskSettings}
              onPlaceOrder={handlePlaceOrder}
              onExecuteRealOrder={handleExecuteRealOrder}
              onCancelOrder={handleCancelOrder}
              onUpdateBrackets={handleUpdateBrackets}
              onNavigate={setActiveSection}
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
              realSnapshot={realSnapshot}
              orders={orders}
              equityHistory={equityHistory}
              theme={riskSettings.theme}
              onQuickCloseDemo={async ({ symbol, side, quantity: closeQty, isFull }) => {
                await handlePlaceOrder({
                  symbol,
                  side: side === 'LONG' ? 'SELL' : 'BUY',
                  positionSide: side,
                  intent:
                    side === 'LONG'
                      ? isFull
                        ? 'CLOSE_LONG'
                        : 'REDUCE_LONG'
                      : isFull
                        ? 'CLOSE_SHORT'
                        : 'REDUCE_SHORT',
                  type: 'MARKET',
                  quantity: closeQty,
                  reason: isFull ? `Portfolio Close 100% ${side}` : `Portfolio Reduce ${side}`,
                });
              }}
              onUpdateBrackets={handleUpdateBrackets}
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

          {activeSection === 'journal' && (
            <TradeJournalView journal={journal} auditLogs={mergedAuditLogs} />
          )}

          {activeSection === 'connections' && (
            <AccountConnectionsView
              connections={connections}
              vaultConfiguredViaEnv={vaultConfiguredViaEnv}
              postgresActive={postgresActive}
              realSnapshot={realSnapshot}
              auditLogs={mergedAuditLogs}
              onConnectionsChanged={refreshConnectionsAndRealState}
              onRecordAudit={handleRecordAudit}
            />
          )}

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
