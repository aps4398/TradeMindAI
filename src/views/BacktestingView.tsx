import { useEffect, useState } from 'react';
import { Play } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type BacktestResult,
  type StrategyConfig,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import { EquityCurveChart } from '../components/TradingCharts.tsx';
import { formatDateTime, formatPct, formatPrice, formatQty, formatUsd } from '../utils/format.ts';

interface BacktestingViewProps {
  strategies: StrategyConfig[];
  backtestRuns: BacktestResult[];
  onRunBacktest: (payload: {
    symbol: TradingPair;
    timeframe: Timeframe;
    strategyId: string;
    startDate: string;
    endDate: string;
    initialCapital: number;
    feePct: number;
    slippagePct: number;
  }) => Promise<BacktestResult>;
  initialPreset?: { strategyId: string; symbol: TradingPair; timeframe: Timeframe } | null;
  theme: 'dark' | 'light';
}

export function BacktestingView({
  strategies,
  backtestRuns,
  onRunBacktest,
  initialPreset,
  theme,
}: BacktestingViewProps) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const thirtyDaysAgo = new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10);

  const [symbol, setSymbol] = useState<TradingPair>(initialPreset?.symbol || 'BTC/USDT');
  const [timeframe, setTimeframe] = useState<Timeframe>(initialPreset?.timeframe || '1h');
  const [strategyId, setStrategyId] = useState<string>(
    initialPreset?.strategyId || strategies[0]?.id || 'strat_ema_cross'
  );
  const [startDate, setStartDate] = useState(thirtyDaysAgo);
  const [endDate, setEndDate] = useState(todayStr);
  const [initialCapital, setInitialCapital] = useState('100000');
  const [feePct, setFeePct] = useState('0.1');
  const [slippagePct, setSlippagePct] = useState('0.05');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeRun, setActiveRun] = useState<BacktestResult | null>(backtestRuns[0] || null);

  useEffect(() => {
    if (initialPreset) {
      setSymbol(initialPreset.symbol);
      setTimeframe(initialPreset.timeframe);
      setStrategyId(initialPreset.strategyId);
    }
  }, [initialPreset]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setRunning(true);
    setError(null);
    try {
      const res = await onRunBacktest({
        symbol,
        timeframe,
        strategyId,
        startDate,
        endDate,
        initialCapital: Number(initialCapital) || 100000,
        feePct: Number(feePct) || 0.1,
        slippagePct: Number(slippagePct) || 0.05,
      });
      setActiveRun(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Backtest failed.');
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Configuration Form */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Historical Backtesting Engine
            </h2>
            <p className="text-xs text-slate-500">
              Next-bar open execution prevents look-ahead bias · Includes trading fees &amp; slippage
            </p>
          </div>
          <span className="text-xs font-medium text-amber-500">
            Historical Simulation — Past performance does not predict future results
          </span>
        </div>

        <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4 lg:grid-cols-8">
          <div>
            <label className="mb-1 block text-slate-500">Pair</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value as TradingPair)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {SUPPORTED_PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Timeframe</label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as Timeframe)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2">
            <label className="mb-1 block text-slate-500">Strategy</label>
            <select
              value={strategyId}
              onChange={(e) => setStrategyId(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {strategies.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Start Date</label>
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-500">End Date</label>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>
          <div>
            <label className="mb-1 block text-slate-500">Capital ($)</label>
            <input
              type="number"
              value={initialCapital}
              onChange={(e) => setInitialCapital(e.target.value)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            <div>
              <label className="mb-1 block text-slate-500">Fee %</label>
              <input
                type="number"
                step="0.01"
                value={feePct}
                onChange={(e) => setFeePct(e.target.value)}
                className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-500">Slip %</label>
              <input
                type="number"
                step="0.01"
                value={slippagePct}
                onChange={(e) => setSlippagePct(e.target.value)}
                className="w-full rounded border border-slate-200 bg-slate-50 px-2 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </div>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          {error ? (
            <span className="text-xs text-red-500">{error}</span>
          ) : (
            <span className="text-xs text-slate-500">
              Evaluates closed historical bars chronologically and saves results to Cloud Firestore.
            </span>
          )}
          <button
            type="submit"
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{running ? 'Running Simulation...' : 'Run Backtest'}</span>
          </button>
        </div>
      </form>

      {activeRun && (
        <>
          {/* 9 Performance KPIs */}
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
            {[
              {
                label: 'Total Return',
                val: formatPct(activeRun.totalReturnPct),
                tone: activeRun.totalReturnPct >= 0 ? 'pos' : 'neg',
              },
              {
                label: 'Net Profit',
                val: formatUsd(activeRun.netProfit, true),
                tone: activeRun.netProfit >= 0 ? 'pos' : 'neg',
              },
              { label: 'Win Rate', val: `${activeRun.winRatePct.toFixed(1)}%`, tone: 'neutral' },
              { label: 'Total Trades', val: String(activeRun.numTrades), tone: 'neutral' },
              {
                label: 'Max Drawdown',
                val: `-${activeRun.maxDrawdownPct.toFixed(2)}%`,
                tone: 'neg',
              },
              { label: 'Profit Factor', val: activeRun.profitFactor.toFixed(2), tone: 'neutral' },
              { label: 'Sharpe Ratio', val: activeRun.sharpeRatio.toFixed(2), tone: 'neutral' },
              {
                label: 'Avg Winning Trade',
                val: formatUsd(activeRun.avgWinningTrade, true),
                tone: 'pos',
              },
              {
                label: 'Avg Losing Trade',
                val: formatUsd(activeRun.avgLosingTrade),
                tone: 'neg',
              },
              {
                label: 'Data Source',
                val: activeRun.dataSource === 'BINANCE_LIVE' ? 'Binance Klines' : 'Simulated',
                tone: 'neutral',
              },
            ].map((m) => (
              <div
                key={m.label}
                className="rounded-md border border-slate-200 bg-white p-3.5 dark:border-[#1E2533] dark:bg-[#10141C]"
              >
                <div className="text-[11px] text-slate-500">{m.label}</div>
                <div
                  className={`mt-1 font-mono text-base font-semibold tabular-nums ${
                    m.tone === 'pos'
                      ? 'text-emerald-500'
                      : m.tone === 'neg'
                        ? 'text-red-500'
                        : 'text-slate-900 dark:text-white'
                  }`}
                >
                  {m.val}
                </div>
              </div>
            ))}
          </section>

          {/* Backtest Equity Curve */}
          <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Backtest Equity Curve — {activeRun.strategyName} ({activeRun.symbol} · {activeRun.timeframe})
                </h3>
                <p className="text-xs text-slate-500">
                  {activeRun.startDate} to {activeRun.endDate} · Fee {activeRun.feePct}% · Slippage {activeRun.slippagePct}%
                </p>
              </div>
            </div>
            <EquityCurveChart
              points={activeRun.equityCurve.map((p) => ({ time: p.time, equity: p.equity }))}
              theme={theme}
              baseline={activeRun.initialCapital}
              height={260}
            />
          </section>

          {/* Trade-by-Trade Results + Previous Runs */}
          <section className="grid grid-cols-1 gap-6 xl:grid-cols-3">
            <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-2">
              <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Trade-by-Trade Simulation Ledger ({activeRun.trades.length})
              </h3>
              {activeRun.trades.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-500">
                  No entry signals triggered during this historical range.
                </p>
              ) : (
                <div className="max-h-80 overflow-y-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                        <th className="py-2 font-medium">#</th>
                        <th className="py-2 font-medium">Entry</th>
                        <th className="py-2 font-medium">Exit</th>
                        <th className="py-2 text-right font-medium">Entry $</th>
                        <th className="py-2 text-right font-medium">Exit $</th>
                        <th className="py-2 text-right font-medium">Qty</th>
                        <th className="py-2 text-right font-medium">P&amp;L</th>
                        <th className="py-2 font-medium pl-3">Exit Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                      {activeRun.trades.map((t) => (
                        <tr key={t.tradeNumber}>
                          <td className="py-2 font-mono">{t.tradeNumber}</td>
                          <td className="py-2 font-mono text-[11px] text-slate-500">
                            {formatDateTime(t.entryTime)}
                          </td>
                          <td className="py-2 font-mono text-[11px] text-slate-500">
                            {formatDateTime(t.exitTime)}
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums">
                            {formatPrice(t.entryPrice)}
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums">
                            {formatPrice(t.exitPrice)}
                          </td>
                          <td className="py-2 text-right font-mono tabular-nums">
                            {formatQty(t.quantity)}
                          </td>
                          <td
                            className={`py-2 text-right font-mono tabular-nums ${
                              t.pnl >= 0 ? 'text-emerald-500' : 'text-red-500'
                            }`}
                          >
                            {formatUsd(t.pnl, true)} ({formatPct(t.returnPct)})
                          </td>
                          <td className="py-2 pl-3 text-slate-500">{t.exitReason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
              <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Saved Backtest Runs ({backtestRuns.length})
              </h3>
              <div className="max-h-80 space-y-2 overflow-y-auto">
                {backtestRuns.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => setActiveRun(r)}
                    className={`w-full rounded border p-3 text-left text-xs transition-colors ${
                      activeRun?.id === r.id
                        ? 'border-blue-500 bg-blue-600/8'
                        : 'border-slate-200 hover:bg-slate-50 dark:border-[#1E2533] dark:hover:bg-[#161B26]'
                    }`}
                  >
                    <div className="flex justify-between font-semibold">
                      <span>{r.strategyName}</span>
                      <span
                        className={`font-mono ${
                          r.totalReturnPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                        }`}
                      >
                        {formatPct(r.totalReturnPct)}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-500">
                      {r.symbol} · {r.timeframe} · {r.numTrades} trades · Sharpe {r.sharpeRatio}
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
