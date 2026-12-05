import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { BUILTIN_STRATEGIES } from '../../shared/strategies.ts';
import type {
  AccountState,
  AIChatMessage,
  AISignalRecord,
  AppNotification,
  AuditLogEntry,
  BacktestResult,
  BotConfig,
  BotLogEntry,
  EquityPoint,
  Holding,
  MonteCarloResult,
  OrderIntent,
  OrderRecord,
  OrderType,
  PositionSide,
  PriceAlert,
  PricePredictionRecord,
  RiskSettings,
  StrategyConfig,
  StrategyExperimentResult,
  TradeJournalEntry,
  TradingPair,
} from '../../shared/types.ts';
import type { ComputedOrderExecution } from '../../server/orderValidator.ts';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';

export const RECOMMENDED_RISK_DEFAULTS: Pick<
  RiskSettings,
  | 'maxRiskPerTradePct'
  | 'maxDailyLossPct'
  | 'maxDrawdownPct'
  | 'maxPositionExposurePct'
  | 'maxSimultaneousPositions'
  | 'maxLeverage'
  | 'defaultFeePct'
  | 'defaultSlippagePct'
> = {
  maxRiskPerTradePct: 1.0,
  maxDailyLossPct: 3.0,
  maxDrawdownPct: 10.0,
  maxPositionExposurePct: 20.0,
  maxSimultaneousPositions: 5,
  maxLeverage: 5,
  defaultFeePct: 0.1,
  defaultSlippagePct: 0.05,
};

export const DEFAULT_RISK_SETTINGS: RiskSettings = {
  ...RECOMMENDED_RISK_DEFAULTS,
  theme: 'dark',
  traderName: 'Alex Mercer',
  priceAlertsEnabled: true,
};

export const DEFAULT_BOT_CONFIG: BotConfig = {
  status: 'STOPPED',
  strategyId: 'strat_ema_cross',
  strategyName: 'EMA 20/50 Crossover',
  pairs: ['BTC/USDT', 'ETH/USDT'],
  intervalSec: 30,
  maxPositionPct: 10,
  stopLossPct: 2.0,
  takeProfitPct: 4.5,
  totalTrades: 0,
  botPnl: 0,
  startedAt: null,
  lastTickAt: null,
};

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function holdingDocId(symbol: TradingPair, side: PositionSide = 'LONG'): string {
  const base = symbol.replace('/', '_');
  return side === 'SHORT' ? `${base}__SHORT` : base;
}

function toIsoString(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
}

function toMillis(val: unknown): number {
  if (!val) return Date.now();
  if (typeof val === 'string') {
    const ms = Date.parse(val);
    return Number.isFinite(ms) ? ms : Date.now();
  }
  if (typeof val === 'object' && val !== null && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().getTime();
  }
  return Date.now();
}

export async function authedFetch(input: string, init: RequestInit = {}): Promise<Response> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in to continue.');
  }
  const token = await user.getIdToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return fetch(input, { ...init, headers });
}

