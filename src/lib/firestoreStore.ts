import type { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { BUILTIN_STRATEGIES } from '../../shared/strategies.ts';
import type {
  AccountState,
  AIChatMessage,
  AppNotification,
  BacktestResult,
  BotConfig,
  BotLogEntry,
  EquityPoint,
  Holding,
  OrderRecord,
  PriceAlert,
  RiskSettings,
  StrategyConfig,
  TradeJournalEntry,
  TradingPair,
} from '../../shared/types.ts';
import type { ComputedOrderExecution } from '../../server/orderValidator.ts';
import { auth, db, handleFirestoreError, OperationType } from './firebase.ts';

export const DEFAULT_RISK_SETTINGS: RiskSettings = {
  maxRiskPerTradePct: 2.0,
  maxDailyLossPct: 5.0,
  maxDrawdownPct: 15.0,
  maxPositionExposurePct: 35.0,
  maxSimultaneousPositions: 6,
  defaultFeePct: 0.1,
  defaultSlippagePct: 0.05,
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

export function holdingDocId(symbol: TradingPair): string {
  return symbol.replace('/', '_');
}

function toIsoString(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return new Date().toISOString();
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
        const rs = (d.riskSettings as RiskSettings) || DEFAULT_RISK_SETTINGS;
        const bc = (d.botConfig as BotConfig) || DEFAULT_BOT_CONFIG;
        const account: AccountState = {
          initialCapital: Number(d.initialCapital ?? 100000),
          availableCash: Number(d.availableCash ?? 100000),
          holdingsValue: 0,
          totalEquity: Number(d.availableCash ?? 100000),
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
      collection(db, 'users', uid, 'holdings'),
      (snap) => {
        const list: Holding[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            symbol: d.symbol as TradingPair,
            quantity: Number(d.quantity),
            avgEntryPrice: Number(d.avgEntryPrice),
            costBasis: Number(d.costBasis),
            currentPrice: Number(d.avgEntryPrice),
            marketValue: Number(d.costBasis),
            unrealizedPnl: 0,
            unrealizedPnlPct: 0,
            allocationPct: 0,
            stopLoss: d.stopLoss !== undefined && d.stopLoss !== null ? Number(d.stopLoss) : null,
            takeProfit: d.takeProfit !== undefined && d.takeProfit !== null ? Number(d.takeProfit) : null,
            updatedAt: toIsoString(d.updatedAt),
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
      query(collection(db, 'users', uid, 'orders'), orderBy('createdAt', 'desc'), limit(200)),
      (snap) => {
        const list: OrderRecord[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            id: String(d.id),
            symbol: d.symbol as TradingPair,
            side: d.side as 'BUY' | 'SELL',
            type: d.type as 'MARKET' | 'LIMIT',
            status: d.status as OrderRecord['status'],
            quantity: Number(d.quantity),
            requestedPrice: Number(d.requestedPrice),
            limitPrice: d.limitPrice !== undefined && d.limitPrice !== null ? Number(d.limitPrice) : null,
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
          };
        });
        cb.onOrders(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, ordersPath)
    )
  );

  // 4. Trade Journal
  const journalPath = `users/${uid}/journal`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'journal'), orderBy('createdAt', 'desc'), limit(250)),
      (snap) => {
        const list: TradeJournalEntry[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            id: String(d.id),
            symbol: d.symbol as TradingPair,
            side: d.side as 'BUY' | 'SELL',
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
          };
        });
        cb.onJournal(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, journalPath)
    )
  );

  // 5. Equity History
  const equityPath = `users/${uid}/equity`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'equity'), orderBy('createdAt', 'asc'), limit(400)),
      (snap) => {
        const list: EquityPoint[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            timestamp: String(d.timestamp),
            equity: Number(d.equity),
            cash: Number(d.cash),
            holdingsValue: Number(d.holdingsValue),
            unrealizedPnl: Number(d.unrealizedPnl),
            realizedPnl: Number(d.realizedPnl),
          };
        });
        cb.onEquity(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, equityPath)
    )
  );

  // 6. Custom Strategies (merged with BUILTIN_STRATEGIES in App)
  const strategiesPath = `users/${uid}/strategies`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'strategies'), orderBy('createdAt', 'desc'), limit(60)),
      (snap) => {
        const custom: StrategyConfig[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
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
          };
        });
        cb.onCustomStrategies([...BUILTIN_STRATEGIES, ...custom]);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, strategiesPath)
    )
  );

  // 7. Backtests
  const backtestsPath = `users/${uid}/backtests`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'backtests'), orderBy('createdAt', 'desc'), limit(25)),
      (snap) => {
        const runs: BacktestResult[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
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
          };
        });
        cb.onBacktests(runs);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, backtestsPath)
    )
  );

  // 8. Notifications
  const notifPath = `users/${uid}/notifications`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'notifications'), orderBy('createdAt', 'desc'), limit(60)),
      (snap) => {
        const list: AppNotification[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            id: String(d.id),
            type: d.type as AppNotification['type'],
            title: String(d.title),
            message: String(d.message),
            symbol: (d.symbol as string | null) ?? null,
            severity: d.severity as AppNotification['severity'],
            isRead: Boolean(d.isRead),
            createdAt: toIsoString(d.createdAt),
          };
        });
        cb.onNotifications(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, notifPath)
    )
  );

  // 9. Price Alerts
  const alertsPath = `users/${uid}/alerts`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'alerts'), orderBy('createdAt', 'desc'), limit(50)),
      (snap) => {
        const list: PriceAlert[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            id: String(d.id),
            symbol: d.symbol as TradingPair,
            condition: d.condition as 'ABOVE' | 'BELOW',
            targetPrice: Number(d.targetPrice),
            triggered: Boolean(d.triggered),
            createdAt: toIsoString(d.createdAt),
          };
        });
        cb.onAlerts(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, alertsPath)
    )
  );

  // 10. Bot Logs
  const botLogsPath = `users/${uid}/bot_logs`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'bot_logs'), orderBy('createdAt', 'desc'), limit(100)),
      (snap) => {
        const list: BotLogEntry[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            id: String(d.id),
            timestamp: String(d.timestamp),
            symbol: d.symbol as TradingPair,
            signal: d.signal as 'BUY' | 'SELL' | 'HOLD',
            price: Number(d.price),
            reason: String(d.reason),
            actionTaken: String(d.actionTaken),
            orderId: (d.orderId as string | null) ?? null,
          };
        });
        cb.onBotLogs(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, botLogsPath)
    )
  );

  // 11. AI Messages
  const aiMsgPath = `users/${uid}/ai_messages`;
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'ai_messages'), orderBy('createdAt', 'asc'), limit(60)),
      (snap) => {
        const list: AIChatMessage[] = snap.docs.map((docSnap) => {
          const d = docSnap.data() as Record<string, unknown>;
          return {
            id: String(d.id),
            role: d.role as 'user' | 'assistant',
            content: String(d.content),
            symbol: (d.symbol as string | null) ?? null,
            createdAt: toIsoString(d.createdAt),
          };
        });
        cb.onAIMessages(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, aiMsgPath)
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
    type: 'MARKET' | 'LIMIT';
    quantity: number;
    limitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    strategyName?: string;
    reason?: string;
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
      type: params.payload.type,
      quantity: params.payload.quantity,
      limitPrice: params.payload.limitPrice ?? null,
      stopLoss: params.payload.stopLoss ?? null,
      takeProfit: params.payload.takeProfit ?? null,
      strategyName: params.payload.strategyName || 'Manual Discretionary',
      reason: params.payload.reason || `${params.payload.type} ${params.payload.side} order`,
      accountSnapshot: {
        availableCash: params.account.availableCash,
        realizedPnl: params.account.realizedPnl,
        dailyStartEquity: params.account.dailyStartEquity,
        peakEquity: params.account.peakEquity,
        maxDrawdownPct: params.account.maxDrawdownPct,
        tradingHalted: params.account.tradingHalted,
        haltReason: params.account.haltReason,
      },
      holdings: params.holdings.map((h) => ({
        symbol: h.symbol,
        quantity: h.quantity,
        avgEntryPrice: h.avgEntryPrice,
        costBasis: h.costBasis,
        stopLoss: h.stopLoss,
        takeProfit: h.takeProfit,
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

  // Identify open journal entries to settle if this is a SELL
  const matchingOpenEntries =
    exec.journalMutation?.action === 'SETTLE_SELL'
      ? params.journal
          .filter((j) => j.symbol === exec.order.symbol && j.status === 'OPEN')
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
          type: exec.order.type,
          status: exec.order.status,
          quantity: exec.order.quantity,
          requestedPrice: exec.order.requestedPrice,
          limitPrice: exec.order.limitPrice,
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

      // 4. Holding mutation
      if (exec.holdingMutation) {
        const hRef = doc(db, 'users', params.uid, 'holdings', holdingDocId(exec.holdingMutation.symbol));
        if (exec.holdingMutation.action === 'DELETE') {
          tx.delete(hRef);
        } else {
          tx.set(hRef, {
            uid: params.uid,
            symbol: exec.holdingMutation.symbol,
            quantity: exec.holdingMutation.quantity,
            avgEntryPrice: exec.holdingMutation.avgEntryPrice,
            costBasis: exec.holdingMutation.costBasis,
            stopLoss: exec.holdingMutation.stopLoss,
            takeProfit: exec.holdingMutation.takeProfit,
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
          side: 'BUY',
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
      } else if (exec.journalMutation?.action === 'SETTLE_SELL') {
        const jm = exec.journalMutation;
        realizedDelta = jm.realizedPnl;
        let remaining = jm.quantity;
        let coveredByOpen = false;

        for (const openItem of openJournalSnaps) {
          if (remaining <= 1e-8) break;
          coveredByOpen = true;
          const openQty = Number(openItem.data.quantity);
          const openEntryPrice = Number(openItem.data.entryPrice);
          const openFees = Number(openItem.data.fees || 0);
          const closeQty = Math.min(remaining, openQty);
          const exitFeeShare = jm.quantity > 0 ? jm.exitFee * (closeQty / jm.quantity) : 0;
          const entryFeeShare = openQty > 0 ? openFees * (closeQty / openQty) : 0;
          const slicePnl =
            Math.round(((jm.exitPrice - openEntryPrice) * closeQty - entryFeeShare - exitFeeShare) * 10000) /
            10000;

          if (openQty <= remaining + 1e-8) {
            tx.update(openItem.ref, {
              exitPrice: jm.exitPrice,
              fees: Math.round((openFees + exitFeeShare) * 10000) / 10000,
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
              side: 'BUY',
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
            side: 'SELL',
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
export async function cancelPendingOrderInFirestore(uid: string, orderId: string): Promise<void> {
  const path = `users/${uid}/orders/${orderId}`;
  try {
    await updateDoc(doc(db, 'users', uid, 'orders', orderId), {
      status: 'CANCELLED',
      rejectionReason: 'Cancelled by trader',
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function updateHoldingBracketsInFirestore(
  uid: string,
  symbol: TradingPair,
  stopLoss: number | null,
  takeProfit: number | null
): Promise<void> {
  const docId = holdingDocId(symbol);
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
    const snap = await getDocs(collection(db, 'users', uid, 'ai_messages'));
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
      const snap = await getDocs(collection(db, 'users', uid, sub));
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
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
  }
}
