import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Link2,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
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
  type AccountMode,
  type AccountState,
  type BrokerConnectionSummary,
  type Holding,
  type OrderIntent,
  type OrderRecord,
  type OrderType,
  type PositionSide,
  type RealAccountSnapshot,
  type RiskSettings,
  type TickerSnapshot,
  type TradingPair,
} from '../../shared/types.ts';
import { PositionManagementTable } from '../components/PositionManagementTable.tsx';
import type { NavSection } from '../components/Sidebar.tsx';
import { authedFetch, makeId } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface OrderManagementViewProps {
  accountMode: AccountMode;
  onChangeMode: (mode: AccountMode) => void;
  tickers: TickerSnapshot[];
  selectedSymbol: TradingPair;
  onSelectSymbol: (symbol: TradingPair) => void;
  account: AccountState;
  holdings: Holding[];
  demoOrders: OrderRecord[];
  riskSettings: RiskSettings;
  connections: BrokerConnectionSummary[];
  realSnapshot: RealAccountSnapshot | null;
  onPlaceDemoOrder: (payload: {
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
  onCancelDemoOrder: (id: string, symbol?: string) => Promise<void>;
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
  onCancelRealOrder: (orderId: string, symbol?: string) => Promise<{ ok: boolean; error?: string }>;
  onReconcileRealOrders: () => Promise<void>;
  onNavigate: (section: NavSection) => void;
}

const ORDER_TYPES: Array<{ id: OrderType; label: string }> = [
  { id: 'MARKET', label: 'Market' },
  { id: 'LIMIT', label: 'Limit' },
  { id: 'STOP_MARKET', label: 'Stop Market' },
  { id: 'STOP_LIMIT', label: 'Stop Limit' },
  { id: 'TAKE_PROFIT', label: 'Take Profit' },
  { id: 'OCO', label: 'OCO' },
];

const LEVERAGE_CHOICES = [1, 2, 3, 5, 10] as const;

export function OrderManagementView({
  accountMode,
  onChangeMode,
  tickers,
  selectedSymbol,
  onSelectSymbol,
  account,
  holdings,
  demoOrders,
  riskSettings,
  connections,
  realSnapshot,
  onPlaceDemoOrder,
  onCancelDemoOrder,
  onExecuteRealOrder,
  onCancelRealOrder,
  onReconcileRealOrders,
  onNavigate,
}: OrderManagementViewProps) {
  const [positionSide, setPositionSide] = useState<PositionSide>('LONG');
  const [actionMode, setActionMode] = useState<'OPEN_ADD' | 'REDUCE_CLOSE'>('OPEN_ADD');
  const [leverage, setLeverage] = useState<number>(1);
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [quantity, setQuantity] = useState('');
  const [usdValue, setUsdValue] = useState('');
  const [limitPrice, setLimitPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [ocoTargetPrice, setOcoTargetPrice] = useState('');
  const [ocoStopPrice, setOcoStopPrice] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [showRulesDrawer, setShowRulesDrawer] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [reconciling, setReconciling] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Pre-trade confirmation modal state
  const [previewModal, setPreviewModal] = useState<{
    open: boolean;
    mode: AccountMode;
    symbol: TradingPair;
    positionSide: PositionSide;
    intent: OrderIntent;
    exchangeSide: 'BUY' | 'SELL';
    orderType: OrderType;
    quantity: number;
    leverage: number;
    estimatedPrice: number;
    estimatedNotionalUsd: number;
    requiredMarginUsd: number;
    estimatedFeeUsd: number;
    liquidationPrice: number | null;
    warnings: string[];
    connection?: BrokerConnectionSummary;
    clientOrderId: string;
  } | null>(null);
  const [realAckChecked, setRealAckChecked] = useState(false);
  const [realConfirmWord, setRealConfirmWord] = useState('');

  const ticker = tickers.find((t) => t.symbol === selectedSymbol) || tickers[0];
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
    () => ORDER_TYPES.filter((ot) => capability.supportedOrderTypes.includes(ot.id)),
    [capability.supportedOrderTypes]
  );

  const maxAllowedLeverage = Math.min(capability.maxLeverage, riskSettings.maxLeverage ?? 5);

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
    if (ticker) {
      setLimitPrice(String(ticker.price));
      setTriggerPrice(String(ticker.price));
    }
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

  const handleQtyChange = (v: string) => {
    setQuantity(v);
    const q = Number(v);
    if (Number.isFinite(q) && q > 0 && refPrice > 0) {
      setUsdValue((q * refPrice).toFixed(2));
    } else {
      setUsdValue('');
    }
  };

  const handleUsdChange = (v: string) => {
    setUsdValue(v);
    const u = Number(v);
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

  const parsedLimit = limitPrice ? Number(limitPrice) : null;
  const parsedTrigger = triggerPrice ? Number(triggerPrice) : null;
  const parsedOcoTarget = ocoTargetPrice ? Number(ocoTargetPrice) : null;
  const parsedOcoStop = ocoStopPrice ? Number(ocoStopPrice) : null;
  const parsedSl = stopLoss ? Number(stopLoss) : null;
  const parsedTp = takeProfit ? Number(takeProfit) : null;

  const marginPreview = calculateMarginAndLiquidation({
    side: positionSide,
    entryPrice: refPrice,
    quantity: parsedQty,
    leverage: effectiveLeverage,
    maintenanceMarginRate: capability.maintenanceMarginRate,
  });
  const estFee = marginPreview.notionalUsd * (riskSettings.defaultFeePct / 100);

  const riskUsd =
    actionMode === 'OPEN_ADD' && parsedSl && refPrice > 0 && parsedQty > 0
      ? positionSide === 'LONG' && parsedSl < refPrice
        ? parsedQty * (refPrice - parsedSl)
        : positionSide === 'SHORT' && parsedSl > refPrice
          ? parsedQty * (parsedSl - refPrice)
          : null
      : null;
  const rewardUsd =
    actionMode === 'OPEN_ADD' && parsedTp && refPrice > 0 && parsedQty > 0
      ? positionSide === 'LONG' && parsedTp > refPrice
        ? parsedQty * (parsedTp - refPrice)
        : positionSide === 'SHORT' && parsedTp < refPrice
          ? parsedQty * (refPrice - parsedTp)
          : null
      : null;
  const rrRatio = riskUsd && rewardUsd && riskUsd > 0 ? rewardUsd / riskUsd : null;

  const openPreTradePreview = async (overrideParams?: {
    symbol: TradingPair;
    positionSide: PositionSide;
    intent: OrderIntent;
    orderType: OrderType;
    quantity: number;
    leverage: number;
    mode: AccountMode;
  }) => {
    setFeedback(null);
    const sym = overrideParams?.symbol || selectedSymbol;
    const pSide = overrideParams?.positionSide || positionSide;
    const int = overrideParams?.intent || derivedIntent;
    const exSide = deriveExchangeSideFromIntent(int);
    const oType = overrideParams?.orderType || orderType;
    const qty = overrideParams?.quantity ?? parsedQty;
    const lev = overrideParams?.leverage ?? effectiveLeverage;
    const targetMode = overrideParams?.mode || accountMode;

    if (qty <= 0) {
      setFeedback({ ok: false, msg: 'Enter a positive order quantity.' });
      return;
    }

    const symTicker = tickers.find((t) => t.symbol === sym);
    const estPx = overrideParams ? symTicker?.price || refPrice : refPrice;
    const mCalc = calculateMarginAndLiquidation({
      side: pSide,
      entryPrice: estPx,
      quantity: qty,
      leverage: lev,
      maintenanceMarginRate: capability.maintenanceMarginRate,
    });
    const feeEst = mCalc.notionalUsd * (riskSettings.defaultFeePct / 100);
    const clientOrderId = makeId('cli');

    if (targetMode === 'DEMO') {
      const warnings: string[] = [];
      if (account.tradingHalted && (int === 'OPEN_LONG' || int === 'ADD_LONG' || int === 'OPEN_SHORT' || int === 'ADD_SHORT')) {
        warnings.push(account.haltReason || 'Demo account trading is currently halted.');
      }
      if (lev > maxAllowedLeverage && (int === 'OPEN_LONG' || int === 'ADD_LONG' || int === 'OPEN_SHORT' || int === 'ADD_SHORT')) {
        setFeedback({
          ok: false,
          msg: `Requested leverage (${lev}x) exceeds Risk Management cap (${maxAllowedLeverage}x).`,
        });
        return;
      }
      setPreviewModal({
        open: true,
        mode: 'DEMO',
        symbol: sym,
        positionSide: pSide,
        intent: int,
        exchangeSide: exSide,
        orderType: oType,
        quantity: qty,
        leverage: lev,
        estimatedPrice: estPx,
        estimatedNotionalUsd: mCalc.notionalUsd,
        requiredMarginUsd:
          int === 'OPEN_LONG' || int === 'ADD_LONG' || int === 'OPEN_SHORT' || int === 'ADD_SHORT'
            ? mCalc.requiredMarginUsd
            : 0,
        estimatedFeeUsd: feeEst,
        liquidationPrice:
          int === 'OPEN_LONG' || int === 'ADD_LONG' || int === 'OPEN_SHORT' || int === 'ADD_SHORT'
            ? mCalc.liquidationPrice
            : null,
        warnings,
        clientOrderId,
      });
      return;
    }

    // REAL mode: server-side capability + balance + risk gate check
    setSubmitting(true);
    try {
      const res = await authedFetch('/api/real/orders/preview', {
        method: 'POST',
        body: JSON.stringify({
          connectionId: activeRealConn?.id,
          symbol: sym,
          side: exSide,
          positionSide: pSide,
          intent: int,
          leverage: lev,
          type: oType,
          quantity: qty,
          limitPrice: parsedLimit,
          triggerPrice: parsedTrigger,
          ocoTargetPrice: parsedOcoTarget,
          ocoStopPrice: parsedOcoStop,
          riskSettings,
        }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        warnings?: string[];
        estimatedPrice?: number;
        estimatedNotionalUsd?: number;
        connection?: BrokerConnectionSummary;
      };
      if (!res.ok || !data.ok) {
        setFeedback({ ok: false, msg: data.error || 'Real pre-trade validation failed.' });
        return;
      }
      setRealAckChecked(false);
      setRealConfirmWord('');
      setPreviewModal({
        open: true,
        mode: 'REAL',
        symbol: sym,
        positionSide: pSide,
        intent: int,
        exchangeSide: exSide,
        orderType: oType,
        quantity: qty,
        leverage: lev,
        estimatedPrice: data.estimatedPrice || estPx,
        estimatedNotionalUsd: data.estimatedNotionalUsd || mCalc.notionalUsd,
        requiredMarginUsd: mCalc.notionalUsd,
        estimatedFeeUsd: feeEst,
        liquidationPrice: null,
        warnings: data.warnings || [],
        connection: data.connection,
        clientOrderId,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        msg: err instanceof Error ? err.message : 'Unable to validate real order.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmSubmit = async () => {
    if (!previewModal) return;
    setSubmitting(true);
    setFeedback(null);
    try {
      if (previewModal.mode === 'DEMO') {
        const isOpen =
          previewModal.intent === 'OPEN_LONG' ||
          previewModal.intent === 'ADD_LONG' ||
          previewModal.intent === 'OPEN_SHORT' ||
          previewModal.intent === 'ADD_SHORT';
        const res = await onPlaceDemoOrder({
          symbol: previewModal.symbol,
          side: previewModal.exchangeSide,
          positionSide: previewModal.positionSide,
          intent: previewModal.intent,
          leverage: previewModal.leverage,
          type: previewModal.orderType,
          quantity: previewModal.quantity,
          limitPrice:
            previewModal.orderType === 'LIMIT' || previewModal.orderType === 'STOP_LIMIT'
              ? parsedLimit
              : null,
          triggerPrice:
            previewModal.orderType === 'STOP_MARKET' ||
            previewModal.orderType === 'STOP_LIMIT' ||
            previewModal.orderType === 'TAKE_PROFIT'
              ? parsedTrigger
              : null,
          ocoTargetPrice: previewModal.orderType === 'OCO' ? parsedOcoTarget : null,
          ocoStopPrice: previewModal.orderType === 'OCO' ? parsedOcoStop : null,
          stopLoss: isOpen ? parsedSl : null,
          takeProfit: isOpen ? parsedTp : null,
          reason: `Order Desk ${previewModal.orderType} ${previewModal.intent}`,
        });
        if (res.success) {
          setFeedback({
            ok: true,
            msg:
              res.order?.status === 'PENDING'
                ? `DEMO ${previewModal.intent.replace(/_/g, ' ')} queued (${res.order.id}).`
                : `DEMO ${previewModal.intent.replace(/_/g, ' ')} filled ${formatQty(previewModal.quantity)} ${previewModal.symbol} @ ${formatPrice(res.order?.filledPrice || previewModal.estimatedPrice)}.`,
          });
          setQuantity('');
          setUsdValue('');
          setPreviewModal(null);
        } else {
          setFeedback({ ok: false, msg: res.error || 'Demo order rejected.' });
          setPreviewModal(null);
        }
      } else {
        const res = await onExecuteRealOrder({
          connectionId: previewModal.connection?.id,
          clientOrderId: previewModal.clientOrderId,
          symbol: previewModal.symbol,
          side: previewModal.exchangeSide,
          positionSide: previewModal.positionSide,
          intent: previewModal.intent,
          leverage: previewModal.leverage,
          type: previewModal.orderType,
          quantity: previewModal.quantity,
          limitPrice:
            previewModal.orderType === 'LIMIT' || previewModal.orderType === 'STOP_LIMIT'
              ? parsedLimit
              : null,
          triggerPrice:
            previewModal.orderType === 'STOP_MARKET' ||
            previewModal.orderType === 'STOP_LIMIT' ||
            previewModal.orderType === 'TAKE_PROFIT'
              ? parsedTrigger
              : null,
          ocoTargetPrice: previewModal.orderType === 'OCO' ? parsedOcoTarget : null,
          ocoStopPrice: previewModal.orderType === 'OCO' ? parsedOcoStop : null,
          confirmedRealMoney: true,
        });
        if (res.ok) {
          setFeedback({
            ok: true,
            msg: `REAL ${previewModal.intent.replace(/_/g, ' ')} submitted to ${previewModal.connection?.provider} (${previewModal.connection?.environment}).`,
          });
          setQuantity('');
          setUsdValue('');
          setPreviewModal(null);
        } else {
          setFeedback({ ok: false, msg: res.error || 'Real broker order failed.' });
          setPreviewModal(null);
        }
      }
    } finally {
      setSubmitting(false);
    }
  };

  const demoPending = demoOrders.filter((o) => o.status === 'PENDING');
  const realOpen = realSnapshot?.openOrders || [];
  const realRecent = realSnapshot?.recentOrders || [];

  const liveNeedsConfirmWord = previewModal?.connection?.environment === 'LIVE';
  const canConfirmReal =
    realAckChecked && (!liveNeedsConfirmWord || realConfirmWord.trim() === 'CONFIRM');

  return (
    <div className="space-y-6">
      {/* Mode Banner */}
      <section
        className={`flex flex-wrap items-center justify-between gap-4 rounded-md border p-4 ${
          accountMode === 'DEMO'
            ? 'border-amber-500/40 bg-amber-500/10'
            : activeRealConn
              ? 'border-emerald-500/40 bg-emerald-500/10'
              : 'border-red-500/40 bg-red-500/10'
        }`}
      >
        <div className="flex items-start gap-3">
          {accountMode === 'DEMO' ? (
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
          ) : activeRealConn ? (
            <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
          ) : (
            <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-red-500" />
          )}
          <div>
            <div className="text-xs font-bold uppercase tracking-wide text-slate-900 dark:text-white">
              {accountMode === 'DEMO'
                ? 'DEMO TWO-WAY ORDER DESK — $100,000 VIRTUAL CAPITAL (NO REAL FUNDS)'
                : activeRealConn
                  ? `REAL BROKER EXECUTION — ${activeRealConn.provider} (${activeRealConn.environment}) · ${activeRealConn.maskedKeyLast4}`
                  : 'REAL ORDER DESK — NO ACTIVE VERIFIED BROKER EXECUTION ENABLED'}
            </div>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300">
              {accountMode === 'DEMO'
                ? `Isolated Long & Short margin ledger. Free cash: ${formatUsd(account.availableCash)} · Used margin: ${formatUsd(account.usedMargin)}.`
                : activeRealConn
                  ? 'Orders placed in REAL mode route server-side via encrypted vault credentials with pre-trade capability checks and immutable audit logging.'
                  : 'Connect a withdrawal-disabled broker key and explicitly activate live trading in Account Connections before submitting real orders.'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex rounded-md border border-slate-300 bg-white p-0.5 text-xs dark:border-[#1E2533] dark:bg-[#10141C]">
            {(['DEMO', 'REAL'] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => onChangeMode(m)}
                className={`rounded px-3 py-1 font-semibold ${
                  accountMode === m
                    ? m === 'REAL'
                      ? 'bg-emerald-600 text-white'
                      : 'bg-amber-600 text-white'
                    : 'text-slate-500'
                }`}
              >
                {m} MODE
              </button>
            ))}
          </div>
          {accountMode === 'REAL' && (
            <button
              type="button"
              onClick={() => onNavigate('connections')}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <Link2 className="h-3.5 w-3.5" />
              <span>Connections</span>
            </button>
          )}
        </div>
      </section>

      {/* Ticket + Open Orders */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Two-Way Unified Order Ticket */}
        <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-4">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
              <ClipboardList className="h-4 w-4 text-blue-500" />
              <span>Two-Way Order Ticket ({accountMode})</span>
            </h2>
            {ticker && (
              <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                {formatPrice(ticker.price)}
              </span>
            )}
          </div>

          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-slate-500">Trading Pair</label>
                <select
                  value={selectedSymbol}
                  onChange={(e) => onSelectSymbol(e.target.value as TradingPair)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-semibold dark:border-[#1E2533] dark:bg-[#161B26]"
                >
                  {SUPPORTED_PAIRS.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Direction</label>
                <div className="grid grid-cols-2 gap-1 rounded bg-slate-100 p-1 dark:bg-[#161B26]">
                  <button
                    type="button"
                    onClick={() => setPositionSide('LONG')}
                    className={`rounded py-1 font-bold ${
                      positionSide === 'LONG' ? 'bg-emerald-600 text-white' : 'text-slate-500'
                    }`}
                  >
                    LONG
                  </button>
                  <button
                    type="button"
                    disabled={!capability.shortSupported}
                    onClick={() => setPositionSide('SHORT')}
                    className={`rounded py-1 font-bold disabled:cursor-not-allowed disabled:opacity-40 ${
                      positionSide === 'SHORT' ? 'bg-red-600 text-white' : 'text-slate-500'
                    }`}
                  >
                    SHORT
                  </button>
                </div>
              </div>
            </div>

            {accountMode === 'REAL' && !capability.shortSupported && (
              <div className="rounded border border-amber-500/40 bg-amber-500/10 p-2 text-[11px] text-amber-500">
                {capability.provider} is Spot-only: Short selling is disabled. Switch to DEMO mode or connect a margin/derivatives broker to trade short.
              </div>
            )}

            {/* Open/Add vs Reduce/Close */}
            <div className="grid grid-cols-2 gap-1 rounded bg-slate-100 p-1 dark:bg-[#161B26]">
              <button
                type="button"
                onClick={() => setActionMode('OPEN_ADD')}
                className={`rounded py-1.5 font-semibold ${
                  actionMode === 'OPEN_ADD'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                {activeExistingQty > 0 ? `Add to ${positionSide}` : `Open ${positionSide}`}
              </button>
              <button
                type="button"
                disabled={activeExistingQty <= 0}
                onClick={() => setActionMode('REDUCE_CLOSE')}
                className={`rounded py-1.5 font-semibold disabled:cursor-not-allowed disabled:opacity-40 ${
                  actionMode === 'REDUCE_CLOSE'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                Reduce / Close {positionSide}
              </button>
            </div>

            <div>
              <label className="mb-1 block text-slate-500">
                Supported Order Types ({capability.provider})
              </label>
              <div className="grid grid-cols-3 gap-1 rounded bg-slate-100 p-1 dark:bg-[#161B26]">
                {supportedOrderTypes.map((ot) => (
                  <button
                    key={ot.id}
                    type="button"
                    onClick={() => setOrderType(ot.id)}
                    className={`rounded py-1 text-[11px] font-medium ${
                      orderType === ot.id
                        ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                        : 'text-slate-500'
                    }`}
                  >
                    {ot.label}
                  </button>
                ))}
              </div>
            </div>

            {capability.marginSupported && actionMode === 'OPEN_ADD' && (
              <div>
                <div className="mb-1 flex items-center justify-between text-slate-500">
                  <span>Leverage (Max {maxAllowedLeverage}x)</span>
                  <span className="font-mono font-semibold text-blue-500">{leverage}x</span>
                </div>
                <div className="grid grid-cols-5 gap-1">
                  {LEVERAGE_CHOICES.filter((l) => l <= capability.maxLeverage).map((lev) => (
                    <button
                      key={lev}
                      type="button"
                      disabled={lev > maxAllowedLeverage}
                      onClick={() => setLeverage(lev)}
                      className={`rounded border py-1 font-mono text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-35 ${
                        leverage === lev
                          ? 'border-blue-500 bg-blue-600 text-white'
                          : 'border-slate-200 text-slate-600 hover:bg-slate-100 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]'
                      }`}
                    >
                      {lev}x
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(orderType === 'STOP_MARKET' || orderType === 'STOP_LIMIT' || orderType === 'TAKE_PROFIT') && (
              <div>
                <label className="mb-1 block text-slate-500">Trigger Price (USD)</label>
                <input
                  type="number"
                  step="any"
                  value={triggerPrice}
                  onChange={(e) => setTriggerPrice(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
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
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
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
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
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
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-slate-500">
                  Quantity ({selectedSymbol.replace('/USDT', '')})
                </label>
                <input
                  type="number"
                  step="any"
                  value={quantity}
                  onChange={(e) => handleQtyChange(e.target.value)}
                  placeholder="0.0000"
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Position Value (USD)</label>
                <input
                  type="number"
                  step="any"
                  value={usdValue}
                  onChange={(e) => handleUsdChange(e.target.value)}
                  placeholder="0.00"
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
            </div>

            {accountMode === 'DEMO' && actionMode === 'OPEN_ADD' && (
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
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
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
                    className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
              </div>
            )}

            {/* Pre-order Summary Box */}
            <div className="space-y-1 rounded border border-slate-200 bg-slate-50 p-3 text-[11px] dark:border-[#1E2533] dark:bg-[#131822]">
              <div className="flex justify-between">
                <span className="text-slate-500">Intent / Exchange Side</span>
                <span className="font-mono font-semibold">
                  {derivedIntent.replace(/_/g, ' ')} ({exchangeSide})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Entry Price</span>
                <span className="font-mono tabular-nums">{formatPrice(refPrice)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Position Value</span>
                <span className="font-mono tabular-nums">{formatUsd(marginPreview.notionalUsd)}</span>
              </div>
              {actionMode === 'OPEN_ADD' && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Required Margin ({effectiveLeverage}x)</span>
                  <span className="font-mono font-semibold text-blue-500">
                    {formatUsd(marginPreview.requiredMarginUsd)}
                  </span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-500">Est. Fees</span>
                <span className="font-mono tabular-nums">{formatUsd(estFee)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Available Balance</span>
                <span className="font-mono tabular-nums">
                  {accountMode === 'DEMO'
                    ? formatUsd(account.availableCash)
                    : realSnapshot?.buyingPowerUsd !== null && realSnapshot?.buyingPowerUsd !== undefined
                      ? formatUsd(realSnapshot.buyingPowerUsd)
                      : '—'}
                </span>
              </div>
              {actionMode === 'OPEN_ADD' && marginPreview.liquidationPrice !== null && (
                <div className="flex justify-between text-amber-500">
                  <span>Est. Liquidation Price</span>
                  <span className="font-mono font-semibold">
                    {formatPrice(marginPreview.liquidationPrice)}
                  </span>
                </div>
              )}
              {rrRatio !== null && (
                <div className="flex justify-between text-emerald-500">
                  <span>Risk / Reward</span>
                  <span className="font-mono font-semibold">1 : {rrRatio.toFixed(2)}</span>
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

            <button
              type="button"
              disabled={submitting || parsedQty <= 0 || (accountMode === 'REAL' && !activeRealConn)}
              onClick={() => void openPreTradePreview()}
              className={`w-full rounded py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-40 ${
                positionSide === 'LONG'
                  ? 'bg-emerald-600 hover:bg-emerald-700'
                  : 'bg-red-600 hover:bg-red-700'
              }`}
            >
              {submitting
                ? 'Validating...'
                : `Preview ${accountMode} ${derivedIntent.replace(/_/g, ' ')}`}
            </button>

            <div className="border-t border-slate-200 pt-2 dark:border-[#1E2533]">
              <button
                type="button"
                onClick={() => setShowRulesDrawer((v) => !v)}
                className="flex w-full items-center justify-between text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:hover:text-slate-200"
              >
                <span className="inline-flex items-center gap-1.5">
                  <BookOpen className="h-3.5 w-3.5 text-blue-500" />
                  <span>Market &amp; Regulatory Rules ({capability.assetClass})</span>
                </span>
                {showRulesDrawer ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
              {showRulesDrawer && (
                <div className="mt-2 space-y-2 rounded border border-slate-200 bg-slate-50 p-2.5 text-[11px] dark:border-[#1E2533] dark:bg-[#131822]">
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-white">{capability.marketLabel}</div>
                    <div className="text-slate-500">{capability.settlementRules}</div>
                  </div>
                  {REFERENCE_MARKET_CAPABILITIES.map((ref) => (
                    <div key={ref.symbol} className="border-t border-slate-200 pt-1.5 text-[10px] text-slate-500 dark:border-[#1E2533]">
                      <strong className="text-slate-700 dark:text-slate-300">{ref.marketLabel}:</strong>{' '}
                      {ref.regulatoryRestrictions[0]}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>

        {/* Open & Recent Orders (Strict Mode Segregation) */}
        <section className="space-y-6 xl:col-span-8">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                {accountMode === 'DEMO'
                  ? `Pending Demo Orders (${demoPending.length})`
                  : `Open Broker Orders (${realOpen.length})`}
              </h3>
              {accountMode === 'REAL' && (
                <button
                  type="button"
                  disabled={reconciling}
                  onClick={async () => {
                    setReconciling(true);
                    await onReconcileRealOrders();
                    setReconciling(false);
                  }}
                  className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium hover:bg-slate-50 dark:border-[#1E2533] dark:hover:bg-[#161B26]"
                >
                  <RefreshCw className={`h-3 w-3 ${reconciling ? 'animate-spin' : ''}`} />
                  <span>Reconcile Status</span>
                </button>
              )}
            </div>

            {accountMode === 'DEMO' ? (
              demoPending.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No resting or conditional DEMO orders currently active.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                        <th className="py-2">Pair</th>
                        <th className="py-2">Intent / Type</th>
                        <th className="py-2 text-right">Qty</th>
                        <th className="py-2 text-right">Trigger / Limit</th>
                        <th className="py-2 text-right">Created</th>
                        <th className="py-2 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                      {demoPending.map((o) => (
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
                            </span>{' '}
                            <span className="font-mono text-[11px] text-slate-500">{o.type}</span>
                          </td>
                          <td className="py-2.5 text-right font-mono tabular-nums">{formatQty(o.quantity)}</td>
                          <td className="py-2.5 text-right font-mono tabular-nums text-[11px]">
                            {o.type === 'OCO'
                              ? `TP ${formatPrice(o.ocoTargetPrice || 0)} / SL ${formatPrice(o.ocoStopPrice || 0)}`
                              : [
                                  o.triggerPrice ? `Trig ${formatPrice(o.triggerPrice)}` : null,
                                  o.limitPrice ? `Lim ${formatPrice(o.limitPrice)}` : null,
                                ]
                                  .filter(Boolean)
                                  .join(' · ') || '—'}
                          </td>
                          <td className="py-2.5 text-right font-mono text-[11px] text-slate-500">
                            {formatDateTime(o.createdAt)}
                          </td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => void onCancelDemoOrder(o.id, o.symbol)}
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
              )
            ) : realOpen.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                {realSnapshot?.connected
                  ? 'No open orders on connected broker account.'
                  : realSnapshot?.error || 'Connect an exchange account to view open real orders.'}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                      <th className="py-2">Order ID</th>
                      <th className="py-2">Pair</th>
                      <th className="py-2">Side / Type</th>
                      <th className="py-2 text-right">Qty</th>
                      <th className="py-2 text-right">Price</th>
                      <th className="py-2 text-right">Status</th>
                      <th className="py-2 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                    {realOpen.map((o) => (
                      <tr key={o.orderId}>
                        <td className="py-2.5 font-mono text-[11px] text-slate-500">{o.orderId.slice(0, 12)}</td>
                        <td className="py-2.5 font-semibold">{o.symbol}</td>
                        <td className="py-2.5">
                          <span className={o.side === 'BUY' ? 'font-semibold text-emerald-500' : 'font-semibold text-red-500'}>
                            {o.side}
                          </span>{' '}
                          <span className="font-mono text-[11px] text-slate-500">{o.type}</span>
                        </td>
                        <td className="py-2.5 text-right font-mono tabular-nums">{formatQty(o.quantity)}</td>
                        <td className="py-2.5 text-right font-mono tabular-nums">
                          {o.price ? formatPrice(o.price) : o.stopPrice ? `Trig ${formatPrice(o.stopPrice)}` : 'Market'}
                        </td>
                        <td className="py-2.5 text-right font-mono text-[11px] text-blue-500">{o.status}</td>
                        <td className="py-2.5 text-right">
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await onCancelRealOrder(o.orderId, o.symbol);
                              setFeedback({
                                ok: res.ok,
                                msg: res.ok ? `Cancelled broker order ${o.orderId}` : res.error || 'Cancel failed.',
                              });
                            }}
                            className="rounded border border-red-500/40 px-2 py-0.5 text-[11px] text-red-500 hover:bg-red-500/10"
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

          {/* Order Execution Ledger */}
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
              {accountMode === 'DEMO'
                ? `Demo Order History (${demoOrders.length})`
                : `Real Broker Order History (${realRecent.length})`}
            </h3>
            {accountMode === 'DEMO' ? (
              demoOrders.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">No demo orders submitted yet.</p>
              ) : (
                <div className="max-h-96 overflow-x-auto overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                        <th className="py-2">Pair</th>
                        <th className="py-2">Intent / Lev</th>
                        <th className="py-2">Type</th>
                        <th className="py-2">Status</th>
                        <th className="py-2 text-right">Qty</th>
                        <th className="py-2 text-right">Fill / Target</th>
                        <th className="py-2 text-right">Fee</th>
                        <th className="py-2 text-right">Time</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                      {demoOrders.slice(0, 60).map((o) => (
                        <tr key={o.id}>
                          <td className="py-2 font-semibold">{o.symbol}</td>
                          <td className="py-2">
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
                          <td className="py-2 font-mono text-[11px] text-slate-500">{o.type}</td>
                          <td className="py-2 font-mono text-[11px]">
                            <span
                              className={
                                o.status === 'FILLED'
                                  ? 'text-emerald-500'
                                  : o.status === 'PENDING'
                                    ? 'text-amber-500'
                                    : 'text-slate-500'
                              }
                            >
                              {o.status}
                            </span>
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums">{formatQty(o.quantity)}</td>
                          <td className="py-2 text-right font-mono tabular-nums">
                            {formatPrice(o.filledPrice ?? o.limitPrice ?? o.triggerPrice ?? o.requestedPrice)}
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums text-slate-500">{formatUsd(o.fee)}</td>
                          <td className="py-2 text-right font-mono text-[11px] text-slate-500">
                            {formatDateTime(o.filledAt || o.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : realRecent.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-500">
                No historical broker orders returned for this connection.
              </p>
            ) : (
              <div className="max-h-96 overflow-x-auto overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                      <th className="py-2">Order ID</th>
                      <th className="py-2">Pair</th>
                      <th className="py-2">Side / Type</th>
                      <th className="py-2">Status</th>
                      <th className="py-2 text-right">Filled / Qty</th>
                      <th className="py-2 text-right">Price</th>
                      <th className="py-2 text-right">Updated</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                    {realRecent.map((o) => (
                      <tr key={o.orderId}>
                        <td className="py-2 font-mono text-[11px] text-slate-500">{o.orderId.slice(0, 12)}</td>
                        <td className="py-2 font-semibold">{o.symbol}</td>
                        <td className="py-2">
                          <span className={o.side === 'BUY' ? 'font-semibold text-emerald-500' : 'font-semibold text-red-500'}>
                            {o.side}
                          </span>{' '}
                          <span className="font-mono text-[11px] text-slate-500">{o.type}</span>
                        </td>
                        <td className="py-2 font-mono text-[11px]">{o.status}</td>
                        <td className="py-2 text-right font-mono tabular-nums">
                          {formatQty(o.filledQty)} / {formatQty(o.quantity)}
                        </td>
                        <td className="py-2 text-right font-mono tabular-nums">
                          {o.price ? formatPrice(o.price) : 'Market'}
                        </td>
                        <td className="py-2 text-right font-mono text-[11px] text-slate-500">
                          {formatDateTime(o.updatedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Unified Segregated Position Management */}
      <PositionManagementTable
        demoHoldings={holdings}
        realPositions={realSnapshot?.positions || []}
        realProvider={activeRealConn?.provider || realSnapshot?.provider || null}
        modeFilterDefault={accountMode}
        onSelectSymbol={onSelectSymbol}
        onQuickCloseDemo={async ({ symbol, side, quantity: closeQty, isFull }) => {
          const intent: OrderIntent =
            side === 'LONG'
              ? isFull
                ? 'CLOSE_LONG'
                : 'REDUCE_LONG'
              : isFull
                ? 'CLOSE_SHORT'
                : 'REDUCE_SHORT';
          const res = await onPlaceDemoOrder({
            symbol,
            side: deriveExchangeSideFromIntent(intent),
            positionSide: side,
            intent,
            type: 'MARKET',
            quantity: closeQty,
            reason: isFull ? `Order Desk Close 100% ${side}` : `Order Desk Reduce ${side}`,
          });
          setFeedback({
            ok: res.success,
            msg: res.success
              ? `DEMO ${intent.replace(/_/g, ' ')} executed for ${formatQty(closeQty)} ${symbol}.`
              : res.error || 'Demo close failed.',
          });
        }}
        onQuickCloseReal={({ symbol, side, quantity: closeQty, isFull }) => {
          const intent: OrderIntent =
            side === 'LONG'
              ? isFull
                ? 'CLOSE_LONG'
                : 'REDUCE_LONG'
              : isFull
                ? 'CLOSE_SHORT'
                : 'REDUCE_SHORT';
          void openPreTradePreview({
            symbol,
            positionSide: side,
            intent,
            orderType: 'MARKET',
            quantity: closeQty,
            leverage: 1,
            mode: 'REAL',
          });
        }}
      />

      {/* Pre-Trade Preview & Confirmation Modal */}
      {previewModal?.open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-md border border-slate-200 bg-white p-6 shadow-2xl dark:border-[#1E2533] dark:bg-[#10141C]">
            <h4 className="font-display text-base font-bold text-slate-900 dark:text-white">
              {previewModal.mode === 'REAL'
                ? 'Confirm Live Broker Order'
                : 'Confirm Simulated Demo Order'}
            </h4>
            <p className="mt-1 text-xs text-slate-500">
              {previewModal.mode === 'REAL'
                ? `Submitting directly to ${previewModal.connection?.provider} (${previewModal.connection?.environment}).`
                : 'Executing exclusively on your $100,000 virtual paper account.'}
            </p>

            <div className="mt-4 space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-xs dark:border-[#1E2533] dark:bg-[#131822]">
              <div className="flex justify-between">
                <span className="text-slate-500">Pair / Intent / Type</span>
                <span className="font-semibold">
                  {previewModal.symbol} · {previewModal.intent.replace(/_/g, ' ')} · {previewModal.orderType}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Direction / Leverage</span>
                <span className="font-mono font-semibold">
                  {previewModal.positionSide} · {previewModal.leverage}x ({previewModal.exchangeSide})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Quantity</span>
                <span className="font-mono">{formatQty(previewModal.quantity)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Est. Price</span>
                <span className="font-mono">{formatPrice(previewModal.estimatedPrice)}</span>
              </div>
              <div className="flex justify-between font-semibold">
                <span className="text-slate-500">Position Value</span>
                <span className="font-mono">{formatUsd(previewModal.estimatedNotionalUsd)}</span>
              </div>
              {previewModal.requiredMarginUsd > 0 && (
                <div className="flex justify-between">
                  <span className="text-slate-500">Required Margin</span>
                  <span className="font-mono text-blue-500">{formatUsd(previewModal.requiredMarginUsd)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="text-slate-500">Est. Fee</span>
                <span className="font-mono">{formatUsd(previewModal.estimatedFeeUsd)}</span>
              </div>
              {previewModal.liquidationPrice !== null && (
                <div className="flex justify-between text-amber-500">
                  <span>Est. Liquidation Price</span>
                  <span className="font-mono font-semibold">{formatPrice(previewModal.liquidationPrice)}</span>
                </div>
              )}
              <div className="flex justify-between text-[11px] text-slate-500">
                <span>Idempotency Key</span>
                <span className="font-mono">{previewModal.clientOrderId}</span>
              </div>
            </div>

            {previewModal.warnings.length > 0 && (
              <div className="mt-3 space-y-1.5 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-[11px] text-amber-500">
                {previewModal.warnings.map((w, i) => (
                  <div key={i} className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}

            {previewModal.mode === 'REAL' && (
              <div className="mt-4 space-y-3 text-xs">
                <label className="flex items-start gap-2 text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={realAckChecked}
                    onChange={(e) => setRealAckChecked(e.target.checked)}
                    className="mt-0.5 h-4 w-4 accent-emerald-600"
                  />
                  <span>
                    I confirm I have verified the symbol, direction, quantity, and order type for execution on{' '}
                    <strong>{previewModal.connection?.provider}</strong>.
                  </span>
                </label>

                {liveNeedsConfirmWord && (
                  <div>
                    <label className="mb-1 block text-[11px] text-slate-500">
                      Type <strong className="text-red-500">CONFIRM</strong> to submit LIVE order:
                    </label>
                    <input
                      type="text"
                      value={realConfirmWord}
                      onChange={(e) => setRealConfirmWord(e.target.value)}
                      placeholder="CONFIRM"
                      className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewModal(null)}
                className="rounded border border-slate-200 px-4 py-2 text-xs font-medium dark:border-[#1E2533]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting || (previewModal.mode === 'REAL' && !canConfirmReal)}
                onClick={() => void handleConfirmSubmit()}
                className={`rounded px-4 py-2 text-xs font-semibold text-white disabled:opacity-40 ${
                  previewModal.mode === 'REAL'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-blue-600 hover:bg-blue-700'
                }`}
              >
                {submitting ? 'Submitting...' : 'Confirm & Submit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
