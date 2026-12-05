import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Link2,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import {
  calculateMarginAndLiquidation,
  deriveExchangeSideFromIntent,
  getInstrumentCapability,
  REFERENCE_MARKET_CAPABILITIES,
} from '../../shared/instrumentRegistry.ts';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type AccountMode,
  type AccountState,
  type BrokerConnectionSummary,
  type Candle,
  type DataSource,
  type FeedHealthSnapshot,
  type Holding,
  type OrderBookSnapshot,
  type OrderIntent,
  type OrderRecord,
  type OrderType,
  type PositionSide,
  type RealAccountSnapshot,
  type RiskSettings,
  type TickerSnapshot,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import { PositionManagementTable } from '../components/PositionManagementTable.tsx';
import type { NavSection } from '../components/Sidebar.tsx';
import { CandlestickTerminalChart } from '../components/TradingCharts.tsx';
import { authedFetch, makeId } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface TradingTerminalViewProps {
  accountMode: AccountMode;
  feedHealth: FeedHealthSnapshot | null;
  connections: BrokerConnectionSummary[];
  realSnapshot?: RealAccountSnapshot | null;
  tickers: TickerSnapshot[];
  selectedSymbol: TradingPair;
  onSelectSymbol: (symbol: TradingPair) => void;
  account: AccountState;
  holdings: Holding[];
  orders: OrderRecord[];
  riskSettings: RiskSettings;
  onPlaceOrder: (payload: {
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
    reason?: string;
  }) => Promise<{ success: boolean; error?: string; order?: OrderRecord }>;
  onExecuteRealOrder: (payload: {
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
  }) => Promise<{ ok: boolean; error?: string }>;
  onCancelOrder: (id: string, symbol?: string) => Promise<void>;
  onUpdateBrackets: (
    symbol: TradingPair,
    stopLoss: number | null,
    takeProfit: number | null,
    side?: PositionSide
  ) => Promise<void>;
  onNavigate: (section: NavSection) => void;
}

const TERMINAL_ORDER_TYPES: Array<{ id: OrderType; label: string }> = [
  { id: 'MARKET', label: 'Market' },
  { id: 'LIMIT', label: 'Limit' },
  { id: 'STOP_MARKET', label: 'Stop Mkt' },
  { id: 'STOP_LIMIT', label: 'Stop Lmt' },
  { id: 'TAKE_PROFIT', label: 'TP' },
  { id: 'OCO', label: 'OCO' },
];

const LEVERAGE_CHOICES = [1, 2, 3, 5, 10] as const;