export async function ensureUserAccountInitialized(user: User): Promise<void> {
  const userPath = `users/${user.uid}`;
  const userRef = doc(db, 'users', user.uid);

  let snap;
  try {
    snap = await getDoc(userRef);
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  const today = new Date().toISOString().slice(0, 10);
  const resolvedName = (user.displayName || user.email?.split('@')[0] || 'Quant Trader').slice(0, 80);

  if (!snap.exists()) {
    const initialRisk: RiskSettings = {
      ...DEFAULT_RISK_SETTINGS,
      traderName: resolvedName,
    };

    try {
      await setDoc(userRef, {
        uid: user.uid,
        email: (user.email || '').slice(0, 256),
        displayName: resolvedName,
        initialCapital: 100000,
        availableCash: 100000,
        realizedPnl: 0,
        dailyStartEquity: 100000,
        dailyResetDate: today,
        peakEquity: 100000,
        maxDrawdownPct: 0,
        tradingHalted: false,
        haltReason: null,
        theme: 'dark',
        traderName: resolvedName,
        riskSettings: initialRisk,
        botConfig: DEFAULT_BOT_CONFIG,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }

    const eqId = makeId('eq');
    const eqPath = `users/${user.uid}/equity/${eqId}`;
    try {
      await setDoc(doc(db, 'users', user.uid, 'equity', eqId), {
        uid: user.uid,
        timestamp: new Date().toISOString(),
        equity: 100000,
        cash: 100000,
        holdingsValue: 0,
        unrealizedPnl: 0,
        realizedPnl: 0,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, eqPath);
    }

    const notifId = makeId('ntf');
    const notifPath = `users/${user.uid}/notifications/${notifId}`;
    try {
      await setDoc(doc(db, 'users', user.uid, 'notifications', notifId), {
        id: notifId,
        uid: user.uid,
        type: 'SIGNAL',
        title: 'Demo Account Initialized ($100,000)',
        message: 'Welcome to TradeMind AI. Your independent $100,000 virtual paper trading ledger is active.',
        symbol: null,
        severity: 'info',
        isRead: false,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, notifPath);
    }
  } else {
    // Sync latest email/displayName if missing
    const data = snap.data() as Record<string, unknown>;
    if ((user.email && data.email !== user.email) || (user.displayName && data.displayName !== user.displayName)) {
      try {
        await updateDoc(userRef, {
          email: (user.email || (data.email as string) || '').slice(0, 256),
          displayName: (user.displayName || (data.displayName as string) || resolvedName).slice(0, 80),
          updatedAt: serverTimestamp(),
        });
      } catch {
        // non-blocking profile metadata sync
      }
    }
  }
}

export interface UserFirestoreCallbacks {
  onAccount: (
    account: AccountState,
    riskSettings: RiskSettings,
    botConfig: BotConfig
  ) => void;
  onHoldings: (holdings: Holding[]) => void;
  onOrders: (orders: OrderRecord[]) => void;
  onJournal: (journal: TradeJournalEntry[]) => void;
  onEquity: (points: EquityPoint[]) => void;
  onCustomStrategies: (strategies: StrategyConfig[]) => void;
  onBacktests: (runs: BacktestResult[]) => void;
  onNotifications: (notifications: AppNotification[]) => void;
  onAlerts: (alerts: PriceAlert[]) => void;
  onBotLogs: (logs: BotLogEntry[]) => void;
  onAIMessages: (messages: AIChatMessage[]) => void;
  onPredictions: (predictions: PricePredictionRecord[]) => void;
  onSignals: (signals: AISignalRecord[]) => void;
  onStrategyExperiments: (experiments: StrategyExperimentResult[]) => void;
  onMonteCarloRuns: (runs: MonteCarloResult[]) => void;
  onAuditLogs?: (logs: AuditLogEntry[]) => void;
}

export function subscribeUserTradingState(
  uid: string,
  cb: UserFirestoreCallbacks
): () => void {
  const unsubs: Unsubscribe[] = [];

  // 1. User account document
  const userPath = `users/${uid}`;
  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (!snap.exists()) return;
        const d = snap.data() as Record<string, unknown>;
        const rs: RiskSettings = {
          ...DEFAULT_RISK_SETTINGS,
          ...((d.riskSettings as Partial<RiskSettings>) || {}),
        };
        const bc = (d.botConfig as BotConfig) || DEFAULT_BOT_CONFIG;
        const availCash = Number(d.availableCash ?? 100000);
        const account: AccountState = {
          initialCapital: Number(d.initialCapital ?? 100000),
          availableCash: availCash,
          holdingsValue: 0,
          totalEquity: availCash,
          unrealizedPnl: 0,
          realizedPnl: Number(d.realizedPnl ?? 0),
          todaysPnl: 0,
          totalReturnPct: 0,
          winRatePct: 0,
          activePositionsCount: 0,
          maxDrawdownPct: Number(d.maxDrawdownPct ?? 0),
          currentDrawdownPct: 0,
          dailyPnlPct: 0,
          dailyStartEquity: Number(d.dailyStartEquity ?? 100000),
          peakEquity: Number(d.peakEquity ?? 100000),
          tradingHalted: Boolean(d.tradingHalted),
          haltReason: (d.haltReason as string | null) ?? null,
          usedMargin: 0,
          freeMargin: availCash,
          longExposureUsd: 0,
          shortExposureUsd: 0,
          totalFundingPaid: 0,
          updatedAt: toIsoString(d.updatedAt),
        };
        cb.onAccount(account, rs, bc);
      },
      (err) => handleFirestoreError(err, OperationType.GET, userPath)
    )
  );

  // 2. Holdings
  const holdingsPath = `users/${uid}/holdings`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'holdings'), where('uid', '==', uid), limit(50)),
      (snap) => {
        const list: Holding[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          const side: PositionSide =
            d.side === 'SHORT' || docSnap.id.endsWith('__SHORT') ? 'SHORT' : 'LONG';
          const updatedAt = toIsoString(d.updatedAt);
          const costBasis = Number(d.costBasis);
          const leverage = d.leverage !== undefined && d.leverage !== null ? Number(d.leverage) : 1;
          const marginUsed = d.marginUsed !== undefined && d.marginUsed !== null ? Number(d.marginUsed) : costBasis;
          return {
            symbol: d.symbol as TradingPair,
            side,
            quantity: Number(d.quantity),
            avgEntryPrice: Number(d.avgEntryPrice),
            costBasis,
            leverage,
            marginUsed,
            liquidationPrice:
              d.liquidationPrice !== undefined && d.liquidationPrice !== null
                ? Number(d.liquidationPrice)
                : null,
            realizedPnl: d.realizedPnl !== undefined && d.realizedPnl !== null ? Number(d.realizedPnl) : 0,
            accumulatedFunding:
              d.accumulatedFunding !== undefined && d.accumulatedFunding !== null
                ? Number(d.accumulatedFunding)
                : 0,
            currentPrice: Number(d.avgEntryPrice),
            marketValue: costBasis,
            unrealizedPnl: 0,
            unrealizedPnlPct: 0,
            allocationPct: 0,
            stopLoss: d.stopLoss !== undefined && d.stopLoss !== null ? Number(d.stopLoss) : null,
            takeProfit: d.takeProfit !== undefined && d.takeProfit !== null ? Number(d.takeProfit) : null,
            openedAt: d.openedAt ? String(d.openedAt) : updatedAt,
            lastFundingAt: d.lastFundingAt ? String(d.lastFundingAt) : updatedAt,
            status: d.status === 'LIQUIDATED' ? 'LIQUIDATED' : 'OPEN',
            updatedAt,
          };
        });
        cb.onHoldings(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, holdingsPath)
    )
  );

  // 3. Orders
  const ordersPath = `users/${uid}/orders`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'orders'), where('uid', '==', uid), limit(250)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            const side = d.side as 'BUY' | 'SELL';
            const positionSide: PositionSide =
              d.positionSide === 'SHORT' ? 'SHORT' : 'LONG';
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                symbol: d.symbol as TradingPair,
                side,
                positionSide,
                intent: d.intent ? (String(d.intent) as OrderIntent) : undefined,
                leverage: d.leverage !== undefined && d.leverage !== null ? Number(d.leverage) : 1,
                marginImpact: d.marginImpact !== undefined && d.marginImpact !== null ? Number(d.marginImpact) : 0,
                fundingCost: d.fundingCost !== undefined && d.fundingCost !== null ? Number(d.fundingCost) : 0,
                type: (d.type as OrderType) || 'MARKET',
                status: d.status as OrderRecord['status'],
                quantity: Number(d.quantity),
                requestedPrice: Number(d.requestedPrice),
                limitPrice: d.limitPrice !== undefined && d.limitPrice !== null ? Number(d.limitPrice) : null,
                triggerPrice: d.triggerPrice !== undefined && d.triggerPrice !== null ? Number(d.triggerPrice) : null,
                ocoTargetPrice: d.ocoTargetPrice !== undefined && d.ocoTargetPrice !== null ? Number(d.ocoTargetPrice) : null,
                ocoStopPrice: d.ocoStopPrice !== undefined && d.ocoStopPrice !== null ? Number(d.ocoStopPrice) : null,
                accountMode: d.accountMode === 'REAL' ? 'REAL' : 'DEMO',
                filledPrice: d.filledPrice !== undefined && d.filledPrice !== null ? Number(d.filledPrice) : null,
                fee: Number(d.fee ?? 0),
                slippageCost: Number(d.slippageCost ?? 0),
                stopLoss: d.stopLoss !== undefined && d.stopLoss !== null ? Number(d.stopLoss) : null,
                takeProfit: d.takeProfit !== undefined && d.takeProfit !== null ? Number(d.takeProfit) : null,
                strategyName: String(d.strategyName || 'Manual Discretionary'),
                reason: String(d.reason || ''),
                rejectionReason: (d.rejectionReason as string | null) ?? null,
                createdAt: toIsoString(d.createdAt),
                filledAt: d.filledAt ? String(d.filledAt) : null,
              } satisfies OrderRecord,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 200)
          .map((x) => x.item);
        cb.onOrders(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, ordersPath)
    )
  );

  // 4. Trade Journal
  const journalPath = `users/${uid}/journal`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'journal'), where('uid', '==', uid), limit(300)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            const side = d.side as 'BUY' | 'SELL';
            const positionSide: PositionSide =
              d.positionSide === 'SHORT' ? 'SHORT' : 'LONG';
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                symbol: d.symbol as TradingPair,
                side,
                positionSide,
                intent: d.intent ? (String(d.intent) as OrderIntent) : undefined,
                leverage: d.leverage !== undefined && d.leverage !== null ? Number(d.leverage) : 1,
                fundingCost: d.fundingCost !== undefined && d.fundingCost !== null ? Number(d.fundingCost) : 0,
                entryPrice: Number(d.entryPrice),
                exitPrice: d.exitPrice !== undefined && d.exitPrice !== null ? Number(d.exitPrice) : null,
                quantity: Number(d.quantity),
                fees: Number(d.fees ?? 0),
                realizedPnl: Number(d.realizedPnl ?? 0),
                entryDate: String(d.entryDate),
                exitDate: d.exitDate ? String(d.exitDate) : null,
                strategy: String(d.strategy || 'Manual'),
                entryReason: String(d.entryReason || ''),
                exitReason: d.exitReason ? String(d.exitReason) : null,
                status: d.status as 'OPEN' | 'CLOSED',
              } satisfies TradeJournalEntry,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 250)
          .map((x) => x.item);
        cb.onJournal(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, journalPath)
    )
  );

  // 5. Equity History
  const equityPath = `users/${uid}/equity`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'equity'), where('uid', '==', uid), limit(450)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt ?? d.timestamp),
              item: {
                timestamp: String(d.timestamp),
                equity: Number(d.equity),
                cash: Number(d.cash),
                holdingsValue: Number(d.holdingsValue),
                unrealizedPnl: Number(d.unrealizedPnl),
                realizedPnl: Number(d.realizedPnl),
              } satisfies EquityPoint,
            };
          })
          .sort((a, b) => a._ts - b._ts)
          .slice(-400)
          .map((x) => x.item);
        cb.onEquity(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, equityPath)
    )
  );

  // 6. Custom Strategies (merged with BUILTIN_STRATEGIES in App)
  const strategiesPath = `users/${uid}/strategies`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'strategies'), where('uid', '==', uid), limit(60)),
      (snap) => {
        const custom = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                name: String(d.name),
                type: d.type as StrategyConfig['type'],
                description: String(d.description),
                symbol: d.symbol as TradingPair,
                timeframe: d.timeframe as StrategyConfig['timeframe'],
                params: (d.params as Record<string, number>) || {},
                entryRuleSummary: String(d.entryRuleSummary),
                exitRuleSummary: String(d.exitRuleSummary),
                stopLossPct: Number(d.stopLossPct),
                takeProfitPct: Number(d.takeProfitPct),
                positionSizePct: Number(d.positionSizePct),
                isBuiltin: false,
                createdAt: toIsoString(d.createdAt),
              } satisfies StrategyConfig,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .map((x) => x.item);
        cb.onCustomStrategies([...BUILTIN_STRATEGIES, ...custom]);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, strategiesPath)
    )
  );

  // 7. Backtests
  const backtestsPath = `users/${uid}/backtests`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'backtests'), where('uid', '==', uid), limit(30)),
      (snap) => {
        const runs = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                symbol: d.symbol as TradingPair,
                timeframe: d.timeframe as BacktestResult['timeframe'],
                strategyId: String(d.strategyId),
                strategyName: String(d.strategyName),
                startDate: String(d.startDate),
                endDate: String(d.endDate),
                initialCapital: Number(d.initialCapital),
                feePct: Number(d.feePct),
                slippagePct: Number(d.slippagePct),
                totalReturnPct: Number(d.totalReturnPct),
                netProfit: Number(d.netProfit),
                winRatePct: Number(d.winRatePct),
                numTrades: Number(d.numTrades),
                maxDrawdownPct: Number(d.maxDrawdownPct),
                profitFactor: Number(d.profitFactor),
                sharpeRatio: Number(d.sharpeRatio),
                avgWinningTrade: Number(d.avgWinningTrade),
                avgLosingTrade: Number(d.avgLosingTrade),
                dataSource: d.dataSource as BacktestResult['dataSource'],
                equityCurve: (d.equityCurve as BacktestResult['equityCurve']) || [],
                trades: (d.trades as BacktestResult['trades']) || [],
                createdAt: toIsoString(d.createdAt),
              } satisfies BacktestResult,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 25)
          .map((x) => x.item);
        cb.onBacktests(runs);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, backtestsPath)
    )
  );

  // 8. Notifications
  const notifPath = `users/${uid}/notifications`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'notifications'), where('uid', '==', uid), limit(80)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                type: d.type as AppNotification['type'],
                title: String(d.title),
                message: String(d.message),
                symbol: (d.symbol as string | null) ?? null,
                severity: d.severity as AppNotification['severity'],
                isRead: Boolean(d.isRead),
                createdAt: toIsoString(d.createdAt),
              } satisfies AppNotification,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 60)
          .map((x) => x.item);
        cb.onNotifications(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, notifPath)
    )
  );

  // 9. Price Alerts
  const alertsPath = `users/${uid}/alerts`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'alerts'), where('uid', '==', uid), limit(60)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                symbol: d.symbol as TradingPair,
                condition: d.condition as 'ABOVE' | 'BELOW',
                targetPrice: Number(d.targetPrice),
                triggered: Boolean(d.triggered),
                createdAt: toIsoString(d.createdAt),
              } satisfies PriceAlert,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 50)
          .map((x) => x.item);
        cb.onAlerts(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, alertsPath)
    )
  );

  // 10. Bot Logs
  const botLogsPath = `users/${uid}/bot_logs`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'bot_logs'), where('uid', '==', uid), limit(120)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt ?? d.timestamp),
              item: {
                id: String(d.id),
                timestamp: String(d.timestamp),
                symbol: d.symbol as TradingPair,
                signal: d.signal as 'BUY' | 'SELL' | 'HOLD',
                price: Number(d.price),
                reason: String(d.reason),
                actionTaken: String(d.actionTaken),
                orderId: (d.orderId as string | null) ?? null,
              } satisfies BotLogEntry,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 100)
          .map((x) => x.item);
        cb.onBotLogs(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, botLogsPath)
    )
  );

  // 11. AI Messages
  const aiMsgPath = `users/${uid}/ai_messages`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'ai_messages'), where('uid', '==', uid), limit(80)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                role: d.role as 'user' | 'assistant',
                content: String(d.content),
                symbol: (d.symbol as string | null) ?? null,
                createdAt: toIsoString(d.createdAt),
              } satisfies AIChatMessage,
            };
          })
          .sort((a, b) => a._ts - b._ts)
          .slice(-60)
          .map((x) => x.item);
        cb.onAIMessages(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, aiMsgPath)
    )
  );

  // 12. ML Predictions (Immutable Audit Ledger)
  const predsPath = `users/${uid}/predictions`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'predictions'), where('uid', '==', uid), limit(150)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt ?? d.forecastTimestamp),
              item: {
                id: String(d.id),
                uid: String(d.uid),
                symbol: d.symbol as TradingPair,
                horizon: d.horizon as PricePredictionRecord['horizon'],
                horizonSeconds: Number(d.horizonSeconds),
                modelId: d.modelId as PricePredictionRecord['modelId'],
                modelVersion: String(d.modelVersion),
                seed: Number(d.seed),
                dataSource: d.dataSource as PricePredictionRecord['dataSource'],
                marketRegime: d.marketRegime as PricePredictionRecord['marketRegime'],
                currentPrice: Number(d.currentPrice),
                forecastPrice: Number(d.forecastPrice),
                forecastLow: Number(d.forecastLow),
                forecastHigh: Number(d.forecastHigh),
                expectedChangePct: Number(d.expectedChangePct),
                bullishProb: Number(d.bullishProb),
                bearishProb: Number(d.bearishProb),
                neutralProb: Number(d.neutralProb),
                modelUncertaintyPct: Number(d.modelUncertaintyPct),
                volatilityAnnualizedPct: Number(d.volatilityAnnualizedPct),
                forecastTimestamp: String(d.forecastTimestamp),
                expiresAt: String(d.expiresAt),
                status: d.status as 'PENDING' | 'EVALUATED',
                actualPrice: d.actualPrice !== undefined && d.actualPrice !== null ? Number(d.actualPrice) : null,
                actualChangePct: d.actualChangePct !== undefined && d.actualChangePct !== null ? Number(d.actualChangePct) : null,
                absErrorUsd: d.absErrorUsd !== undefined && d.absErrorUsd !== null ? Number(d.absErrorUsd) : null,
                pctError: d.pctError !== undefined && d.pctError !== null ? Number(d.pctError) : null,
                directionCorrect: typeof d.directionCorrect === 'boolean' ? d.directionCorrect : null,
                withinInterval: typeof d.withinInterval === 'boolean' ? d.withinInterval : null,
                brierScore: d.brierScore !== undefined && d.brierScore !== null ? Number(d.brierScore) : null,
                evaluatedAt: d.evaluatedAt ? String(d.evaluatedAt) : null,
                modelBreakdown: (d.modelBreakdown as PricePredictionRecord['modelBreakdown']) || [],
                forecastPath: (d.forecastPath as PricePredictionRecord['forecastPath']) || [],
              } satisfies PricePredictionRecord,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 120)
          .map((x) => x.item);
        cb.onPredictions(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, predsPath)
    )
  );

  // 13. AI Signals
  const sigPath = `users/${uid}/signals`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'signals'), where('uid', '==', uid), limit(100)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt ?? d.generatedAt),
              item: {
                id: String(d.id),
                uid: String(d.uid),
                symbol: d.symbol as TradingPair,
                horizon: d.horizon as AISignalRecord['horizon'],
                tier: d.tier as AISignalRecord['tier'],
                direction: d.direction as AISignalRecord['direction'],
                opportunityType: d.opportunityType
                  ? (String(d.opportunityType) as AISignalRecord['opportunityType'])
                  : d.direction === 'BUY'
                    ? 'LONG_OPPORTUNITY'
                    : d.direction === 'SELL'
                      ? 'SHORT_OPPORTUNITY'
                      : 'WAIT_NEUTRAL',
                currentPrice: Number(d.currentPrice),
                forecastRangeLow: Number(d.forecastRangeLow),
                forecastRangeHigh: Number(d.forecastRangeHigh),
                expectedChangePct: Number(d.expectedChangePct),
                entryZoneLow: d.entryZoneLow !== undefined && d.entryZoneLow !== null ? Number(d.entryZoneLow) : undefined,
                entryZoneHigh: d.entryZoneHigh !== undefined && d.entryZoneHigh !== null ? Number(d.entryZoneHigh) : undefined,
                invalidationPrice: d.invalidationPrice !== undefined && d.invalidationPrice !== null ? Number(d.invalidationPrice) : undefined,
                stopLossPrice: Number(d.stopLossPrice),
                takeProfit1Price: Number(d.takeProfit1Price),
                takeProfit2Price: Number(d.takeProfit2Price),
                riskRewardRatio: Number(d.riskRewardRatio),
                riskLevel: d.riskLevel as AISignalRecord['riskLevel'],
                calibratedConfidencePct: Number(d.calibratedConfidencePct),
                modelVersion: String(d.modelVersion),
                supportingEvidence: (d.supportingEvidence as string[]) || [],
                conflictingEvidence: (d.conflictingEvidence as string[]) || [],
                technicalScore: Number(d.technicalScore),
                mlBullishProb: Number(d.mlBullishProb),
                sentimentScore: Number(d.sentimentScore),
                trendDirection: d.trendDirection ? String(d.trendDirection) : undefined,
                momentumSummary: d.momentumSummary ? String(d.momentumSummary) : undefined,
                volumeConfirmation: d.volumeConfirmation ? String(d.volumeConfirmation) : undefined,
                volatilitySummary: d.volatilitySummary ? String(d.volatilitySummary) : undefined,
                uncertaintyPct: d.uncertaintyPct !== undefined && d.uncertaintyPct !== null ? Number(d.uncertaintyPct) : undefined,
                supportLevel: d.supportLevel !== undefined && d.supportLevel !== null ? Number(d.supportLevel) : undefined,
                resistanceLevel: d.resistanceLevel !== undefined && d.resistanceLevel !== null ? Number(d.resistanceLevel) : undefined,
                expiresAt: d.expiresAt ? String(d.expiresAt) : undefined,
                paperExecutionStatus: d.paperExecutionStatus as AISignalRecord['paperExecutionStatus'],
                executedOrderId: d.executedOrderId ? String(d.executedOrderId) : null,
                generatedAt: String(d.generatedAt),
              } satisfies AISignalRecord,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 80)
          .map((x) => x.item);
        cb.onSignals(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, sigPath)
    )
  );

  // 14. Strategy Experiments
  const expPath = `users/${uid}/strategy_experiments`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'strategy_experiments'), where('uid', '==', uid), limit(30)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                uid: String(d.uid),
                symbol: d.symbol as TradingPair,
                timeframe: d.timeframe as StrategyExperimentResult['timeframe'],
                strategyType: d.strategyType as StrategyExperimentResult['strategyType'],
                objective: d.objective as StrategyExperimentResult['objective'],
                trainSplitPct: Number(d.trainSplitPct),
                walkForwardFolds: Number(d.walkForwardFolds),
                feePct: Number(d.feePct),
                slippagePct: Number(d.slippagePct),
                candidatesEvaluated: Number(d.candidatesEvaluated),
                dataSource: d.dataSource as StrategyExperimentResult['dataSource'],
                bestCandidate: d.bestCandidate as StrategyExperimentResult['bestCandidate'],
                topCandidates: (d.topCandidates as StrategyExperimentResult['topCandidates']) || [],
                overfittingWarning: d.overfittingWarning ? String(d.overfittingWarning) : null,
                createdAt: toIsoString(d.createdAt),
              } satisfies StrategyExperimentResult,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 20)
          .map((x) => x.item);
        cb.onStrategyExperiments(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, expPath)
    )
  );

  // 15. Monte Carlo Runs
  const mcPath = `users/${uid}/monte_carlo_runs`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'monte_carlo_runs'), where('uid', '==', uid), limit(30)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            const encoded = (d.samplePathsEncoded as Array<{ points: number[] }>) || [];
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                uid: String(d.uid),
                symbol: d.symbol as MonteCarloResult['symbol'],
                startingCapital: Number(d.startingCapital),
                numSimulations: Number(d.numSimulations),
                horizonDays: Number(d.horizonDays),
                seed: Number(d.seed),
                annualizedDriftPct: Number(d.annualizedDriftPct),
                annualizedVolPct: Number(d.annualizedVolPct),
                medianFinalValue: Number(d.medianFinalValue),
                meanFinalValue: Number(d.meanFinalValue),
                p5FinalValue: Number(d.p5FinalValue),
                p25FinalValue: Number(d.p25FinalValue),
                p75FinalValue: Number(d.p75FinalValue),
                p95FinalValue: Number(d.p95FinalValue),
                medianMaxDrawdownPct: Number(d.medianMaxDrawdownPct),
                p95MaxDrawdownPct: Number(d.p95MaxDrawdownPct),
                probabilityOfLossPct: Number(d.probabilityOfLossPct),
                expectedShortfall95Usd: Number(d.expectedShortfall95Usd),
                samplePaths: encoded.map((e) => e.points || []),
                returnHistogram: (d.returnHistogram as MonteCarloResult['returnHistogram']) || [],
                disclaimer: String(d.disclaimer),
                createdAt: toIsoString(d.createdAt),
              } satisfies MonteCarloResult,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 20)
          .map((x) => x.item);
        cb.onMonteCarloRuns(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, mcPath)
    )
  );

  // 16. Immutable Audit Logs
  const auditPath = `users/${uid}/audit_logs`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'audit_logs'), where('uid', '==', uid), limit(120)),
      (snap) => {
        const list = snap.docs
          .map((docSnap) => {
            const d = docSnap.data() as Record<string, unknown>;
            return {
              _ts: toMillis(d.createdAt),
              item: {
                id: String(d.id),
                uid: String(d.uid),
                mode: d.mode === 'REAL' ? 'REAL' : 'DEMO',
                eventType: String(d.eventType) as AuditLogEntry['eventType'],
                symbol: d.symbol ? String(d.symbol) : null,
                summary: String(d.summary || ''),
                details: String(d.details || ''),
                createdAt: toIsoString(d.createdAt),
              } satisfies AuditLogEntry,
            };
          })
          .sort((a, b) => b._ts - a._ts)
          .slice(0, 100)
          .map((x) => x.item);
        cb.onAuditLogs?.(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, auditPath)
    )
  );

  return () => {
    for (const unsub of unsubs) unsub();
  };
}

