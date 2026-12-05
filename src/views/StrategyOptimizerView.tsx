import { useState } from 'react';
import { AlertTriangle, BookmarkPlus, Play, SlidersHorizontal } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type StrategyConfig,
  type StrategyExperimentResult,
  type StrategyType,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPct } from '../utils/format.ts';

interface StrategyOptimizerViewProps {
  experiments: StrategyExperimentResult[];
  onSaveExperiment: (exp: StrategyExperimentResult) => Promise<void>;
  onSaveStrategy: (
    payload: Omit<StrategyConfig, 'id' | 'isBuiltin' | 'createdAt'>
  ) => Promise<void>;
}

const OPTIMIZABLE_TYPES: Array<{ id: StrategyType; label: string }> = [
  { id: 'EMA_CROSSOVER', label: 'EMA Crossover' },
  { id: 'RSI_REVERSAL', label: 'RSI Mean Reversion' },
  { id: 'MACD_CROSSOVER', label: 'MACD Crossover' },
  { id: 'BOLLINGER_REVERSAL', label: 'Bollinger Reversal' },
  { id: 'MOMENTUM_BREAKOUT', label: 'Momentum Breakout' },
  { id: 'GRID', label: 'Adaptive Range Grid' },
];

export function StrategyOptimizerView({
  experiments,
  onSaveExperiment,
  onSaveStrategy,
}: StrategyOptimizerViewProps) {
  const [symbol, setSymbol] = useState<TradingPair>('BTC/USDT');
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [strategyType, setStrategyType] = useState<StrategyType>('EMA_CROSSOVER');
  const [objective, setObjective] = useState<StrategyExperimentResult['objective']>('SHARPE');
  const [trainSplitPct, setTrainSplitPct] = useState(65);
  const [feePct, setFeePct] = useState(0.1);
  const [slippagePct, setSlippagePct] = useState(0.05);

  const [activeExperiment, setActiveExperiment] = useState<StrategyExperimentResult | null>(
    experiments[0] ?? null
  );
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const handleRunOptimization = async () => {
    setRunning(true);
    setError(null);
    setSavedMsg(null);
    try {
      const res = await authedFetch('/api/quant/optimize', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          timeframe,
          strategyType,
          objective,
          trainSplitPct,
          feePct,
          slippagePct,
        }),
      });
      const data = (await res.json()) as {
        experiment?: StrategyExperimentResult;
        error?: string;
      };
      if (!res.ok || !data.experiment) {
        throw new Error(data.error || 'Walk-forward optimization failed.');
      }
      setActiveExperiment(data.experiment);
      await onSaveExperiment(data.experiment);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Optimization error.');
    } finally {
      setRunning(false);
    }
  };

  const handlePromoteToStrategyLab = async (exp: StrategyExperimentResult) => {
    const best = exp.bestCandidate;
    const paramSummary = Object.entries(best.params)
      .map(([k, v]) => `${k}=${v}`)
      .join(', ');
    await onSaveStrategy({
      name: `Optimized ${exp.strategyType.replace('_', ' ')} (${exp.symbol})`,
      type: exp.strategyType,
      description: `Walk-forward tuned (${exp.objective}, ${exp.trainSplitPct}% IS split). OOS Sharpe ${best.outOfSampleSharpe.toFixed(2)}, Overfit Ratio ${best.overfitRatio.toFixed(2)}.`,
      symbol: exp.symbol,
      timeframe: exp.timeframe,
      params: best.params,
      entryRuleSummary: `Grid-validated ${exp.strategyType} [${paramSummary}]`,
      exitRuleSummary: `SL ${best.stopLossPct}% · TP ${best.takeProfitPct}% · Fee ${exp.feePct}%`,
      stopLossPct: best.stopLossPct,
      takeProfitPct: best.takeProfitPct,
      positionSizePct: 12,
    });
    setSavedMsg(`Saved top optimized config to Strategy Lab (${exp.symbol} ${exp.timeframe}).`);
  };

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-[#1E2533]">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <SlidersHorizontal className="h-4 w-4 text-blue-500" />
              <span>Walk-Forward AI Strategy Optimizer</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Chronological in-sample / out-of-sample parameter &amp; bracket search with trading fees, slippage, and overfitting diagnostics.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunOptimization()}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Play className="h-3.5 w-3.5" />
            <span>{running ? 'Optimizing Grid...' : 'Run Walk-Forward Search'}</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-7">
          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Market Pair</label>
            <select
              value={symbol}
              onChange={(e) => setSymbol(e.target.value as TradingPair)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {SUPPORTED_PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Timeframe</label>
            <select
              value={timeframe}
              onChange={(e) => setTimeframe(e.target.value as Timeframe)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {TIMEFRAMES.map((tf) => (
                <option key={tf} value={tf}>
                  {tf}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Strategy Family</label>
            <select
              value={strategyType}
              onChange={(e) => setStrategyType(e.target.value as StrategyType)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {OPTIMIZABLE_TYPES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Objective</label>
            <select
              value={objective}
              onChange={(e) =>
                setObjective(e.target.value as StrategyExperimentResult['objective'])
              }
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              <option value="SHARPE">OOS Sharpe Ratio</option>
              <option value="SORTINO">OOS Sortino Ratio</option>
              <option value="CALMAR">OOS Calmar Ratio</option>
              <option value="RETURN_OVER_DD">Return / Drawdown</option>
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Train Split %</label>
            <input
              type="number"
              min={50}
              max={80}
              value={trainSplitPct}
              onChange={(e) => setTrainSplitPct(Math.min(80, Math.max(50, Number(e.target.value) || 65)))}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Fee %</label>
            <input
              type="number"
              step="0.01"
              min={0}
              max={2}
              value={feePct}
              onChange={(e) => setFeePct(Math.max(0, Number(e.target.value) || 0))}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Slippage %</label>
            <input
              type="number"
              step="0.01"
              min={0}
              max={2}
              value={slippagePct}
              onChange={(e) => setSlippagePct(Math.max(0, Number(e.target.value) || 0))}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>
        </div>

        {error && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error}
          </div>
        )}
        {savedMsg && (
          <div className="mt-4 rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-400">
            {savedMsg}
          </div>
        )}
      </section>

      {activeExperiment && (
        <section className="space-y-4 rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Optimization Results: {activeExperiment.strategyType.replace('_', ' ')} ({activeExperiment.symbol} · {activeExperiment.timeframe})
              </h3>
              <p className="text-[11px] text-slate-500">
                Evaluated {activeExperiment.candidatesEvaluated} parameter sets across chronological {activeExperiment.trainSplitPct}% IS / {100 - activeExperiment.trainSplitPct}% OOS split ({activeExperiment.walkForwardFolds} folds) · {activeExperiment.dataSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated Fallback'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handlePromoteToStrategyLab(activeExperiment)}
              className="inline-flex items-center gap-1.5 rounded border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs font-semibold text-blue-500 hover:bg-blue-500/20"
            >
              <BookmarkPlus className="h-3.5 w-3.5" />
              <span>Save Top Config to Strategy Lab</span>
            </button>
          </div>

          {activeExperiment.overfittingWarning && (
            <div className="flex items-start gap-2.5 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-400">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                <strong>Overfitting Risk Notice:</strong> {activeExperiment.overfittingWarning}
              </span>
            </div>
          )}

          {/* Best Candidate KPI Summary */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
            {[
              ['OOS Return', formatPct(activeExperiment.bestCandidate.outOfSampleReturnPct)],
              ['IS Return', formatPct(activeExperiment.bestCandidate.inSampleReturnPct)],
              ['OOS Sharpe', activeExperiment.bestCandidate.outOfSampleSharpe.toFixed(2)],
              ['OOS Sortino', activeExperiment.bestCandidate.outOfSampleSortino.toFixed(2)],
              ['OOS Calmar', activeExperiment.bestCandidate.outOfSampleCalmar.toFixed(2)],
              ['Max Drawdown', `-${activeExperiment.bestCandidate.maxDrawdownPct.toFixed(2)}%`],
              ['Overfit Ratio', activeExperiment.bestCandidate.overfitRatio.toFixed(2)],
            ].map(([label, val]) => (
              <div
                key={String(label)}
                className="rounded border border-slate-200 p-3 dark:border-[#1E2533]"
              >
                <div className="text-[11px] text-slate-500">{label}</div>
                <div className="mt-1 font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                  {val}
                </div>
              </div>
            ))}
          </div>

          {/* Ranked Candidate Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-[#1E2533]">
                <tr>
                  <th className="py-2 pr-3">Rank</th>
                  <th className="py-2 pr-3">Parameters</th>
                  <th className="py-2 pr-3 text-right">SL / TP</th>
                  <th className="py-2 pr-3 text-right">IS Return</th>
                  <th className="py-2 pr-3 text-right">OOS Return</th>
                  <th className="py-2 pr-3 text-right">OOS Sharpe</th>
                  <th className="py-2 pr-3 text-right">Win Rate</th>
                  <th className="py-2 pr-3 text-right">Max DD</th>
                  <th className="py-2 pr-3 text-right">Trades</th>
                  <th className="py-2 text-right">Overfit Ratio</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-[#1E2533]">
                {activeExperiment.topCandidates.map((c) => (
                  <tr key={c.rank}>
                    <td className="py-2.5 pr-3 font-semibold text-slate-900 dark:text-white">
                      #{c.rank}
                    </td>
                    <td className="py-2.5 pr-3 font-sans text-slate-700 dark:text-slate-300">
                      {Object.entries(c.params)
                        .map(([k, v]) => `${k}:${v}`)
                        .join(' · ')}
                    </td>
                    <td className="py-2.5 pr-3 text-right text-slate-500">
                      {c.stopLossPct}% / {c.takeProfitPct}%
                    </td>
                    <td
                      className={`py-2.5 pr-3 text-right ${
                        c.inSampleReturnPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                      }`}
                    >
                      {formatPct(c.inSampleReturnPct)}
                    </td>
                    <td
                      className={`py-2.5 pr-3 text-right font-semibold ${
                        c.outOfSampleReturnPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                      }`}
                    >
                      {formatPct(c.outOfSampleReturnPct)}
                    </td>
                    <td className="py-2.5 pr-3 text-right">{c.outOfSampleSharpe.toFixed(2)}</td>
                    <td className="py-2.5 pr-3 text-right">{c.winRatePct.toFixed(1)}%</td>
                    <td className="py-2.5 pr-3 text-right text-red-500">
                      -{c.maxDrawdownPct.toFixed(2)}%
                    </td>
                    <td className="py-2.5 pr-3 text-right">{c.totalTrades}</td>
                    <td
                      className={`py-2.5 text-right ${
                        c.overfitRatio > 2 ? 'text-amber-500 font-semibold' : 'text-slate-500'
                      }`}
                    >
                      {c.overfitRatio.toFixed(2)}x
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Saved Experiment History */}
      {experiments.length > 0 && (
        <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Saved Strategy Optimization Experiments ({experiments.length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-[#1E2533]">
            {experiments.map((exp) => (
              <button
                key={exp.id}
                type="button"
                onClick={() => setActiveExperiment(exp)}
                className="flex w-full flex-wrap items-center justify-between gap-2 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-[#161B26] px-2 rounded"
              >
                <div>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {exp.symbol} · {exp.timeframe} · {exp.strategyType}
                  </span>
                  <span className="ml-2 text-slate-500">
                    Objective: {exp.objective} · {formatDateTime(exp.createdAt)}
                  </span>
                </div>
                <div className="font-mono tabular-nums">
                  <span className="text-slate-500 mr-3">
                    OOS Sharpe {exp.bestCandidate.outOfSampleSharpe.toFixed(2)}
                  </span>
                  <span
                    className={
                      exp.bestCandidate.outOfSampleReturnPct >= 0
                        ? 'text-emerald-500 font-semibold'
                        : 'text-red-500 font-semibold'
                    }
                  >
                    {formatPct(exp.bestCandidate.outOfSampleReturnPct)}
                  </span>
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