export function TradingTerminalView({
  accountMode,
  feedHealth,
  connections,
  realSnapshot = null,
  tickers,
  selectedSymbol,
  onSelectSymbol,
  account,
  holdings,
  orders,
  riskSettings,
  onPlaceOrder,
  onExecuteRealOrder,
  onCancelOrder,
  onUpdateBrackets,
  onNavigate,
}: TradingTerminalViewProps) {
  const [timeframe, setTimeframe] = useState<Timeframe>('15m');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candleSource, setCandleSource] = useState<DataSource>('BINANCE_LIVE');
  const [orderBook, setOrderBook] = useState<OrderBookSnapshot | null>(null);

  // Two-Way Order Ticket State
  const [positionSide, setPositionSide] = useState<PositionSide>('LONG');
  const [actionMode, setActionMode] = useState<'OPEN_ADD' | 'REDUCE_CLOSE'>('OPEN_ADD');
  const [leverage, setLeverage] = useState<number>(1);
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [limitPrice, setLimitPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [ocoTargetPrice, setOcoTargetPrice] = useState('');
  const [ocoStopPrice, setOcoStopPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [usdAmount, setUsdAmount] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [realConfirmAck, setRealConfirmAck] = useState(false);
  const [realWarnings, setRealWarnings] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);
  const [rulesDrawerOpen, setRulesDrawerOpen] = useState(false);

  const activeRealConn = connections.find(
    (c) => c.realTradingActive && c.status === 'CONNECTED' && !c.withdrawalEnabled
  );

  const capability = useMemo(
    () =>
      getInstrumentCapability(
        accountMode === 'REAL' ? activeRealConn?.provider || 'BINANCE_SPOT' : 'DEMO',
        selectedSymbol
      ),
    [accountMode, activeRealConn?.provider, selectedSymbol]
  );

  const supportedOrderTypes = useMemo(
    () => TERMINAL_ORDER_TYPES.filter((t) => capability.supportedOrderTypes.includes(t.id)),
    [capability.supportedOrderTypes]
  );

  const maxAllowedLeverage = Math.min(capability.maxLeverage, riskSettings.maxLeverage ?? 5);

  const ticker = tickers.find((t) => t.symbol === selectedSymbol) || tickers[0];

  const existingDemoHolding = useMemo(
    () => holdings.find((h) => h.symbol === selectedSymbol && h.side === positionSide && h.quantity > 0),
    [holdings, selectedSymbol, positionSide]
  );

  const existingRealPosition = useMemo(() => {
    const compact = selectedSymbol.replace('/', '');
    return (realSnapshot?.positions || []).find(
      (p) =>
        (p.symbol === selectedSymbol || p.symbol === compact || p.symbol.replace('/', '') === compact) &&
        p.side === positionSide &&
        p.quantity > 0
    );
  }, [realSnapshot?.positions, selectedSymbol, positionSide]);

  const activeExistingQty =
    accountMode === 'REAL' ? existingRealPosition?.quantity || 0 : existingDemoHolding?.quantity || 0;

  // Enforce capability order-type & shorting constraints cleanly
  useEffect(() => {
    if (!capability.supportedOrderTypes.includes(orderType)) {
      setOrderType(capability.supportedOrderTypes[0] || 'MARKET');
    }
    if (accountMode === 'REAL' && !capability.shortSupported && positionSide === 'SHORT') {
      setPositionSide('LONG');
      setActionMode('OPEN_ADD');
    }
    if (!capability.marginSupported && leverage !== 1) {
      setLeverage(1);
    }
  }, [capability, accountMode, orderType, positionSide, leverage]);

  useEffect(() => {
    if (actionMode === 'REDUCE_CLOSE' && activeExistingQty <= 0) {
      setActionMode('OPEN_ADD');
    }
  }, [actionMode, activeExistingQty]);

  useEffect(() => {
    let active = true;
    const loadTerminalData = async () => {
      try {
        const [cRes, bRes] = await Promise.all([
          fetch(`/api/markets/candles?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${timeframe}&limit=200`),
          fetch(`/api/markets/orderbook?symbol=${encodeURIComponent(selectedSymbol)}`),
        ]);
        const cJson = (await cRes.json()) as { candles: Candle[]; dataSource: DataSource };
        const bJson = (await bRes.json()) as OrderBookSnapshot;
        if (active) {
          if (cJson.candles) {
            setCandles(cJson.candles);
            setCandleSource(cJson.dataSource);
          }
          if (bJson?.bids) setOrderBook(bJson);
        }
      } catch {
        // ignore transient polling error
      }
    };
    void loadTerminalData();
    const timer = setInterval(() => void loadTerminalData(), 6000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedSymbol, timeframe]);

  // Reset price defaults when changing pair
  useEffect(() => {
    if (ticker) {
      setLimitPrice(String(ticker.price));
      setTriggerPrice(String(ticker.price));
    }
    setConfirming(false);
    setRealConfirmAck(false);
    setRealWarnings([]);
    setFeedback(null);
  }, [selectedSymbol]);

  const parsedQty = Number(quantity) || 0;

  const derivedIntent: OrderIntent = useMemo(() => {
    if (positionSide === 'LONG') {
      if (actionMode === 'OPEN_ADD') {
        return activeExistingQty > 0 ? 'ADD_LONG' : 'OPEN_LONG';
      }
      return parsedQty >= activeExistingQty - 1e-8 ? 'CLOSE_LONG' : 'REDUCE_LONG';
    }
    if (actionMode === 'OPEN_ADD') {
      return activeExistingQty > 0 ? 'ADD_SHORT' : 'OPEN_SHORT';
    }
    return parsedQty >= activeExistingQty - 1e-8 ? 'CLOSE_SHORT' : 'REDUCE_SHORT';
  }, [positionSide, actionMode, activeExistingQty, parsedQty]);

  const exchangeSide = deriveExchangeSideFromIntent(derivedIntent);

  const refPrice =
    (orderType === 'LIMIT' || orderType === 'STOP_LIMIT') && Number(limitPrice) > 0
      ? Number(limitPrice)
      : (orderType === 'STOP_MARKET' || orderType === 'TAKE_PROFIT') && Number(triggerPrice) > 0
        ? Number(triggerPrice)
        : orderType === 'OCO' && Number(ocoTargetPrice) > 0
          ? Number(ocoTargetPrice)
          : ticker?.price || 0;

  const handleQtyChange = (val: string) => {
    setQuantity(val);
    const q = Number(val);
    if (Number.isFinite(q) && q > 0 && refPrice > 0) {
      setUsdAmount((q * refPrice).toFixed(2));
    } else {
      setUsdAmount('');
    }
  };

  const handleUsdChange = (val: string) => {
    setUsdAmount(val);
    const u = Number(val);
    if (Number.isFinite(u) && u > 0 && refPrice > 0) {
      setQuantity((u / refPrice).toFixed(6));
    } else {
      setQuantity('');
    }
  };

  const effectiveLeverage =
    actionMode === 'REDUCE_CLOSE'
      ? existingDemoHolding?.leverage || 1
      : Math.max(1, leverage);

  const handleQuickSize = (pct: number) => {
    if (refPrice <= 0) return;
    if (actionMode === 'OPEN_ADD') {
      const maxExposureUsd = Math.max(
        0,
        (riskSettings.maxPositionExposurePct / 100) * account.totalEquity -
          (existingDemoHolding?.marginUsed || 0)
      );
      const maxMarginBudget = Math.min(
        account.availableCash / (1 + effectiveLeverage * (riskSettings.defaultFeePct / 100)),
        maxExposureUsd
      );
      const marginBudget = maxMarginBudget * (pct / 100);
      const notionalBudget = marginBudget * effectiveLeverage;
      setUsdAmount(notionalBudget.toFixed(2));
      setQuantity((notionalBudget / refPrice).toFixed(6));
    } else if (activeExistingQty > 0) {
      const qty = activeExistingQty * (pct / 100);
      setQuantity(qty.toFixed(6));
      setUsdAmount((qty * refPrice).toFixed(2));
    }
  };

  const slippagePct =
    orderType === 'MARKET' || orderType === 'STOP_MARKET' ? riskSettings.defaultSlippagePct : 0;
  const estExecPrice =
    orderType === 'LIMIT' ||
    orderType === 'STOP_LIMIT' ||
    orderType === 'TAKE_PROFIT' ||
    orderType === 'OCO'
      ? refPrice
      : exchangeSide === 'BUY'
        ? refPrice * (1 + slippagePct / 100)
        : refPrice * (1 - slippagePct / 100);

  const marginMetrics = calculateMarginAndLiquidation({
    side: positionSide,
    entryPrice: estExecPrice,
    quantity: parsedQty,
    leverage: effectiveLeverage,
    maintenanceMarginRate: capability.maintenanceMarginRate,
  });

  const estNotional = marginMetrics.notionalUsd;
  const estRequiredMargin = actionMode === 'OPEN_ADD' ? marginMetrics.requiredMarginUsd : 0;
  const estFee = estNotional * (riskSettings.defaultFeePct / 100);
  const estLiqPrice = actionMode === 'OPEN_ADD' ? marginMetrics.liquidationPrice : null;

  const parsedSl = stopLoss ? Number(stopLoss) : null;
  const parsedTp = takeProfit ? Number(takeProfit) : null;

  const riskUsd =
    actionMode === 'OPEN_ADD' && parsedSl && estExecPrice > 0 && parsedQty > 0
      ? positionSide === 'LONG' && parsedSl < estExecPrice
        ? parsedQty * (estExecPrice - parsedSl)
        : positionSide === 'SHORT' && parsedSl > estExecPrice
          ? parsedQty * (parsedSl - estExecPrice)
          : null
      : null;

  const rewardUsd =
    actionMode === 'OPEN_ADD' && parsedTp && estExecPrice > 0 && parsedQty > 0
      ? positionSide === 'LONG' && parsedTp > estExecPrice
        ? parsedQty * (parsedTp - estExecPrice)
        : positionSide === 'SHORT' && parsedTp < estExecPrice
          ? parsedQty * (estExecPrice - parsedTp)
          : null
      : null;

  const rrRatio = riskUsd && rewardUsd && riskUsd > 0 ? rewardUsd / riskUsd : null;

  const handlePreviewOrder = async () => {
    setFeedback(null);
    if (accountMode === 'DEMO') {
      if (effectiveLeverage > maxAllowedLeverage && actionMode === 'OPEN_ADD') {
        setFeedback({
          ok: false,
          msg: `Selected leverage (${effectiveLeverage}x) exceeds your Risk Management limit (${maxAllowedLeverage}x). Lower leverage or adjust Risk Settings.`,
        });
        return;
      }
      setConfirming(true);
      return;
    }
    setSubmitting(true);
    try {
      const res = await authedFetch('/api/real/orders/preview', {
        method: 'POST',
        body: JSON.stringify({
          connectionId: activeRealConn?.id,
          symbol: selectedSymbol,
          side: exchangeSide,
          positionSide,
          intent: derivedIntent,
          leverage: effectiveLeverage,
          type: orderType,
          quantity: parsedQty,
          limitPrice: limitPrice ? Number(limitPrice) : null,
          triggerPrice: triggerPrice ? Number(triggerPrice) : null,
          ocoTargetPrice: ocoTargetPrice ? Number(ocoTargetPrice) : null,
          ocoStopPrice: ocoStopPrice ? Number(ocoStopPrice) : null,
          riskSettings,
        }),
      });
      const data = (await res.json()) as { ok?: boolean; error?: string; warnings?: string[] };
      if (!res.ok || !data.ok) {
        setFeedback({ ok: false, msg: data.error || 'Real pre-trade validation failed.' });
        return;
      }
      setRealWarnings(data.warnings || []);
      setRealConfirmAck(false);
      setConfirming(true);
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmExecute = async () => {
    setSubmitting(true);
    setFeedback(null);
    try {
      if (accountMode === 'REAL') {
        const res = await onExecuteRealOrder({
          connectionId: activeRealConn?.id,
          clientOrderId: makeId('cli'),
          symbol: selectedSymbol,
          side: exchangeSide,
          positionSide,
          intent: derivedIntent,
          leverage: effectiveLeverage,
          type: orderType,
          quantity: parsedQty,
          limitPrice: orderType === 'LIMIT' || orderType === 'STOP_LIMIT' ? Number(limitPrice) : null,
          triggerPrice:
            orderType === 'STOP_MARKET' || orderType === 'STOP_LIMIT' || orderType === 'TAKE_PROFIT'
              ? Number(triggerPrice)
              : null,
          ocoTargetPrice: orderType === 'OCO' ? Number(ocoTargetPrice) : null,
          ocoStopPrice: orderType === 'OCO' ? Number(ocoStopPrice) : null,
          confirmedRealMoney: true,
        });
        if (res.ok) {
          setFeedback({
            ok: true,
            msg: `REAL ${derivedIntent.replace(/_/g, ' ')} (${orderType}) submitted to ${activeRealConn?.provider || 'broker'}.`,
          });
          setQuantity('');
          setUsdAmount('');
          setConfirming(false);
        } else {
          setFeedback({ ok: false, msg: res.error || 'Real broker order rejected.' });
          setConfirming(false);
        }
        return;
      }

      const res = await onPlaceOrder({
        symbol: selectedSymbol,
        side: exchangeSide,
        positionSide,
        intent: derivedIntent,
        leverage: effectiveLeverage,
        type: orderType,
        quantity: parsedQty,
        limitPrice: orderType === 'LIMIT' || orderType === 'STOP_LIMIT' ? Number(limitPrice) : null,
        triggerPrice:
          orderType === 'STOP_MARKET' || orderType === 'STOP_LIMIT' || orderType === 'TAKE_PROFIT'
            ? Number(triggerPrice)
            : null,
        ocoTargetPrice: orderType === 'OCO' ? Number(ocoTargetPrice) : null,
        ocoStopPrice: orderType === 'OCO' ? Number(ocoStopPrice) : null,
        stopLoss: actionMode === 'OPEN_ADD' ? parsedSl : null,
        takeProfit: actionMode === 'OPEN_ADD' ? parsedTp : null,
        reason: `Terminal ${orderType} ${derivedIntent}`,
      });
      if (res.success) {
        setFeedback({
          ok: true,
          msg:
            res.order?.status === 'PENDING'
              ? `${derivedIntent.replace(/_/g, ' ')} (${orderType}) queued (${res.order.id}).`
              : `${derivedIntent.replace(/_/g, ' ')} filled ${formatQty(parsedQty)} ${selectedSymbol} @ ${formatPrice(res.order?.filledPrice || estExecPrice)}.`,
        });
        setQuantity('');
        setUsdAmount('');
        setStopLoss('');
        setTakeProfit('');
        setConfirming(false);
      } else {
        setFeedback({ ok: false, msg: res.error || 'Order rejected.' });
        setConfirming(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const pendingOrders = orders.filter((o) => o.status === 'PENDING');

  const intentLabelMap: Record<OrderIntent, string> = {
    OPEN_LONG: 'Open Long',
    ADD_LONG: 'Add to Long',
    REDUCE_LONG: 'Reduce Long',
    CLOSE_LONG: 'Close Long',
    OPEN_SHORT: 'Open Short',
    ADD_SHORT: 'Add to Short',
    REDUCE_SHORT: 'Reduce Short',
    CLOSE_SHORT: 'Close Short',
  };

  return (
    <div className="space-y-6">
      {feedHealth?.isStale && (
        <div className="flex items-center gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-xs text-amber-500">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            Live market feed update delayed ({feedHealth.staleAgeSec}s ago). Quotes shown reflect the latest available market snapshot.
          </span>
        </div>
      )}

      {/* Pair Ticker Strip */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-md border border-slate-200 bg-white px-5 py-3 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center gap-4">
          <select
            value={selectedSymbol}
            onChange={(e) => onSelectSymbol(e.target.value as TradingPair)}
            className="rounded border border-slate-200 bg-slate-50 px-3 py-1.5 font-display text-sm font-bold text-slate-900 dark:border-[#1E2533] dark:bg-[#161B26] dark:text-white"
          >
            {SUPPORTED_PAIRS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          {ticker && (
            <div className="flex flex-wrap items-center gap-5 text-xs">
              <div>
                <div className="text-[11px] text-slate-500">Mark Price</div>
                <div className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatPrice(ticker.price)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">24h Change</div>
                <div
                  className={`font-mono font-semibold tabular-nums ${
                    ticker.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                  }`}
                >
                  {formatPct(ticker.change24hPct)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">24h High / Low</div>
                <div className="font-mono tabular-nums">
                  {formatPrice(ticker.high24h)} / {formatPrice(ticker.low24h)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Exposure (L / S)</div>
                <div className="font-mono tabular-nums">
                  <span className="text-emerald-500">{formatUsd(account.longExposureUsd)}</span>
                  {' / '}
                  <span className="text-red-500">{formatUsd(account.shortExposureUsd)}</span>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center gap-4 text-right font-mono text-xs tabular-nums">
          <div>
            <div className="text-[11px] text-slate-500">Used Margin</div>
            <div className="font-semibold text-amber-500">{formatUsd(account.usedMargin)}</div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500">
              {accountMode === 'REAL' ? 'Broker Buying Power' : 'Free Virtual Balance'}
            </div>
            <div className="font-semibold text-slate-900 dark:text-white">
              {accountMode === 'REAL'
                ? realSnapshot?.buyingPowerUsd !== null && realSnapshot?.buyingPowerUsd !== undefined
                  ? formatUsd(realSnapshot.buyingPowerUsd)
                  : realSnapshot?.totalEstimatedUsd !== null && realSnapshot?.totalEstimatedUsd !== undefined
                    ? formatUsd(realSnapshot.totalEstimatedUsd)
                    : 'Connect Broker'
                : formatUsd(account.availableCash)}
            </div>
          </div>
        </div>
      </div>

      {/* Main 3-Column Execution Grid */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Chart (6 cols) */}
        <div className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-xs font-medium text-slate-500">
              {selectedSymbol} · {candleSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated'}
            </span>
            <div className="flex items-center gap-1 rounded bg-slate-100 p-0.5 dark:bg-[#161B26]">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`rounded px-2 py-1 font-mono text-[11px] ${
                    timeframe === tf
                      ? 'bg-white font-semibold text-slate-900 dark:bg-blue-600 dark:text-white'
                      : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>
          <CandlestickTerminalChart
            candles={candles}
            theme={riskSettings.theme}
            showEma20={true}
            showEma50={true}
            showRsi={true}
            height={420}
          />
        </div>

        {/* Order Book (3 cols) */}
        <div className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-xs font-semibold text-slate-900 dark:text-white">
              Order Book
            </h2>
            <span className="text-[11px] text-slate-500">
              {orderBook?.dataSource === 'BINANCE_LIVE' ? 'Binance Depth' : 'Simulated Depth'}
            </span>
          </div>
          {orderBook ? (
            <div className="space-y-2 font-mono text-[11px] tabular-nums">
              <div className="grid grid-cols-3 text-slate-500">
                <span>Price</span>
                <span className="text-right">Size</span>
                <span className="text-right">Total</span>
              </div>
              <div className="space-y-1">
                {[...orderBook.asks].reverse().map((lvl, idx) => (
                  <button
                    key={`ask-${idx}`}
                    type="button"
                    onClick={() => {
                      if (capability.supportedOrderTypes.includes('LIMIT')) {
                        setOrderType('LIMIT');
                      }
                      setLimitPrice(String(lvl.price));
                    }}
                    className="grid w-full grid-cols-3 rounded px-1 py-0.5 text-left hover:bg-red-500/10"
                  >
                    <span className="text-red-500">{formatPrice(lvl.price)}</span>
                    <span className="text-right text-slate-600 dark:text-slate-300">
                      {formatQty(lvl.size)}
                    </span>
                    <span className="text-right text-slate-500">{formatQty(lvl.total)}</span>
                  </button>
                ))}
              </div>
              <div className="border-y border-slate-200 py-1.5 text-center text-xs font-semibold dark:border-[#1E2533]">
                Spread: {formatPrice(orderBook.spread)} ({orderBook.spreadPct.toFixed(3)}%)
              </div>
              <div className="space-y-1">
                {orderBook.bids.map((lvl, idx) => (
                  <button
                    key={`bid-${idx}`}
                    type="button"
                    onClick={() => {
                      if (capability.supportedOrderTypes.includes('LIMIT')) {
                        setOrderType('LIMIT');
                      }
                      setLimitPrice(String(lvl.price));
                    }}
                    className="grid w-full grid-cols-3 rounded px-1 py-0.5 text-left hover:bg-emerald-500/10"
                  >
                    <span className="text-emerald-500">{formatPrice(lvl.price)}</span>
                    <span className="text-right text-slate-600 dark:text-slate-300">
                      {formatQty(lvl.size)}
                    </span>
                    <span className="text-right text-slate-500">{formatQty(lvl.total)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-slate-500">Loading depth...</div>
          )}
        </div>

        {/* Two-Way Professional Order Ticket (3 cols) */}
        <div className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              {accountMode === 'REAL' ? 'Real Broker Ticket' : 'Two-Way Order Ticket'}
            </h2>
            <span
              className={`text-[11px] font-semibold ${
                accountMode === 'REAL'
                  ? activeRealConn
                    ? 'text-emerald-500'
                    : 'text-red-500'
                  : 'text-amber-500'
              }`}
            >
              {accountMode === 'REAL'
                ? activeRealConn
                  ? `${activeRealConn.provider}`
                  : 'Not Connected'
                : 'Demo Margin'}
            </span>
          </div>

          {accountMode === 'REAL' && !activeRealConn && (
            <div className="mb-3 space-y-2 rounded border border-red-500/40 bg-red-500/10 p-2.5 text-[11px] text-red-400">
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>Connect a verified exchange key and enable live execution to place real orders.</span>
              </div>
              <button
                type="button"
                onClick={() => onNavigate('connections')}
                className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-blue-700"
              >
                <Link2 className="h-3 w-3" />
                <span>Open Connections</span>
              </button>
            </div>
          )}

          {accountMode === 'REAL' && !capability.shortSupported && (
            <div className="mb-3 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-500">
              <strong>Spot Cash Rule:</strong> {capability.provider} supports Long spot orders only. Short selling is blocked unless verified margin borrowing is enabled.
            </div>
          )}

          {accountMode === 'DEMO' && account.tradingHalted && actionMode === 'OPEN_ADD' && (
            <div className="mb-3 flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-2.5 text-[11px] text-red-400">
              <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>{account.haltReason}</span>
            </div>
          )}

          {/* LONG / SHORT Selector */}
          <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1 dark:bg-[#161B26]">
            <button
              type="button"
              onClick={() => {
                setPositionSide('LONG');
                setConfirming(false);
              }}
              className={`rounded py-1.5 text-xs font-bold transition-colors ${
                positionSide === 'LONG'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              LONG
            </button>
            <button
              type="button"
              disabled={!capability.shortSupported}
              onClick={() => {
                setPositionSide('SHORT');
                setConfirming(false);
              }}
              title={
                capability.shortSupported
                  ? 'Open or manage Short position'
                  : 'Shorting disabled on Spot provider'
              }
              className={`rounded py-1.5 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                positionSide === 'SHORT'
                  ? 'bg-red-600 text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              SHORT {!capability.shortSupported && '(N/A)'}
            </button>
          </div>

          {/* Open/Add vs Reduce/Close Mode */}
          <div className="mt-2 grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1 dark:bg-[#161B26]">
            <button
              type="button"
              onClick={() => {
                setActionMode('OPEN_ADD');
                setConfirming(false);
              }}
              className={`rounded py-1 text-[11px] font-semibold ${
                actionMode === 'OPEN_ADD'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1E2533] dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              {activeExistingQty > 0 ? `Add to ${positionSide}` : `Open ${positionSide}`}
            </button>
            <button
              type="button"
              disabled={activeExistingQty <= 0}
              onClick={() => {
                setActionMode('REDUCE_CLOSE');
                setConfirming(false);
              }}
              className={`rounded py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                actionMode === 'REDUCE_CLOSE'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1E2533] dark:text-white'
                  : 'text-slate-500'
              }`}
            >
              Reduce / Close
            </button>
          </div>

          {/* Capability-Filtered Order Types */}
          <div className="mt-2.5 grid grid-cols-3 gap-1 rounded-md bg-slate-100 p-1 dark:bg-[#161B26]">
            {supportedOrderTypes.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => {
                  setOrderType(t.id);
                  setConfirming(false);
                }}
                className={`rounded py-1 text-[11px] font-medium ${
                  orderType === t.id
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1E2533] dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {/* Leverage Control (only when Margin supported & opening/adding) */}
          {capability.marginSupported && actionMode === 'OPEN_ADD' && (
            <div className="mt-2.5">
              <div className="mb-1 flex items-center justify-between text-[11px] text-slate-500">
                <span>Leverage (Cap {maxAllowedLeverage}x)</span>
                <span className="font-mono font-semibold text-blue-500">{leverage}x</span>
              </div>
              <div className="grid grid-cols-5 gap-1">
                {LEVERAGE_CHOICES.filter((l) => l <= capability.maxLeverage).map((lev) => {
                  const blockedByRisk = lev > maxAllowedLeverage;
                  return (
                    <button
                      key={lev}
                      type="button"
                      disabled={blockedByRisk}
                      onClick={() => setLeverage(lev)}
                      className={`rounded border py-1 font-mono text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-35 ${
                        leverage === lev
                          ? 'border-blue-500 bg-blue-600 text-white'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]'
                      }`}
                    >
                      {lev}x
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="mt-3 space-y-2.5 text-xs">
            {(orderType === 'STOP_MARKET' || orderType === 'STOP_LIMIT' || orderType === 'TAKE_PROFIT') && (
              <div>
                <label className="mb-1 block text-slate-500">Trigger Price (USD)</label>
                <input
                  type="number"
                  step="any"
                  value={triggerPrice}
                  onChange={(e) => setTriggerPrice(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
            )}

            {(orderType === 'LIMIT' || orderType === 'STOP_LIMIT') && (
              <div>
                <label className="mb-1 block text-slate-500">Limit Price (USD)</label>
                <input
                  type="number"
                  step="any"
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
            )}

            {orderType === 'OCO' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-slate-500">Target Limit ($)</label>
                  <input
                    type="number"
                    step="any"
                    value={ocoTargetPrice}
                    onChange={(e) => setOcoTargetPrice(e.target.value)}
                    placeholder={ticker ? String(Math.round(ticker.price * 1.03)) : ''}
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-500">Stop Trigger ($)</label>
                  <input
                    type="number"
                    step="any"
                    value={ocoStopPrice}
                    onChange={(e) => setOcoStopPrice(e.target.value)}
                    placeholder={ticker ? String(Math.round(ticker.price * 0.97)) : ''}
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
              </div>
            )}

            <div>
              <div className="mb-1 flex justify-between text-slate-500">
                <span>Quantity ({selectedSymbol.replace('/USDT', '')})</span>
                {activeExistingQty > 0 && (
                  <span className="font-mono text-[11px]">
                    {positionSide}: {formatQty(activeExistingQty)}
                  </span>
                )}
              </div>
              <input
                type="number"
                step="any"
                value={quantity}
                onChange={(e) => handleQtyChange(e.target.value)}
                placeholder="0.0000"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>

            <div>
              <label className="mb-1 block text-slate-500">Position Value (USD)</label>
              <input
                type="number"
                step="any"
                value={usdAmount}
                onChange={(e) => handleUsdChange(e.target.value)}
                placeholder="0.00"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>

            <div className="grid grid-cols-4 gap-1.5">
              {[25, 50, 75, 100].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => handleQuickSize(pct)}
                  className="rounded border border-slate-200 py-1 font-mono text-[11px] text-slate-600 hover:bg-slate-100 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]"
                >
                  {pct}%
                </button>
              ))}
            </div>

            {actionMode === 'OPEN_ADD' && accountMode === 'DEMO' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-slate-500">
                    Stop-Loss ($) {positionSide === 'SHORT' ? '(> Entry)' : '(< Entry)'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={stopLoss}
                    onChange={(e) => setStopLoss(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-500">
                    Take-Profit ($) {positionSide === 'SHORT' ? '(< Entry)' : '(> Entry)'}
                  </label>
                  <input
                    type="number"
                    step="any"
                    value={takeProfit}
                    onChange={(e) => setTakeProfit(e.target.value)}
                    placeholder="Optional"
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
              </div>
            )}

            {/* Detailed Margin / Fee / Liq Preview Box */}
            <div className="space-y-1 rounded border border-slate-200 bg-slate-50 p-2.5 text-[11px] dark:border-[#1E2533] dark:bg-[#131822]">
              <div className="flex justify-between">
                <span className="text-slate-500">Intent / Exchange Side</span>
                <span className="font-mono font-semibold text-slate-800 dark:text-slate-200">
                  {intentLabelMap[derivedIntent]} ({exchangeSide})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Entry / Est. Price</span>
                <span className="font-mono tabular-nums">{formatPrice(estExecPrice)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Position Value</span>
                <span className="font-mono tabular-nums">{formatUsd(estNotional)}</span>
              </div>
              {actionMode === 'OPEN_ADD' && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Required Margin ({effectiveLeverage}x)</span>
                  <span className="font-mono font-semibold tabular-nums text-blue-500">
                    {formatUsd(estRequiredMargin)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-500">Est. Fee ({riskSettings.defaultFeePct}%)</span>
                <span className="font-mono tabular-nums">{formatUsd(estFee)}</span>
              </div>
              {estLiqPrice !== null && (
                <div className="flex justify-between text-amber-500">
                  <span>Est. Liquidation Price</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatPrice(estLiqPrice)}
                  </span>
                </div>
              )}
              {riskUsd !== null && (
                <div className="flex justify-between text-amber-500">
                  <span>Max Stop Risk</span>
                  <span className="font-mono tabular-nums">
                    {formatUsd(riskUsd)} ({((riskUsd / Math.max(account.totalEquity, 1)) * 100).toFixed(2)}%)
                  </span>
                </div>
              )}
              {rrRatio !== null && (
                <div className="flex justify-between text-emerald-500">
                  <span>Risk : Reward</span>
                  <span className="font-mono tabular-nums">1 : {rrRatio.toFixed(2)}</span>
                </div>
              )}
            </div>

            {feedback && (
              <div
                className={`flex items-start gap-2 rounded border p-2.5 text-[11px] ${
                  feedback.ok
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-400'
                    : 'border-red-500/40 bg-red-500/10 text-red-400'
                }`}
              >
                {feedback.ok ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                )}
                <span>{feedback.msg}</span>
              </div>
            )}

            {!confirming ? (
              <button
                type="button"
                disabled={parsedQty <= 0 || submitting || (accountMode === 'REAL' && !activeRealConn)}
                onClick={() => void handlePreviewOrder()}
                className={`w-full rounded py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-40 ${
                  positionSide === 'LONG'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                {submitting
                  ? 'Validating...'
                  : `${accountMode} · ${intentLabelMap[derivedIntent]} (${orderType})`}
              </button>
            ) : (
              <div className="space-y-2 rounded border border-blue-500/40 bg-blue-500/10 p-2.5">
                <p className="text-[11px] font-medium text-slate-800 dark:text-slate-200">
                  {accountMode === 'REAL'
                    ? `Confirm LIVE ${intentLabelMap[derivedIntent]} (${orderType}) ${formatQty(parsedQty)} ${selectedSymbol} on ${activeRealConn?.provider}?`
                    : `Confirm simulated ${intentLabelMap[derivedIntent]} (${effectiveLeverage}x ${orderType}) of ${formatQty(parsedQty)} ${selectedSymbol}?`}
                </p>
                {accountMode === 'REAL' && realWarnings.length > 0 && (
                  <p className="text-[11px] text-amber-500">{realWarnings[0]}</p>
                )}
                {accountMode === 'REAL' && (
                  <label className="flex items-start gap-2 text-[11px] text-slate-700 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={realConfirmAck}
                      onChange={(e) => setRealConfirmAck(e.target.checked)}
                      className="mt-0.5 h-3.5 w-3.5 accent-emerald-600"
                    />
                    <span>I confirm this real broker order.</span>
                  </label>
                )}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    className="rounded border border-slate-300 py-1.5 text-xs font-medium dark:border-[#1E2533]"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={submitting || (accountMode === 'REAL' && !realConfirmAck)}
                    onClick={() => void handleConfirmExecute()}
                    className={`rounded py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                      accountMode === 'REAL'
                        ? 'bg-emerald-600 hover:bg-emerald-700'
                        : 'bg-blue-600 hover:bg-blue-700'
                    }`}
                  >
                    {submitting ? 'Executing...' : 'Confirm Order'}
                  </button>
                </div>
              </div>
            )}

            {/* Market & Short-Selling Rules Expandable Drawer */}
            <div className="border-t border-slate-200 pt-2 dark:border-[#1E2533]">
              <button
                type="button"
                onClick={() => setRulesDrawerOpen((v) => !v)}
                className="flex w-full items-center justify-between text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <span className="inline-flex items-center gap-1.5">
                  <BookOpen className="h-3.5 w-3.5 text-blue-500" />
                  <span>Market &amp; Short-Selling Rules ({capability.assetClass})</span>
                </span>
                {rulesDrawerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
              {rulesDrawerOpen && (
                <div className="mt-2 space-y-2 rounded border border-slate-200 bg-slate-50 p-2.5 text-[11px] dark:border-[#1E2533] dark:bg-[#131822]">
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-white">{capability.marketLabel}</div>
                    <div className="text-slate-500">
                      Shorting: {capability.shortSupported ? 'Permitted' : 'Blocked'} · Max Lev: {capability.maxLeverage}x · Hours: {capability.tradingHours}
                    </div>
                    <div className="mt-1 text-slate-500">{capability.settlementRules}</div>
                  </div>
                  <div className="border-t border-slate-200 pt-1.5 dark:border-[#1E2533]">
                    <div className="font-semibold text-slate-700 dark:text-slate-300">
                      Global Market Compliance Profiles
                    </div>
                    {REFERENCE_MARKET_CAPABILITIES.map((ref) => (
                      <div key={ref.symbol} className="mt-1 text-[10px] text-slate-500">
                        <strong className="text-slate-700 dark:text-slate-300">{ref.marketLabel}:</strong>{' '}
                        {ref.regulatoryRestrictions[0]}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Full Two-Way Position Management Table */}
      <PositionManagementTable
        demoHoldings={holdings}
        realPositions={realSnapshot?.positions || []}
        realProvider={activeRealConn?.provider || realSnapshot?.provider || null}
        modeFilterDefault={accountMode}
        onSelectSymbol={onSelectSymbol}
        onUpdateBrackets={onUpdateBrackets}
        onQuickCloseDemo={async ({ symbol, side, quantity: closeQty, isFull }) => {
          const intent: OrderIntent =
            side === 'LONG'
              ? isFull
                ? 'CLOSE_LONG'
                : 'REDUCE_LONG'
              : isFull
                ? 'CLOSE_SHORT'
                : 'REDUCE_SHORT';
          const res = await onPlaceOrder({
            symbol,
            side: deriveExchangeSideFromIntent(intent),
            positionSide: side,
            intent,
            type: 'MARKET',
            quantity: closeQty,
            reason: isFull ? `Quick Close 100% ${side}` : `Quick Reduce ${side}`,
          });
          setFeedback({
            ok: res.success,
            msg: res.success
              ? `${intent.replace(/_/g, ' ')} executed for ${formatQty(closeQty)} ${symbol}.`
              : res.error || 'Close rejected.',
          });
        }}
        onQuickCloseReal={({ symbol, side, quantity: closeQty }) => {
          onSelectSymbol(symbol);
          setPositionSide(side);
          setActionMode('REDUCE_CLOSE');
          setOrderType('MARKET');
          setQuantity(String(closeQty));
          setFeedback({
            ok: true,
            msg: `Pre-filled Real ${side} close for ${formatQty(closeQty)} ${symbol}. Review and confirm in the Order Ticket above.`,
          });
        }}
      />

      {/* Pending Orders */}
      <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
          Pending Demo Conditional &amp; Limit Orders ({pendingOrders.length})
        </h3>
        {pendingOrders.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No pending limit or conditional orders waiting for price trigger.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                  <th className="py-2 font-medium">Pair</th>
                  <th className="py-2 font-medium">Direction / Intent</th>
                  <th className="py-2 font-medium">Type</th>
                  <th className="py-2 text-right font-medium">Qty</th>
                  <th className="py-2 text-right font-medium">Target / Trigger</th>
                  <th className="py-2 text-right font-medium">Created</th>
                  <th className="py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                {pendingOrders.map((o) => (
                  <tr key={o.id}>
                    <td className="py-2.5 font-semibold">{o.symbol}</td>
                    <td className="py-2.5">
                      <span
                        className={`font-semibold ${
                          (o.positionSide || (o.side === 'BUY' ? 'LONG' : 'SHORT')) === 'LONG'
                            ? 'text-emerald-500'
                            : 'text-red-500'
                        }`}
                      >
                        {o.intent ? o.intent.replace(/_/g, ' ') : o.side}
                      </span>
                      {o.leverage && o.leverage > 1 && (
                        <span className="ml-1 font-mono text-[10px] text-slate-500">{o.leverage}x</span>
                      )}
                    </td>
                    <td className="py-2.5 font-mono text-[11px] text-slate-500">{o.type}</td>
                    <td className="py-2.5 text-right font-mono tabular-nums">
                      {formatQty(o.quantity)}
                    </td>
                    <td className="py-2.5 text-right font-mono tabular-nums text-[11px]">
                      {o.type === 'OCO'
                        ? `${formatPrice(o.ocoTargetPrice || 0)} / ${formatPrice(o.ocoStopPrice || 0)}`
                        : o.triggerPrice
                          ? formatPrice(o.triggerPrice)
                          : o.limitPrice
                            ? formatPrice(o.limitPrice)
                            : '—'}
                    </td>
                    <td className="py-2.5 text-right font-mono text-[11px] text-slate-500">
                      {formatDateTime(o.createdAt)}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => void onCancelOrder(o.id, o.symbol)}
                        className="rounded border border-slate-200 px-2 py-0.5 text-[11px] hover:bg-slate-100 dark:border-[#1E2533] dark:hover:bg-[#161B26]"
                      >
                        Cancel
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