// ---------------------------------------------------------------------------
// Order Execution (Server Validation + Atomic Firestore Transaction)
// ---------------------------------------------------------------------------
export async function executeTradeViaServerAndFirestore(params: {
  uid: string;
  account: AccountState;
  holdings: Holding[];
  riskSettings: RiskSettings;
  journal: TradeJournalEntry[];
  payload: {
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
    isLiquidation?: boolean;
  };
  existingPendingOrderId?: string;
  clientOrderId?: string;
}): Promise<{
  success: boolean;
  error?: string;
  order?: OrderRecord;
  realizedPnlDelta?: number;
}> {
  const clientOrderId = params.clientOrderId || makeId('cli');

  const res = await authedFetch('/api/orders/execute', {
    method: 'POST',
    body: JSON.stringify({
      clientOrderId,
      symbol: params.payload.symbol,
      side: params.payload.side,
      positionSide: params.payload.positionSide,
      intent: params.payload.intent,
      leverage: params.payload.leverage,
      type: params.payload.type,
      quantity: params.payload.quantity,
      limitPrice: params.payload.limitPrice ?? null,
      triggerPrice: params.payload.triggerPrice ?? null,
      ocoTargetPrice: params.payload.ocoTargetPrice ?? null,
      ocoStopPrice: params.payload.ocoStopPrice ?? null,
      stopLoss: params.payload.stopLoss ?? null,
      takeProfit: params.payload.takeProfit ?? null,
      strategyName: params.payload.strategyName || 'Manual Discretionary',
      reason: params.payload.reason || `${params.payload.type} ${params.payload.intent || params.payload.side} order`,
      isLiquidation: Boolean(params.payload.isLiquidation),
      accountSnapshot: {
        availableCash: params.account.availableCash,
        realizedPnl: params.account.realizedPnl,
        dailyStartEquity: params.account.dailyStartEquity,
        peakEquity: params.account.peakEquity,
        maxDrawdownPct: params.account.maxDrawdownPct,
        tradingHalted: params.account.tradingHalted,
        haltReason: params.account.haltReason,
        totalFundingPaid: params.account.totalFundingPaid || 0,
      },
      holdings: params.holdings.map((h) => ({
        symbol: h.symbol,
        side: h.side || 'LONG',
        quantity: h.quantity,
        avgEntryPrice: h.avgEntryPrice,
        costBasis: h.costBasis,
        leverage: h.leverage || 1,
        marginUsed: h.marginUsed,
        liquidationPrice: h.liquidationPrice ?? null,
        realizedPnl: h.realizedPnl || 0,
        accumulatedFunding: h.accumulatedFunding || 0,
        stopLoss: h.stopLoss,
        takeProfit: h.takeProfit,
        openedAt: h.openedAt,
        lastFundingAt: h.lastFundingAt,
        status: h.status || 'OPEN',
      })),
      riskSettings: params.riskSettings,
    }),
  });

  const data = (await res.json()) as {
    success?: boolean;
    error?: string;
    execution?: ComputedOrderExecution;
  };

  if (!res.ok || !data.success || !data.execution) {
    return {
      success: false,
      error: data.error || 'Order validation rejected.',
    };
  }

  const exec = data.execution;
  const userRef = doc(db, 'users', params.uid);
  const today = new Date().toISOString().slice(0, 10);

  // Identify open journal entries matching both symbol and positionSide when settling a close
  const matchingOpenEntries =
    exec.journalMutation?.action === 'SETTLE_CLOSE'
      ? params.journal
          .filter(
            (j) =>
              j.symbol === exec.order.symbol &&
              (j.positionSide || 'LONG') === exec.journalMutation!.positionSide &&
              j.status === 'OPEN'
          )
          .sort((a, b) => a.entryDate.localeCompare(b.entryDate))
      : [];

  let realizedDelta = 0;

  try {
    await runTransaction(db, async (tx) => {
      // 1. All reads MUST happen before writes
      const userSnap = await tx.get(userRef);
      if (!userSnap.exists()) {
        throw new Error('User account record does not exist.');
      }

      const openJournalSnaps = [];
      for (const entry of matchingOpenEntries) {
        const jRef = doc(db, 'users', params.uid, 'journal', entry.id);
        const jSnap = await tx.get(jRef);
        if (jSnap.exists() && jSnap.data().status === 'OPEN') {
          openJournalSnaps.push({ ref: jRef, data: jSnap.data() as Record<string, unknown> });
        }
      }

      // 2. Write or update Order document
      if (params.existingPendingOrderId) {
        const pendingRef = doc(db, 'users', params.uid, 'orders', params.existingPendingOrderId);
        tx.update(pendingRef, {
          status: exec.order.status,
          filledPrice: exec.order.filledPrice,
          fee: exec.order.fee,
          slippageCost: exec.order.slippageCost,
          marginImpact: exec.order.marginImpact ?? 0,
          fundingCost: exec.order.fundingCost ?? 0,
          rejectionReason: exec.order.rejectionReason,
          filledAt: exec.order.filledAt,
        });
      } else {
        const orderRef = doc(db, 'users', params.uid, 'orders', exec.order.id);
        tx.set(orderRef, {
          id: exec.order.id,
          uid: params.uid,
          clientOrderId,
          symbol: exec.order.symbol,
          side: exec.order.side,
          positionSide: exec.order.positionSide ?? 'LONG',
          intent: exec.order.intent ?? null,
          leverage: exec.order.leverage ?? 1,
          marginImpact: exec.order.marginImpact ?? 0,
          fundingCost: exec.order.fundingCost ?? 0,
          type: exec.order.type,
          status: exec.order.status,
          quantity: exec.order.quantity,
          requestedPrice: exec.order.requestedPrice,
          limitPrice: exec.order.limitPrice,
          triggerPrice: exec.order.triggerPrice ?? null,
          ocoTargetPrice: exec.order.ocoTargetPrice ?? null,
          ocoStopPrice: exec.order.ocoStopPrice ?? null,
          accountMode: 'DEMO',
          filledPrice: exec.order.filledPrice,
          fee: exec.order.fee,
          slippageCost: exec.order.slippageCost,
          stopLoss: exec.order.stopLoss,
          takeProfit: exec.order.takeProfit,
          strategyName: exec.order.strategyName.slice(0, 120),
          reason: exec.order.reason.slice(0, 400),
          rejectionReason: exec.order.rejectionReason,
          createdAt: serverTimestamp(),
          filledAt: exec.order.filledAt,
        });
      }

      // 3. Update User Account balance / P&L / drawdown state (matches Branch 1 of firestore.rules)
      tx.update(userRef, {
        availableCash: exec.nextAccountFields.availableCash,
        realizedPnl: exec.nextAccountFields.realizedPnl,
        dailyStartEquity: params.account.dailyStartEquity,
        dailyResetDate: today,
        peakEquity: exec.nextAccountFields.peakEquity,
        maxDrawdownPct: exec.nextAccountFields.maxDrawdownPct,
        tradingHalted: exec.nextAccountFields.tradingHalted,
        haltReason: exec.nextAccountFields.haltReason,
        updatedAt: serverTimestamp(),
      });

      // 4. Holding mutation (segregated by symbol + positionSide)
      if (exec.holdingMutation) {
        const hRef = doc(
          db,
          'users',
          params.uid,
          'holdings',
          holdingDocId(exec.holdingMutation.symbol, exec.holdingMutation.side)
        );
        if (exec.holdingMutation.action === 'DELETE') {
          tx.delete(hRef);
        } else {
          tx.set(hRef, {
            uid: params.uid,
            symbol: exec.holdingMutation.symbol,
            side: exec.holdingMutation.side,
            quantity: exec.holdingMutation.quantity,
            avgEntryPrice: exec.holdingMutation.avgEntryPrice,
            costBasis: exec.holdingMutation.costBasis,
            leverage: exec.holdingMutation.leverage,
            marginUsed: exec.holdingMutation.marginUsed,
            liquidationPrice: exec.holdingMutation.liquidationPrice,
            realizedPnl: exec.holdingMutation.realizedPnl,
            accumulatedFunding: exec.holdingMutation.accumulatedFunding,
            stopLoss: exec.holdingMutation.stopLoss,
            takeProfit: exec.holdingMutation.takeProfit,
            openedAt: exec.holdingMutation.openedAt,
            lastFundingAt: exec.holdingMutation.lastFundingAt,
            status: exec.holdingMutation.status,
            updatedAt: serverTimestamp(),
          });
        }
      }

      // 5. Journal mutation
      if (exec.journalMutation?.action === 'CREATE_OPEN') {
        const jm = exec.journalMutation;
        const jRef = doc(db, 'users', params.uid, 'journal', jm.id);
        tx.set(jRef, {
          id: jm.id,
          uid: params.uid,
          symbol: jm.symbol,
          side: jm.side,
          positionSide: jm.positionSide,
          intent: jm.intent,
          leverage: jm.leverage,
          fundingCost: 0,
          entryPrice: jm.entryPrice,
          exitPrice: null,
          quantity: jm.quantity,
          fees: jm.fees,
          realizedPnl: 0,
          entryDate: jm.entryDate,
          exitDate: null,
          strategy: jm.strategy.slice(0, 120),
          entryReason: jm.entryReason.slice(0, 400),
          exitReason: null,
          status: 'OPEN',
          createdAt: serverTimestamp(),
        });
      } else if (exec.journalMutation?.action === 'SETTLE_CLOSE') {
        const jm = exec.journalMutation;
        realizedDelta = jm.realizedPnl;
        let remaining = jm.quantity;
        let coveredByOpen = false;
        const entrySide: 'BUY' | 'SELL' = jm.positionSide === 'SHORT' ? 'SELL' : 'BUY';

        for (const openItem of openJournalSnaps) {
          if (remaining <= 1e-8) break;
          coveredByOpen = true;
          const openQty = Number(openItem.data.quantity);
          const openEntryPrice = Number(openItem.data.entryPrice);
          const openFees = Number(openItem.data.fees || 0);
          const closeQty = Math.min(remaining, openQty);
          const share = jm.quantity > 0 ? closeQty / jm.quantity : 0;
          const exitFeeShare = jm.exitFee * share;
          const fundingShare = jm.fundingCost * share;
          const entryFeeShare = openQty > 0 ? openFees * (closeQty / openQty) : 0;
          const priceDiff =
            jm.positionSide === 'SHORT'
              ? (openEntryPrice - jm.exitPrice) * closeQty
              : (jm.exitPrice - openEntryPrice) * closeQty;
          const slicePnl =
            Math.round((priceDiff - entryFeeShare - exitFeeShare - fundingShare) * 10000) / 10000;

          if (openQty <= remaining + 1e-8) {
            tx.update(openItem.ref, {
              exitPrice: jm.exitPrice,
              fees: Math.round((openFees + exitFeeShare) * 10000) / 10000,
              fundingCost: Math.round(fundingShare * 10000) / 10000,
              realizedPnl: slicePnl,
              exitDate: jm.exitDate,
              exitReason: jm.exitReason.slice(0, 400),
              status: 'CLOSED',
            });
          } else {
            // Partial close: shrink remaining OPEN entry quantity & record a CLOSED journal slice
            const remOpenQty = Math.round((openQty - closeQty) * 100000000) / 100000000;
            const remEntryFees = Math.round((openFees - entryFeeShare) * 10000) / 10000;
            tx.update(openItem.ref, {
              quantity: remOpenQty,
              fees: Math.max(0, remEntryFees),
            });
            const closedId = makeId('trd');
            tx.set(doc(db, 'users', params.uid, 'journal', closedId), {
              id: closedId,
              uid: params.uid,
              symbol: jm.symbol,
              side: entrySide,
              positionSide: jm.positionSide,
              intent: jm.intent,
              leverage: jm.leverage,
              fundingCost: Math.round(fundingShare * 10000) / 10000,
              entryPrice: openEntryPrice,
              exitPrice: jm.exitPrice,
              quantity: closeQty,
              fees: Math.round((entryFeeShare + exitFeeShare) * 10000) / 10000,
              realizedPnl: slicePnl,
              entryDate: String(openItem.data.entryDate || jm.exitDate),
              exitDate: jm.exitDate,
              strategy: String(openItem.data.strategy || jm.strategyName).slice(0, 120),
              entryReason: String(openItem.data.entryReason || 'Position entry').slice(0, 400),
              exitReason: jm.exitReason.slice(0, 400),
              status: 'CLOSED',
              createdAt: serverTimestamp(),
            });
          }
          remaining -= closeQty;
        }

        if (!coveredByOpen) {
          const closedId = makeId('trd');
          tx.set(doc(db, 'users', params.uid, 'journal', closedId), {
            id: closedId,
            uid: params.uid,
            symbol: jm.symbol,
            side: entrySide,
            positionSide: jm.positionSide,
            intent: jm.intent,
            leverage: jm.leverage,
            fundingCost: jm.fundingCost,
            entryPrice: jm.allocatedAvgEntry,
            exitPrice: jm.exitPrice,
            quantity: jm.quantity,
            fees: jm.exitFee,
            realizedPnl: jm.realizedPnl,
            entryDate: jm.exitDate,
            exitDate: jm.exitDate,
            strategy: jm.strategyName.slice(0, 120),
            entryReason: 'Settled position',
            exitReason: jm.exitReason.slice(0, 400),
            status: 'CLOSED',
            createdAt: serverTimestamp(),
          });
        }
      }

      // 6. Equity snapshot
      if (exec.equitySnapshot) {
        const eqId = makeId('eq');
        tx.set(doc(db, 'users', params.uid, 'equity', eqId), {
          uid: params.uid,
          timestamp: exec.equitySnapshot.timestamp,
          equity: exec.equitySnapshot.equity,
          cash: exec.equitySnapshot.cash,
          holdingsValue: exec.equitySnapshot.holdingsValue,
          unrealizedPnl: exec.equitySnapshot.unrealizedPnl,
          realizedPnl: exec.equitySnapshot.realizedPnl,
          createdAt: serverTimestamp(),
        });
      }

      // 7. Notification
      const notifId = makeId('ntf');
      tx.set(doc(db, 'users', params.uid, 'notifications', notifId), {
        id: notifId,
        uid: params.uid,
        type: exec.notification.type,
        title: exec.notification.title.slice(0, 120),
        message: exec.notification.message.slice(0, 500),
        symbol: exec.notification.symbol,
        severity: exec.notification.severity,
        isRead: false,
        createdAt: serverTimestamp(),
      });
      // 8. Immutable DEMO Audit Log Entry
      const auditId = makeId('aud');
      const isFilled = exec.order.status === 'FILLED';
      const eventType = params.payload.isLiquidation
        ? 'POSITION_LIQUIDATED'
        : isFilled
          ? 'ORDER_FILLED'
          : 'ORDER_SUBMITTED';
      tx.set(doc(db, 'users', params.uid, 'audit_logs', auditId), {
        id: auditId,
        uid: params.uid,
        mode: 'DEMO',
        eventType,
        symbol: exec.order.symbol.slice(0, 32),
        summary: `${exec.order.intent || exec.order.side} (${exec.order.positionSide || 'LONG'} ${exec.order.leverage || 1}x) ${exec.order.type} ${exec.order.symbol} -> ${exec.order.status}`.slice(0, 240),
        details: `Qty: ${exec.order.quantity}, Ref/Fill: $${(exec.order.filledPrice ?? exec.order.limitPrice ?? exec.order.triggerPrice ?? exec.order.requestedPrice).toFixed(4)}, Fee: $${exec.order.fee.toFixed(2)}, Funding: $${(exec.order.fundingCost ?? 0).toFixed(2)}, Strategy: ${exec.order.strategyName}`.slice(0, 1000),
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${params.uid}/orders`);
  }

  return {
    success: true,
    order: exec.order,
    realizedPnlDelta: realizedDelta,
  };
}

// ---------------------------------------------------------------------------
// Direct Firestore User Mutations (Strict Rule Compliance)
// ---------------------------------------------------------------------------
export async function appendAuditLogInFirestore(
  uid: string,
  entry: Omit<AuditLogEntry, 'id' | 'uid' | 'createdAt'> & { id?: string }
): Promise<void> {
  const id = (entry.id || makeId('aud')).replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/audit_logs/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'audit_logs', id), {
      id,
      uid,
      mode: entry.mode === 'REAL' ? 'REAL' : 'DEMO',
      eventType: entry.eventType.slice(0, 48),
      symbol: entry.symbol ? entry.symbol.slice(0, 32) : null,
      summary: entry.summary.slice(0, 240),
      details: entry.details.slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function cancelPendingOrderInFirestore(
  uid: string,
  orderId: string,
  symbol?: string
): Promise<void> {
  const path = `users/${uid}/orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'orders', orderId), {
      status: 'CANCELLED',
      rejectionReason: 'Cancelled by trader',
    });
    const auditId = makeId('aud');
    await setDoc(doc(db, 'users', uid, 'audit_logs', auditId), {
      id: auditId,
      uid,
      mode: 'DEMO',
      eventType: 'ORDER_CANCELLED',
      symbol: symbol ? symbol.slice(0, 32) : null,
      summary: `Cancelled DEMO pending order ${orderId}`.slice(0, 240),
      details: `Trader cancelled resting virtual order ${orderId}.`.slice(0, 1000),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateHoldingBracketsInFirestore(
  uid: string,
  symbol: TradingPair,
  stopLoss: number | null,
  takeProfit: number | null,
  side: PositionSide = 'LONG'
): Promise<void> {
  const docId = holdingDocId(symbol, side);
  const path = `users/${uid}/holdings/${docId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'holdings', docId), {
      stopLoss,
      takeProfit,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateRiskSettingsInFirestore(
  uid: string,
  current: RiskSettings,
  patch: Partial<RiskSettings>
): Promise<void> {
  const next: RiskSettings = { ...current, ...patch };
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      theme: next.theme,
      traderName: next.traderName.slice(0, 80),
      riskSettings: next,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function toggleTradingHaltInFirestore(
  uid: string,
  halted: boolean,
  reason?: string
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      tradingHalted: halted,
      haltReason: halted ? (reason || 'Manual risk halt enabled.').slice(0, 500) : null,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateBotConfigInFirestore(
  uid: string,
  nextBotConfig: BotConfig
): Promise<void> {
  const path = `users/${uid}`;
  try {
    await updateDoc(doc(db, 'users', uid), {
      botConfig: {
        status: nextBotConfig.status,
        strategyId: nextBotConfig.strategyId,
        strategyName: nextBotConfig.strategyName,
        pairs: nextBotConfig.pairs.slice(0, 9),
        intervalSec: Math.min(3600, Math.max(10, Number(nextBotConfig.intervalSec) || 30)),
        maxPositionPct: Math.min(100, Math.max(1, Number(nextBotConfig.maxPositionPct) || 10)),
        stopLossPct: Math.min(100, Math.max(0.1, Number(nextBotConfig.stopLossPct) || 2)),
        takeProfitPct: Math.min(500, Math.max(0.1, Number(nextBotConfig.takeProfitPct) || 4.5)),
        totalTrades: Math.max(0, Number(nextBotConfig.totalTrades) || 0),
        botPnl: Number(nextBotConfig.botPnl || 0),
        startedAt: nextBotConfig.startedAt ?? null,
        lastTickAt: nextBotConfig.lastTickAt ?? null,
      },
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function addBotLogInFirestore(
  uid: string,
  entry: Omit<BotLogEntry, 'id'>
): Promise<void> {
  const id = makeId('blog');
  const path = `users/${uid}/bot_logs/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'bot_logs', id), {
      id,
      uid,
      timestamp: entry.timestamp,
      symbol: entry.symbol,
      signal: entry.signal,
      price: entry.price,
      reason: entry.reason.slice(0, 400),
      actionTaken: entry.actionTaken.slice(0, 400),
      orderId: entry.orderId ?? null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function saveCustomStrategyInFirestore(
  uid: string,
  payload: Omit<StrategyConfig, 'id' | 'isBuiltin' | 'createdAt'>
): Promise<void> {
  const id = makeId('strat');
  const path = `users/${uid}/strategies/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'strategies', id), {
      id,
      uid,
      name: payload.name.slice(0, 120),
      type: payload.type,
      description: payload.description.slice(0, 500),
      symbol: payload.symbol,
      timeframe: payload.timeframe,
      params: payload.params || {},
      entryRuleSummary: payload.entryRuleSummary.slice(0, 300),
      exitRuleSummary: payload.exitRuleSummary.slice(0, 300),
      stopLossPct: payload.stopLossPct,
      takeProfitPct: payload.takeProfitPct,
      positionSizePct: payload.positionSizePct,
      isBuiltin: false,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function deleteCustomStrategyInFirestore(uid: string, id: string): Promise<void> {
  const path = `users/${uid}/strategies/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'strategies', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function saveBacktestInFirestore(uid: string, result: BacktestResult): Promise<void> {
  const id = result.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const path = `users/${uid}/backtests/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'backtests', id), {
      id,
      uid,
      symbol: result.symbol,
      timeframe: result.timeframe,
      strategyId: result.strategyId,
      strategyName: result.strategyName.slice(0, 120),
      startDate: result.startDate.slice(0, 16),
      endDate: result.endDate.slice(0, 16),
      initialCapital: result.initialCapital,
      feePct: result.feePct,
      slippagePct: result.slippagePct,
      totalReturnPct: result.totalReturnPct,
      netProfit: result.netProfit,
      winRatePct: result.winRatePct,
      numTrades: result.numTrades,
      maxDrawdownPct: result.maxDrawdownPct,
      profitFactor: result.profitFactor,
      sharpeRatio: result.sharpeRatio,
      avgWinningTrade: result.avgWinningTrade,
      avgLosingTrade: result.avgLosingTrade,
      dataSource: result.dataSource,
      equityCurve: result.equityCurve.slice(0, 550),
      trades: result.trades.slice(0, 350),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function createAlertInFirestore(
  uid: string,
  symbol: TradingPair,
  condition: 'ABOVE' | 'BELOW',
  targetPrice: number
): Promise<void> {
  const id = makeId('alt');
  const path = `users/${uid}/alerts/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'alerts', id), {
      id,
      uid,
      symbol,
      condition,
      targetPrice,
      triggered: false,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function markAlertTriggeredInFirestore(
  uid: string,
  alert: PriceAlert,
  livePrice: number
): Promise<void> {
  const alertPath = `users/${uid}/alerts/${alert.id}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'alerts', alert.id), {
      triggered: true,
    });
    const notifId = makeId('ntf');
    await setDoc(doc(db, 'users', uid, 'notifications', notifId), {
      id: notifId,
      uid,
      type: 'PRICE_ALERT',
      title: `Price Alert: ${alert.symbol}`,
      message: `${alert.symbol} moved ${alert.condition === 'ABOVE' ? 'above' : 'below'} $${alert.targetPrice.toLocaleString()} (now $${livePrice.toLocaleString()})`,
      symbol: alert.symbol,
      severity: 'warning',
      isRead: false,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, alertPath);
  }
}

export async function deleteAlertInFirestore(uid: string, id: string): Promise<void> {
  const path = `users/${uid}/alerts/${id}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'alerts', id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function markAllNotificationsReadInFirestore(
  uid: string,
  notifications: AppNotification[]
): Promise<void> {
  const unread = notifications.filter((n) => !n.isRead);
  if (unread.length === 0) return;
  const path = `users/${uid}/notifications`;
  try {
    const batch = writeBatch(db);
    for (const n of unread) {
      batch.update(doc(db, 'users', uid, 'notifications', n.id), { isRead: true });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function appendAIChatPairInFirestore(
  uid: string,
  userContent: string,
  assistantContent: string,
  symbol: TradingPair
): Promise<void> {
  const path = `users/${uid}/ai_messages`;
  try {
    const uId = makeId('msg');
    const aId = makeId('msg');
    await setDoc(doc(db, 'users', uid, 'ai_messages', uId), {
      id: uId,
      uid,
      role: 'user',
      content: userContent.slice(0, 8000),
      symbol,
      createdAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'users', uid, 'ai_messages', aId), {
      id: aId,
      uid,
      role: 'assistant',
      content: assistantContent.slice(0, 8000),
      symbol,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function clearAIChatInFirestore(uid: string): Promise<void> {
  const path = `users/${uid}/ai_messages`;
  try {
    const snap = await getDocs(
      query(collection(db, 'users', uid, 'ai_messages'), where('uid', '==', uid))
    );
    if (snap.empty) return;
    const batch = writeBatch(db);
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function resetDemoAccountInFirestore(uid: string): Promise<void> {
  const subcollections = [
    'holdings',
    'orders',
    'journal',
    'equity',
    'backtests',
    'notifications',
    'alerts',
    'bot_logs',
    'ai_messages',
  ];

  try {
    for (const sub of subcollections) {
      const snap = await getDocs(
        query(collection(db, 'users', uid, sub), where('uid', '==', uid))
      );
      if (!snap.empty) {
        // Chunk into batches of 400 to stay well below Firestore 500-op batch cap
        for (let i = 0; i < snap.docs.length; i += 400) {
          const batch = writeBatch(db);
          snap.docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref));
          await batch.commit();
        }
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    await updateDoc(doc(db, 'users', uid), {
      availableCash: 100000,
      realizedPnl: 0,
      dailyStartEquity: 100000,
      dailyResetDate: today,
      peakEquity: 100000,
      maxDrawdownPct: 0,
      tradingHalted: false,
      haltReason: null,
      botConfig: { ...DEFAULT_BOT_CONFIG },
      updatedAt: serverTimestamp(),
    });

    const eqId = makeId('eq');
    await setDoc(doc(db, 'users', uid, 'equity', eqId), {
      uid,
      timestamp: new Date().toISOString(),
      equity: 100000,
      cash: 100000,
      holdingsValue: 0,
      unrealizedPnl: 0,
      realizedPnl: 0,
      createdAt: serverTimestamp(),
    });

    const notifId = makeId('ntf');
    await setDoc(doc(db, 'users', uid, 'notifications', notifId), {
      id: notifId,
      uid,
      type: 'SIGNAL',
      title: 'Demo Account Reset ($100,000)',
      message: 'Virtual balance restored to $100,000.00 USD. All positions and demo history cleared.',
      symbol: null,
      severity: 'info',
      isRead: false,
      createdAt: serverTimestamp(),
    });

    const auditId = makeId('aud');
    await setDoc(doc(db, 'users', uid, 'audit_logs', auditId), {
      id: auditId,
      uid,
      mode: 'DEMO',
      eventType: 'DEMO_RESET',
      symbol: null,
      summary: 'Demo Virtual Account Reset to $100,000 USD',
      details: 'Demo holdings, open orders, journal, and equity curve reset. Real broker connections untouched.',
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}

// ---------------------------------------------------------------------------
// Quantitative Intelligence Firestore Writers
// ---------------------------------------------------------------------------
export async function savePredictionInFirestore(
  uid: string,
  pred: PricePredictionRecord
): Promise<void> {
  const id = pred.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/predictions/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'predictions', id), {
      id,
      uid,
      symbol: pred.symbol,
      horizon: pred.horizon,
      horizonSeconds: pred.horizonSeconds,
      modelId: pred.modelId,
      modelVersion: pred.modelVersion.slice(0, 40),
      seed: pred.seed,
      dataSource: pred.dataSource,
      marketRegime: pred.marketRegime.slice(0, 32),
      currentPrice: pred.currentPrice,
      forecastPrice: pred.forecastPrice,
      forecastLow: pred.forecastLow,
      forecastHigh: pred.forecastHigh,
      expectedChangePct: pred.expectedChangePct,
      bullishProb: pred.bullishProb,
      bearishProb: pred.bearishProb,
      neutralProb: pred.neutralProb,
      modelUncertaintyPct: pred.modelUncertaintyPct,
      volatilityAnnualizedPct: pred.volatilityAnnualizedPct,
      forecastTimestamp: pred.forecastTimestamp.slice(0, 64),
      expiresAt: pred.expiresAt.slice(0, 64),
      status: 'PENDING',
      actualPrice: null,
      actualChangePct: null,
      absErrorUsd: null,
      pctError: null,
      directionCorrect: null,
      withinInterval: null,
      brierScore: null,
      evaluatedAt: null,
      modelBreakdown: pred.modelBreakdown.slice(0, 12),
      forecastPath: pred.forecastPath.slice(0, 20),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function finalizePredictionOutcomeInFirestore(
  uid: string,
  evaluated: PricePredictionRecord
): Promise<void> {
  const path = `users/${uid}/predictions/${evaluated.id}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'predictions', evaluated.id), {
      status: 'EVALUATED',
      actualPrice: evaluated.actualPrice,
      actualChangePct: evaluated.actualChangePct,
      absErrorUsd: evaluated.absErrorUsd,
      pctError: evaluated.pctError,
      directionCorrect: evaluated.directionCorrect,
      withinInterval: evaluated.withinInterval,
      brierScore: evaluated.brierScore,
      evaluatedAt: evaluated.evaluatedAt,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveAISignalInFirestore(
  uid: string,
  sig: AISignalRecord
): Promise<void> {
  const id = sig.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/signals/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'signals', id), {
      id,
      uid,
      symbol: sig.symbol,
      horizon: sig.horizon,
      tier: sig.tier.slice(0, 32),
      direction: sig.direction,
      opportunityType:
        sig.opportunityType ??
        (sig.direction === 'BUY'
          ? 'LONG_OPPORTUNITY'
          : sig.direction === 'SELL'
            ? 'SHORT_OPPORTUNITY'
            : 'WAIT_NEUTRAL'),
      currentPrice: sig.currentPrice,
      forecastRangeLow: sig.forecastRangeLow,
      forecastRangeHigh: sig.forecastRangeHigh,
      expectedChangePct: sig.expectedChangePct,
      entryZoneLow: sig.entryZoneLow ?? null,
      entryZoneHigh: sig.entryZoneHigh ?? null,
      invalidationPrice: sig.invalidationPrice ?? sig.stopLossPrice,
      stopLossPrice: sig.stopLossPrice,
      takeProfit1Price: sig.takeProfit1Price,
      takeProfit2Price: sig.takeProfit2Price,
      riskRewardRatio: sig.riskRewardRatio,
      riskLevel: sig.riskLevel,
      calibratedConfidencePct: sig.calibratedConfidencePct,
      modelVersion: sig.modelVersion.slice(0, 40),
      supportingEvidence: sig.supportingEvidence.slice(0, 15),
      conflictingEvidence: sig.conflictingEvidence.slice(0, 15),
      technicalScore: sig.technicalScore,
      mlBullishProb: sig.mlBullishProb,
      sentimentScore: sig.sentimentScore,
      trendDirection: sig.trendDirection ? sig.trendDirection.slice(0, 200) : null,
      momentumSummary: sig.momentumSummary ? sig.momentumSummary.slice(0, 200) : null,
      volumeConfirmation: sig.volumeConfirmation ? sig.volumeConfirmation.slice(0, 200) : null,
      volatilitySummary: sig.volatilitySummary ? sig.volatilitySummary.slice(0, 200) : null,
      uncertaintyPct: sig.uncertaintyPct ?? null,
      supportLevel: sig.supportLevel ?? null,
      resistanceLevel: sig.resistanceLevel ?? null,
      expiresAt: sig.expiresAt ? sig.expiresAt.slice(0, 64) : null,
      paperExecutionStatus: sig.paperExecutionStatus,
      executedOrderId: sig.executedOrderId ?? null,
      generatedAt: sig.generatedAt.slice(0, 64),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateSignalExecutionInFirestore(
  uid: string,
  signalId: string,
  paperExecutionStatus: AISignalRecord['paperExecutionStatus'],
  executedOrderId: string | null
): Promise<void> {
  const path = `users/${uid}/signals/${signalId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'signals', signalId), {
      paperExecutionStatus,
      executedOrderId,
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function saveStrategyExperimentInFirestore(
  uid: string,
  exp: StrategyExperimentResult
): Promise<void> {
  const id = exp.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/strategy_experiments/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'strategy_experiments', id), {
      id,
      uid,
      symbol: exp.symbol,
      timeframe: exp.timeframe,
      strategyType: exp.strategyType,
      objective: exp.objective,
      trainSplitPct: exp.trainSplitPct,
      walkForwardFolds: exp.walkForwardFolds,
      feePct: exp.feePct,
      slippagePct: exp.slippagePct,
      candidatesEvaluated: exp.candidatesEvaluated,
      dataSource: exp.dataSource,
      bestCandidate: exp.bestCandidate,
      topCandidates: exp.topCandidates.slice(0, 10),
      overfittingWarning: exp.overfittingWarning ? exp.overfittingWarning.slice(0, 400) : null,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function saveMonteCarloInFirestore(
  uid: string,
  mc: MonteCarloResult
): Promise<void> {
  const id = mc.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 128);
  const path = `users/${uid}/monte_carlo_runs/${id}`;
  try {
    await setDoc(doc(db, 'users', uid, 'monte_carlo_runs', id), {
      id,
      uid,
      symbol: mc.symbol,
      startingCapital: mc.startingCapital,
      numSimulations: mc.numSimulations,
      horizonDays: mc.horizonDays,
      seed: mc.seed,
      annualizedDriftPct: mc.annualizedDriftPct,
      annualizedVolPct: mc.annualizedVolPct,
      medianFinalValue: mc.medianFinalValue,
      meanFinalValue: mc.meanFinalValue,
      p5FinalValue: mc.p5FinalValue,
      p25FinalValue: mc.p25FinalValue,
      p75FinalValue: mc.p75FinalValue,
      p95FinalValue: mc.p95FinalValue,
      medianMaxDrawdownPct: mc.medianMaxDrawdownPct,
      p95MaxDrawdownPct: mc.p95MaxDrawdownPct,
      probabilityOfLossPct: mc.probabilityOfLossPct,
      expectedShortfall95Usd: mc.expectedShortfall95Usd,
      // Firestore does not allow nested arrays; wrap each path in an object
      samplePathsEncoded: mc.samplePaths.slice(0, 24).map((pts) => ({ points: pts })),
      returnHistogram: mc.returnHistogram.slice(0, 16),
      disclaimer: mc.disclaimer.slice(0, 400),
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}
