import { useEffect, useState } from 'react';
import { BellPlus, CandlestickChart, Trash2 } from 'lucide-react';
import {
  TIMEFRAMES,
  type Candle,
  type DataSource,
  type IndicatorSummary,
  type PriceAlert,
  type TickerSnapshot,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import { CandlestickTerminalChart } from '../components/TradingCharts.tsx';
import { formatPct, formatPrice } from '../utils/format.ts';

interface LiveMarketsViewProps {
  tickers: TickerSnapshot[];
  selectedSymbol: TradingPair;
  onSelectSymbol: (symbol: TradingPair) => void;
  onOpenInTerminal: (symbol: TradingPair) => void;
  priceAlerts: PriceAlert[];
  onCreateAlert: (symbol: TradingPair, condition: 'ABOVE' | 'BELOW', targetPrice: number) => Promise<void>;
  onDeleteAlert: (id: string) => Promise<void>;
  theme: 'dark' | 'light';
}

export function LiveMarketsView({
  tickers,
  selectedSymbol,
  onSelectSymbol,
  onOpenInTerminal,
  priceAlerts,
  onCreateAlert,
  onDeleteAlert,
  theme,
}: LiveMarketsViewProps) {
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [indicators, setIndicators] = useState<IndicatorSummary | null>(null);
  const [candleSource, setCandleSource] = useState<DataSource>('BINANCE_LIVE');
  const [loading, setLoading] = useState(true);

  const [showEma20, setShowEma20] = useState(true);
  const [showEma50, setShowEma50] = useState(true);
  const [showEma200, setShowEma200] = useState(false);
  const [showBollinger, setShowBollinger] = useState(true);
  const [showVwap, setShowVwap] = useState(false);
  const [showRsi, setShowRsi] = useState(true);
  const [showMacd, setShowMacd] = useState(true);

  const [alertCond, setAlertCond] = useState<'ABOVE' | 'BELOW'>('ABOVE');
  const [alertPrice, setAlertPrice] = useState('');

  const activeTicker = tickers.find((t) => t.symbol === selectedSymbol) || tickers[0];

  useEffect(() => {
    let active = true;
    const loadCandles = async () => {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/markets/candles?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${timeframe}&limit=250`
        );
        const data = (await res.json()) as {
          candles: Candle[];
          indicators: IndicatorSummary;
          dataSource: DataSource;
        };
        if (active && data.candles) {
          setCandles(data.candles);
          setIndicators(data.indicators);
          setCandleSource(data.dataSource);
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadCandles();
    const timer = setInterval(() => void loadCandles(), 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selectedSymbol, timeframe]);

  const handleSetAlert = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(alertPrice);
    if (!Number.isFinite(num) || num <= 0) return;
    await onCreateAlert(selectedSymbol, alertCond, num);
    setAlertPrice('');
  };

  return (
    <div className="space-y-6">
      {/* 9-Pair Watchlist Table */}
      <section className="rounded-md border border-slate-200 bg-white dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3.5 dark:border-[#1E2533]">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Supported Crypto Spot Pairs
            </h2>
            <p className="text-xs text-slate-500">
              Select a pair to inspect live technicals, indicators, and price alerts
            </p>
          </div>
          <span className="text-xs font-medium text-slate-500">
            Feed: {activeTicker?.dataSource === 'BINANCE_LIVE' ? 'Binance Public Live' : 'Simulated Fallback'}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                <th className="px-5 py-2.5 font-medium">Pair</th>
                <th className="px-4 py-2.5 text-right font-medium">Price</th>
                <th className="px-4 py-2.5 text-right font-medium">24h %</th>
                <th className="px-4 py-2.5 text-right font-medium">24h High</th>
                <th className="px-4 py-2.5 text-right font-medium">24h Low</th>
                <th className="px-4 py-2.5 text-right font-medium">24h Quote Vol</th>
                <th className="px-4 py-2.5 font-medium">Source</th>
                <th className="px-5 py-2.5 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
              {tickers.map((t) => {
                const isSelected = t.symbol === selectedSymbol;
                return (
                  <tr
                    key={t.symbol}
                    onClick={() => onSelectSymbol(t.symbol)}
                    className={`cursor-pointer transition-colors ${
                      isSelected
                        ? 'bg-blue-600/8 dark:bg-blue-500/10'
                        : 'hover:bg-slate-50 dark:hover:bg-[#161B26]'
                    }`}
                  >
                    <td className="px-5 py-2.5 font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                      {t.symbol} <span className="font-normal text-slate-500">· {t.name}</span>
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">
                      {formatPrice(t.price)}
                    </td>
                    <td
                      className={`px-4 py-2.5 text-right font-mono tabular-nums ${
                        t.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                      }`}
                    >
                      {formatPct(t.change24hPct)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                      {formatPrice(t.high24h)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                      {formatPrice(t.low24h)}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-500">
                      ${(t.quoteVolume24h / 1_000_000).toFixed(2)}M
                    </td>
                    <td className="px-4 py-2.5 text-slate-500 whitespace-nowrap">
                      {t.dataSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated'}
                    </td>
                    <td className="px-5 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenInTerminal(t.symbol);
                        }}
                        className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#1A202C]"
                      >
                        <CandlestickChart className="h-3 w-3" />
                        <span>Trade</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Main Chart + Technical Indicator Readout */}
      <section className="grid grid-cols-1 gap-6 xl:grid-cols-4">
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-3">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-3">
                <h2 className="font-display text-lg font-bold text-slate-900 dark:text-white">
                  {selectedSymbol}
                </h2>
                {activeTicker && (
                  <span className="font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
                    {formatPrice(activeTicker.price)}
                  </span>
                )}
                {activeTicker && (
                  <span
                    className={`font-mono text-xs font-semibold tabular-nums ${
                      activeTicker.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                    }`}
                  >
                    {formatPct(activeTicker.change24hPct)}
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                Candles: {candleSource === 'BINANCE_LIVE' ? 'Binance Public Klines' : 'Simulated Historical Fallback'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1 rounded-md bg-slate-100 p-1 dark:bg-[#161B26]">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`rounded px-2.5 py-1 font-mono text-xs font-medium transition-colors ${
                    timeframe === tf
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          {/* Indicator Overlay Toggles */}
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs">
            {[
              { label: 'EMA 20', active: showEma20, toggle: () => setShowEma20((v) => !v) },
              { label: 'EMA 50', active: showEma50, toggle: () => setShowEma50((v) => !v) },
              { label: 'EMA 200', active: showEma200, toggle: () => setShowEma200((v) => !v) },
              { label: 'Bollinger', active: showBollinger, toggle: () => setShowBollinger((v) => !v) },
              { label: 'VWAP', active: showVwap, toggle: () => setShowVwap((v) => !v) },
              { label: 'RSI (14)', active: showRsi, toggle: () => setShowRsi((v) => !v) },
              { label: 'MACD', active: showMacd, toggle: () => setShowMacd((v) => !v) },
            ].map((ind) => (
              <button
                key={ind.label}
                type="button"
                onClick={ind.toggle}
                className={`rounded border px-2.5 py-1 font-medium transition-colors ${
                  ind.active
                    ? 'border-blue-500/50 bg-blue-600/12 text-blue-600 dark:text-blue-400'
                    : 'border-slate-200 text-slate-500 hover:text-slate-900 dark:border-[#1E2533] dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {ind.label}
              </button>
            ))}
          </div>

          {loading && candles.length === 0 ? (
            <div className="flex h-96 items-center justify-center text-xs text-slate-500">
              Loading market candles...
            </div>
          ) : (
            <CandlestickTerminalChart
              candles={candles}
              theme={theme}
              showEma20={showEma20}
              showEma50={showEma50}
              showEma200={showEma200}
              showBollinger={showBollinger}
              showVwap={showVwap}
              showRsi={showRsi}
              showMacd={showMacd}
              height={400}
            />
          )}
        </div>

        {/* Technical Snapshot + Price Alerts */}
        <div className="space-y-6">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Technical Readout ({timeframe})
            </h3>
            {indicators ? (
              <div className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500">Trend Bias</span>
                  <span
                    className={`font-semibold ${
                      indicators.trendBias === 'BULLISH'
                        ? 'text-emerald-500'
                        : indicators.trendBias === 'BEARISH'
                          ? 'text-red-500'
                          : 'text-slate-400'
                    }`}
                  >
                    {indicators.trendBias}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">EMA 20 / 50</span>
                  <span className="font-mono tabular-nums">
                    {indicators.ema20 ? formatPrice(indicators.ema20) : '—'} /{' '}
                    {indicators.ema50 ? formatPrice(indicators.ema50) : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">EMA 200</span>
                  <span className="font-mono tabular-nums">
                    {indicators.ema200 ? formatPrice(indicators.ema200) : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">RSI (14)</span>
                  <span className="font-mono tabular-nums">
                    {indicators.rsi14 !== null ? indicators.rsi14.toFixed(2) : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">MACD Hist</span>
                  <span className="font-mono tabular-nums">
                    {indicators.macdHist !== null ? indicators.macdHist.toFixed(4) : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Bollinger Band</span>
                  <span className="font-mono tabular-nums">
                    {indicators.bbLower ? formatPrice(indicators.bbLower) : '—'} –{' '}
                    {indicators.bbUpper ? formatPrice(indicators.bbUpper) : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Rolling VWAP</span>
                  <span className="font-mono tabular-nums">
                    {indicators.vwap ? formatPrice(indicators.vwap) : '—'}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">ATR (14)</span>
                  <span className="font-mono tabular-nums">
                    {indicators.atr14 ? formatPrice(indicators.atr14) : '—'}
                  </span>
                </div>
                <div className="border-t border-slate-200 pt-2 dark:border-[#1E2533]">
                  <div className="text-slate-500">Key Resistance</div>
                  <div className="mt-1 font-mono text-[11px] text-red-400">
                    {indicators.resistanceLevels.length > 0
                      ? indicators.resistanceLevels.map(formatPrice).join(' · ')
                      : 'No swing resistance in window'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Key Support</div>
                  <div className="mt-1 font-mono text-[11px] text-emerald-400">
                    {indicators.supportLevels.length > 0
                      ? indicators.supportLevels.map(formatPrice).join(' · ')
                      : 'No swing support in window'}
                  </div>
                </div>
              </div>
            ) : null}

            <button
              type="button"
              onClick={() => onOpenInTerminal(selectedSymbol)}
              className="mt-4 w-full rounded bg-blue-600 py-2 text-xs font-medium text-white hover:bg-blue-700"
            >
              Trade {selectedSymbol} in Terminal
            </button>
          </div>

          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
              <BellPlus className="h-4 w-4 text-blue-500" />
              <span>Price Alerts</span>
            </h3>
            <form onSubmit={(e) => void handleSetAlert(e)} className="mt-3 space-y-2.5">
              <div className="flex gap-2">
                <select
                  value={alertCond}
                  onChange={(e) => setAlertCond(e.target.value as 'ABOVE' | 'BELOW')}
                  className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                >
                  <option value="ABOVE">Crosses Above</option>
                  <option value="BELOW">Crosses Below</option>
                </select>
                <input
                  type="number"
                  step="any"
                  value={alertPrice}
                  onChange={(e) => setAlertPrice(e.target.value)}
                  placeholder="Target USD"
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <button
                type="submit"
                className="w-full rounded border border-slate-200 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
              >
                Create Alert for {selectedSymbol}
              </button>
            </form>

            <div className="mt-3 divide-y divide-slate-100 dark:divide-[#1E2533]">
              {priceAlerts.length === 0 ? (
                <p className="py-2 text-xs text-slate-500">No active price alerts.</p>
              ) : (
                priceAlerts.slice(0, 6).map((a) => (
                  <div key={a.id} className="flex items-center justify-between py-2 text-xs">
                    <div>
                      <span className="font-medium">{a.symbol}</span>{' '}
                      <span className="text-slate-500">
                        {a.condition === 'ABOVE' ? '>' : '<'} {formatPrice(a.targetPrice)}
                      </span>
                      {a.triggered && (
                        <span className="ml-2 text-emerald-500">Triggered</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => void onDeleteAlert(a.id)}
                      className="text-slate-400 hover:text-red-500"
                      aria-label="Delete alert"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
