import { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CandlestickChart,
  Cpu,
  Layers,
  RefreshCw,
} from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type AdvancedTechnicalReport,
  type Candle,
  type DataSource,
  type FeedHealthSnapshot,
  type TickerSnapshot,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import type { NavSection } from '../components/Sidebar.tsx';
import { CandlestickTerminalChart } from '../components/TradingCharts.tsx';
import {
  computeTrendStrength,
  formatDateTime,
  formatPct,
  formatPrice,
} from '../utils/format.ts';

interface ChartsWorkbenchViewProps {
  tickers: TickerSnapshot[];
  selectedSymbol: TradingPair;
  onSelectSymbol: (symbol: TradingPair) => void;
  theme: 'dark' | 'light';
  feedHealth: FeedHealthSnapshot | null;
  onNavigate: (section: NavSection) => void;
}

export function ChartsWorkbenchView({
  tickers,
  selectedSymbol,
  onSelectSymbol,
  theme,
  feedHealth,
  onNavigate,
}: ChartsWorkbenchViewProps) {
  const [timeframe, setTimeframe] = useState<Timeframe>('30m');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [dataSource, setDataSource] = useState<DataSource>('BINANCE_LIVE');
  const [techReport, setTechReport] = useState<AdvancedTechnicalReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Indicator toggles
  const [showEma20, setShowEma20] = useState(true);
  const [showEma50, setShowEma50] = useState(true);
  const [showEma200, setShowEma200] = useState(false);
  const [showBollinger, setShowBollinger] = useState(true);
  const [showVwap, setShowVwap] = useState(false);
  const [showRsi, setShowRsi] = useState(true);
  const [showMacd, setShowMacd] = useState(true);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [cRes, tRes] = await Promise.all([
        fetch(
          `/api/markets/candles?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${timeframe}&limit=260`
        ),
        fetch(
          `/api/quant/technicals?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${timeframe}`
        ),
      ]);
      const cJson = (await cRes.json()) as {
        candles?: Candle[];
        dataSource?: DataSource;
        error?: string;
      };
      const tJson = (await tRes.json()) as {
        report?: AdvancedTechnicalReport;
        error?: string;
      };
      if (!cRes.ok || !cJson.candles) {
        throw new Error(cJson.error || 'Failed to load chart candles.');
      }
      setCandles(cJson.candles);
      setDataSource(cJson.dataSource || 'BINANCE_LIVE');
      if (tRes.ok && tJson.report) {
        setTechReport(tJson.report);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch market charts.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    const timer = setInterval(() => void loadData(), 15000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSymbol, timeframe]);

  const ticker = tickers.find((t) => t.symbol === selectedSymbol);
  const trendStrength = computeTrendStrength(techReport);

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4 dark:border-[#1E2533]">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
                <CandlestickChart className="h-4 w-4 text-blue-500" />
                <span>Multi-Indicator Chart Workbench</span>
              </h2>
              <p className="mt-0.5 text-xs text-slate-500">
                Institutional technical structure, overlays, oscillators, and key S/R levels across all timeframes
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => onNavigate('orders')}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
            >
              <span>Order Ticket</span>
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => onNavigate('predictions')}
              className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
            >
              <Cpu className="h-3.5 w-3.5 text-blue-500" />
              <span>AI Forecasts</span>
            </button>
          </div>
        </div>

        {/* Pair, Timeframe & Indicator Controls */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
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
              <div className="flex items-center gap-3 font-mono text-xs tabular-nums">
                <span className="text-sm font-bold text-slate-900 dark:text-white">
                  {formatPrice(ticker.price)}
                </span>
                <span
                  className={`font-semibold ${
                    ticker.change24hPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                  }`}
                >
                  {formatPct(ticker.change24hPct)}
                </span>
                <span className="text-[11px] text-slate-500">
                  {dataSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated Feed'}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded bg-slate-100 p-0.5 dark:bg-[#161B26]">
            {TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => setTimeframe(tf)}
                className={`rounded px-2.5 py-1 font-mono text-[11px] ${
                  timeframe === tf
                    ? 'bg-white font-semibold text-slate-900 shadow-xs dark:bg-blue-600 dark:text-white'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs dark:border-[#1E2533]">
          <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500 mr-1">
            <Layers className="h-3.5 w-3.5" />
            Overlays &amp; Subcharts:
          </span>
          {[
            { label: 'EMA 20', active: showEma20, toggle: () => setShowEma20((v) => !v) },
            { label: 'EMA 50', active: showEma50, toggle: () => setShowEma50((v) => !v) },
            { label: 'EMA 200', active: showEma200, toggle: () => setShowEma200((v) => !v) },
            { label: 'Bollinger (20,2)', active: showBollinger, toggle: () => setShowBollinger((v) => !v) },
            { label: 'Rolling VWAP', active: showVwap, toggle: () => setShowVwap((v) => !v) },
            { label: 'RSI (14)', active: showRsi, toggle: () => setShowRsi((v) => !v) },
            { label: 'MACD (12,26,9)', active: showMacd, toggle: () => setShowMacd((v) => !v) },
          ].map((ind) => (
            <button
              key={ind.label}
              type="button"
              onClick={ind.toggle}
              className={`rounded border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                ind.active
                  ? 'border-blue-500/60 bg-blue-600/12 text-blue-600 dark:text-blue-400'
                  : 'border-slate-200 text-slate-500 hover:text-slate-800 dark:border-[#1E2533] dark:hover:text-slate-200'
              }`}
            >
              {ind.label}
            </button>
          ))}
        </div>

        {feedHealth?.isStale && (
          <div className="mt-3 flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-500">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>
              Upstream live market stream delayed ({feedHealth.staleAgeSec}s since last live tick). Using latest cached/simulated market state.
            </span>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error}
          </div>
        )}
      </section>

      {/* Main Chart + Technical Analysis Panel */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        <section className="rounded-md border border-slate-200 bg-white p-4 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-8">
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
            height={460}
          />
        </section>

        <section className="space-y-4 xl:col-span-4">
          {/* Trend Strength & Regime Card */}
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="flex items-center justify-between">
              <h3 className="flex items-center gap-2 font-display text-sm font-semibold text-slate-900 dark:text-white">
                <Activity className="h-4 w-4 text-blue-500" />
                <span>Technical Structure ({timeframe})</span>
              </h3>
              {techReport && (
                <span className="font-mono text-[11px] text-slate-500">
                  {formatDateTime(techReport.calculatedAt)}
                </span>
              )}
            </div>

            {techReport ? (
              <div className="mt-4 space-y-4">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
                    <div className="text-[11px] text-slate-500">Trend Bias</div>
                    <div
                      className={`mt-1 font-display text-sm font-bold ${
                        techReport.trendBias === 'BULLISH'
                          ? 'text-emerald-500'
                          : techReport.trendBias === 'BEARISH'
                            ? 'text-red-500'
                            : 'text-slate-500'
                      }`}
                    >
                      {techReport.trendBias}
                    </div>
                  </div>
                  <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
                    <div className="text-[11px] text-slate-500">Trend Strength</div>
                    <div className="mt-1 font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {trendStrength.label} ({trendStrength.score}/100)
                    </div>
                  </div>
                  <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
                    <div className="text-[11px] text-slate-500">Market Regime</div>
                    <div className="mt-1 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                      {techReport.marketRegime.replace(/_/g, ' ')}
                    </div>
                  </div>
                  <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
                    <div className="text-[11px] text-slate-500">Composite Score</div>
                    <div className="mt-1 font-mono text-sm font-bold text-blue-500">
                      {techReport.compositeScore >= 0 ? '+' : ''}
                      {techReport.compositeScore.toFixed(0)} / 100
                    </div>
                  </div>
                </div>

                <div className="space-y-1.5 rounded border border-slate-200 bg-slate-50 p-3 text-xs dark:border-[#1E2533] dark:bg-[#131822]">
                  {[
                    ['RSI (14)', techReport.rsi14 !== null ? techReport.rsi14.toFixed(2) : '—'],
                    ['ADX (14)', techReport.adx14 !== null ? techReport.adx14.toFixed(2) : '—'],
                    [
                      'Stoch RSI (K / D)',
                      techReport.stochRsiK !== null && techReport.stochRsiD !== null
                        ? `${techReport.stochRsiK.toFixed(1)} / ${techReport.stochRsiD.toFixed(1)}`
                        : '—',
                    ],
                    [
                      'ATR (14)',
                      techReport.atr14 !== null
                        ? `${formatPrice(techReport.atr14)} (${techReport.atrPct?.toFixed(2)}%)`
                        : '—',
                    ],
                    [
                      'Volume vs MA20',
                      techReport.volumeRatio !== null ? `${techReport.volumeRatio.toFixed(2)}x` : '—',
                    ],
                    [
                      'Support Levels',
                      techReport.supportLevels.length > 0
                        ? techReport.supportLevels.slice(0, 2).map(formatPrice).join(' · ')
                        : '—',
                    ],
                    [
                      'Resistance Levels',
                      techReport.resistanceLevels.length > 0
                        ? techReport.resistanceLevels.slice(0, 2).map(formatPrice).join(' · ')
                        : '—',
                    ],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="flex justify-between gap-2">
                      <span className="text-slate-500">{k}</span>
                      <span className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                        {v}
                      </span>
                    </div>
                  ))}
                </div>

                {/* Detected Patterns */}
                <div>
                  <div className="mb-2 text-xs font-semibold text-slate-900 dark:text-white">
                    Detected Signals &amp; Patterns ({techReport.detectedSignals.length})
                  </div>
                  {techReport.detectedSignals.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No crossover, breakout, or divergence patterns triggered on this timeframe.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {techReport.detectedSignals.map((sig, idx) => (
                        <div
                          key={`${sig.type}-${idx}`}
                          className="rounded border border-slate-200 p-2.5 text-xs dark:border-[#1E2533]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`font-semibold ${
                                sig.bias === 'BULLISH'
                                  ? 'text-emerald-500'
                                  : sig.bias === 'BEARISH'
                                    ? 'text-red-500'
                                    : 'text-slate-400'
                              }`}
                            >
                              {sig.label}
                            </span>
                            <span className="font-mono text-[10px] text-slate-500">
                              {sig.strength}
                            </span>
                          </div>
                          <p className="mt-1 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                            {sig.explanation}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="py-10 text-center text-xs text-slate-500">
                Calculating indicator structure...
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
