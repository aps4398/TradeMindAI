import { useEffect, useState } from 'react';
import { CheckCircle2, ShieldAlert, XCircle } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type AccountState,
  type Candle,
  type DataSource,
  type Holding,
  type OrderBookSnapshot,
  type OrderRecord,
  type RiskSettings,
  type TickerSnapshot,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import { CandlestickTerminalChart } from '../components/TradingCharts.tsx';
import { formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface TradingTerminalViewProps {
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
    type: 'MARKET' | 'LIMIT';
    quantity: number;
    limitPrice?: number | null;
    stopLoss?: number | null;
    takeProfit?: number | null;
    reason?: string;
  }) => Promise<{ success: boolean; error?: string; order?: OrderRecord }>;
  onCancelOrder: (id: string) => Promise<void>;
  onUpdateBrackets: (symbol: TradingPair, stopLoss: number | null, takeProfit: number | null) => Promise<void>;
}

export function TradingTerminalView({
  tickers,
  selectedSymbol,
  onSelectSymbol,
  account,
  holdings,
  orders,
  riskSettings,
  onPlaceOrder,
  onCancelOrder,
  onUpdateBrackets,
}: TradingTerminalViewProps) {
  const [timeframe, setTimeframe] = useState<Timeframe>('15m');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [candleSource, setCandleSource] = useState<DataSource>('BINANCE_LIVE');
  const [orderBook, setOrderBook] = useState<OrderBookSnapshot | null>(null);

  // Order Ticket State
  const [side, setSide] = useState<'BUY' | 'SELL'>('BUY');
  const [orderType, setOrderType] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [limitPrice, setLimitPrice] = useState('');
  const [quantity, setQuantity] = useState('');
  const [usdAmount, setUsdAmount] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Bracket edit state
  const [editingSymbol, setEditingSymbol] = useState<TradingPair | null>(null);
  const [editSl, setEditSl] = useState('');
  const [editTp, setEditTp] = useState('');

  const ticker = tickers.find((t) => t.symbol === selectedSymbol) || tickers[0];
  const holding = holdings.find((h) => h.symbol === selectedSymbol);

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

  // Reset limit price suggestion when changing pair
  useEffect(() => {
    if (ticker) {
      setLimitPrice(String(ticker.price));
    }
    setConfirming(false);
    setFeedback(null);
  }, [selectedSymbol]);

  const refPrice =
    orderType === 'LIMIT' && Number(limitPrice) > 0 ? Number(limitPrice) : ticker?.price || 0;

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

  const handleQuickSize = (pct: number) => {
    if (refPrice <= 0) return;
    if (side === 'BUY') {
      // Cap at maxPositionExposurePct or available cash
      const maxExposureUsd = Math.max(
        0,
        (riskSettings.maxPositionExposurePct / 100) * account.totalEquity -
          (holding?.marketValue || 0)
      );
      const maxCashAfterFee = account.availableCash / (1 + riskSettings.defaultFeePct / 100);
      const budget = Math.min(maxCashAfterFee, maxExposureUsd) * (pct / 100);
      setUsdAmount(budget.toFixed(2));
      setQuantity((budget / refPrice).toFixed(6));
    } else if (holding) {
      const qty = holding.quantity * (pct / 100);
      setQuantity(qty.toFixed(6));
      setUsdAmount((qty * refPrice).toFixed(2));
    }
  };

  const parsedQty = Number(quantity) || 0;
  const slippagePct = orderType === 'MARKET' ? riskSettings.defaultSlippagePct : 0;
  const estExecPrice =
    orderType === 'LIMIT'
      ? refPrice
      : side === 'BUY'
        ? refPrice * (1 + slippagePct / 100)
        : refPrice * (1 - slippagePct / 100);
  const estNotional = parsedQty * estExecPrice;
  const estFee = estNotional * (riskSettings.defaultFeePct / 100);
  const estTotal = side === 'BUY' ? estNotional + estFee : Math.max(0, estNotional - estFee);

  const parsedSl = stopLoss ? Number(stopLoss) : null;
  const parsedTp = takeProfit ? Number(takeProfit) : null;
  const riskUsd =
    side === 'BUY' && parsedSl && parsedSl < estExecPrice
      ? parsedQty * (estExecPrice - parsedSl)
      : null;
  const rewardUsd =
    side === 'BUY' && parsedTp && parsedTp > estExecPrice
      ? parsedQty * (parsedTp - estExecPrice)
      : null;
  const rrRatio = riskUsd && rewardUsd && riskUsd > 0 ? rewardUsd / riskUsd : null;

  const handleConfirmExecute = async () => {
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await onPlaceOrder({
        symbol: selectedSymbol,
        side,
        type: orderType,
        quantity: parsedQty,
        limitPrice: orderType === 'LIMIT' ? Number(limitPrice) : null,
        stopLoss: parsedSl,
        takeProfit: parsedTp,
        reason: `Terminal ${orderType} ${side}`,
      });
      if (res.success) {
        setFeedback({
          ok: true,
          msg:
            res.order?.status === 'PENDING'
              ? `Limit ${side} placed @ ${formatPrice(Number(limitPrice))}.`
              : `${side} filled ${formatQty(parsedQty)} ${selectedSymbol} @ ${formatPrice(res.order?.filledPrice || estExecPrice)}.`,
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

  return (
    <div className="space-y-6">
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
                <div className="text-[11px] text-slate-500">Data Feed</div>
                <div className="font-medium">
                  {ticker.dataSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated'}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="text-right font-mono text-xs tabular-nums">
          <div className="text-[11px] text-slate-500">Available Virtual Cash</div>
          <div className="font-semibold text-slate-900 dark:text-white">
            {formatUsd(account.availableCash)}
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
            height={360}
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
                      setOrderType('LIMIT');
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
                      setOrderType('LIMIT');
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

        {/* Simulated Order Ticket (3 cols) */}
        <div className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Simulated Order
            </h2>
            <span className="text-[11px] font-medium text-amber-500">Demo Only</span>
          </div>

          {account.tradingHalted && side === 'BUY' && (
            <div className="mb-3 flex items-start gap-2 rounded border border-red-500/40 bg-red-500/10 p-2.5 text-[11px] text-red-400">
              <ShieldAlert className="h-3.5 w-3.5 shrink-0 mt-0.5" />
              <span>{account.haltReason}</span>
            </div>
          )}

          {/* BUY / SELL Segmented Control */}
          <div className="grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1 dark:bg-[#161B26]">
            <button
              type="button"
              onClick={() => {
                setSide('BUY');
                setConfirming(false);
              }}
              className={`rounded py-1.5 text-xs font-semibold transition-colors ${
                side === 'BUY'
                  ? 'bg-emerald-600 text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Buy
            </button>
            <button
              type="button"
              onClick={() => {
                setSide('SELL');
                setConfirming(false);
              }}
              className={`rounded py-1.5 text-xs font-semibold transition-colors ${
                side === 'SELL'
                  ? 'bg-red-600 text-white'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              Sell
            </button>
          </div>

          {/* MARKET / LIMIT */}
          <div className="mt-3 grid grid-cols-2 gap-1 rounded-md bg-slate-100 p-1 dark:bg-[#161B26]">
            {(['MARKET', 'LIMIT'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setOrderType(t);
                  setConfirming(false);
                }}
                className={`rounded py-1 text-xs font-medium ${
                  orderType === t
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-[#1E2533] dark:text-white'
                    : 'text-slate-500'
                }`}
              >
                {t === 'MARKET' ? 'Market' : 'Limit'}
              </button>
            ))}
          </div>

          <div className="mt-3 space-y-3 text-xs">
            {orderType === 'LIMIT' && (
              <div>
                <label className="mb-1 block text-slate-500">Limit Price (USD)</label>
                <input
                  type="number"
                  step="any"
                  value={limitPrice}
                  onChange={(e) => setLimitPrice(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
            )}

            <div>
              <div className="mb-1 flex justify-between text-slate-500">
                <span>Quantity ({selectedSymbol.replace('/USDT', '')})</span>
                {side === 'SELL' && (
                  <span className="font-mono">Held: {formatQty(holding?.quantity || 0)}</span>
                )}
              </div>
              <input
                type="number"
                step="any"
                value={quantity}
                onChange={(e) => handleQtyChange(e.target.value)}
                placeholder="0.0000"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>

            <div>
              <label className="mb-1 block text-slate-500">Order Value (USD)</label>
              <input
                type="number"
                step="any"
                value={usdAmount}
                onChange={(e) => handleUsdChange(e.target.value)}
                placeholder="0.00"
                className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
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

            {side === 'BUY' && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block text-slate-500">Stop-Loss ($)</label>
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
                  <label className="mb-1 block text-slate-500">Take-Profit ($)</label>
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

            {/* Order Preview Box */}
            <div className="space-y-1.5 rounded border border-slate-200 bg-slate-50 p-3 text-[11px] dark:border-[#1E2533] dark:bg-[#131822]">
              <div className="flex justify-between">
                <span className="text-slate-500">Est. Exec Price</span>
                <span className="font-mono tabular-nums">{formatPrice(estExecPrice)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">
                  Sim Fee ({riskSettings.defaultFeePct}%)
                </span>
                <span className="font-mono tabular-nums">{formatUsd(estFee)}</span>
              </div>
              <div className="flex justify-between font-semibold text-slate-900 dark:text-white">
                <span>{side === 'BUY' ? 'Total Debit' : 'Net Proceeds'}</span>
                <span className="font-mono tabular-nums">{formatUsd(estTotal)}</span>
              </div>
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
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                )}
                <span>{feedback.msg}</span>
              </div>
            )}

            {!confirming ? (
              <button
                type="button"
                disabled={parsedQty <= 0}
                onClick={() => {
                  setFeedback(null);
                  setConfirming(true);
                }}
                className={`w-full rounded py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-40 ${
                  side === 'BUY'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-red-600 hover:bg-red-700'
                }`}
              >
                Preview {side} Order
              </button>
            ) : (
              <div className="space-y-2 rounded border border-blue-500/40 bg-blue-500/10 p-2.5">
                <p className="text-[11px] font-medium text-slate-800 dark:text-slate-200">
                  Confirm simulated {orderType} {side} of {formatQty(parsedQty)} {selectedSymbol}?
                </p>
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
                    disabled={submitting}
                    onClick={() => void handleConfirmExecute()}
                    className="rounded bg-blue-600 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                  >
                    {submitting ? 'Executing...' : 'Confirm Order'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Active Holdings & Pending Limit Orders */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Active Positions ({holdings.length})
          </h3>
          {holdings.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              No open positions. Submit a BUY order to open a simulated position.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                    <th className="py-2 font-medium">Asset</th>
                    <th className="py-2 text-right font-medium">Qty</th>
                    <th className="py-2 text-right font-medium">Avg Entry</th>
                    <th className="py-2 text-right font-medium">Unrealized P&amp;L</th>
                    <th className="py-2 text-right font-medium">SL / TP</th>
                    <th className="py-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                  {holdings.map((h) => (
                    <tr key={h.symbol}>
                      <td className="py-2.5 font-semibold">{h.symbol}</td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatQty(h.quantity)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatPrice(h.avgEntryPrice)}
                      </td>
                      <td
                        className={`py-2.5 text-right font-mono tabular-nums ${
                          h.unrealizedPnl >= 0 ? 'text-emerald-500' : 'text-red-500'
                        }`}
                      >
                        {formatUsd(h.unrealizedPnl, true)}
                      </td>
                      <td className="py-2.5 text-right font-mono text-[11px]">
                        {editingSymbol === h.symbol ? (
                          <div className="flex items-center justify-end gap-1">
                            <input
                              type="number"
                              step="any"
                              value={editSl}
                              onChange={(e) => setEditSl(e.target.value)}
                              placeholder="SL"
                              className="w-16 rounded border border-slate-300 px-1 py-0.5 dark:border-[#1E2533] dark:bg-[#161B26]"
                            />
                            <input
                              type="number"
                              step="any"
                              value={editTp}
                              onChange={(e) => setEditTp(e.target.value)}
                              placeholder="TP"
                              className="w-16 rounded border border-slate-300 px-1 py-0.5 dark:border-[#1E2533] dark:bg-[#161B26]"
                            />
                            <button
                              type="button"
                              onClick={async () => {
                                await onUpdateBrackets(
                                  h.symbol,
                                  editSl ? Number(editSl) : null,
                                  editTp ? Number(editTp) : null
                                );
                                setEditingSymbol(null);
                              }}
                              className="text-blue-500 font-semibold"
                            >
                              Save
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSymbol(h.symbol);
                              setEditSl(h.stopLoss ? String(h.stopLoss) : '');
                              setEditTp(h.takeProfit ? String(h.takeProfit) : '');
                            }}
                            className="text-slate-500 hover:text-blue-500"
                          >
                            {h.stopLoss ? formatPrice(h.stopLoss) : '—'} /{' '}
                            {h.takeProfit ? formatPrice(h.takeProfit) : '—'}
                          </button>
                        )}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() =>
                            void onPlaceOrder({
                              symbol: h.symbol,
                              side: 'SELL',
                              type: 'MARKET',
                              quantity: h.quantity,
                              reason: 'Manual Close All',
                            })
                          }
                          className="rounded border border-red-500/40 px-2 py-0.5 text-[11px] font-medium text-red-500 hover:bg-red-500/10"
                        >
                          Close
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Pending Limit Orders ({pendingOrders.length})
          </h3>
          {pendingOrders.length === 0 ? (
            <p className="py-6 text-center text-xs text-slate-500">
              No pending limit orders waiting for price trigger.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                    <th className="py-2 font-medium">Pair</th>
                    <th className="py-2 font-medium">Side</th>
                    <th className="py-2 text-right font-medium">Qty</th>
                    <th className="py-2 text-right font-medium">Limit Price</th>
                    <th className="py-2 text-right font-medium">Created</th>
                    <th className="py-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                  {pendingOrders.map((o) => (
                    <tr key={o.id}>
                      <td className="py-2.5 font-semibold">{o.symbol}</td>
                      <td className={`py-2.5 font-semibold ${o.side === 'BUY' ? 'text-emerald-500' : 'text-red-500'}`}>
                        {o.side}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {formatQty(o.quantity)}
                      </td>
                      <td className="py-2.5 text-right font-mono tabular-nums">
                        {o.limitPrice ? formatPrice(o.limitPrice) : '—'}
                      </td>
                      <td className="py-2.5 text-right font-mono text-[11px] text-slate-500">
                        {formatDateTime(o.createdAt)}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => void onCancelOrder(o.id)}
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
    </div>
  );
}
