import { useState } from 'react';
import { AlertCircle, Shuffle } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  type AccountState,
  type Holding,
  type MonteCarloResult,
  type TradingPair,
} from '../../shared/types.ts';
import { MonteCarloFanChart } from '../components/TradingCharts.tsx';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatUsd } from '../utils/format.ts';

interface MonteCarloViewProps {
  account: AccountState;
  holdings: Holding[];
  runs: MonteCarloResult[];
  onSaveRun: (run: MonteCarloResult) => Promise<void>;
}

export function MonteCarloView({
  account,
  holdings,
  runs,
  onSaveRun,
}: MonteCarloViewProps) {
  const [target, setTarget] = useState<'PORTFOLIO' | TradingPair>('BTC/USDT');
  const [startingCapital, setStartingCapital] = useState(
    Math.max(1000, Math.round(account.totalEquity || 100000))
  );
  const [numSimulations, setNumSimulations] = useState(2000);
  const [horizonDays, setHorizonDays] = useState(30);
  const [seedInput, setSeedInput] = useState('');

  const [activeRun, setActiveRun] = useState<MonteCarloResult | null>(runs[0] ?? null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleRunSimulation = async () => {
    setRunning(true);
    setError(null);
    try {
      const safeSims = Math.min(10000, Math.max(1000, Math.round(numSimulations)));
      const safeDays = Math.min(365, Math.max(7, Math.round(horizonDays)));
      const safeCapital = Math.max(100, Number(startingCapital) || 100000);

      const portfolioHoldings =
        target === 'PORTFOLIO' && holdings.length > 0 && account.totalEquity > 0
          ? holdings.map((h) => ({
              symbol: h.symbol,
              weightPct: (h.marketValue / account.totalEquity) * 100,
            }))
          : undefined;

      const parsedSeed = seedInput.trim() ? Number(seedInput.trim()) : undefined;

      const res = await authedFetch('/api/quant/montecarlo', {
        method: 'POST',
        body: JSON.stringify({
          symbol: target,
          startingCapital: safeCapital,
          numSimulations: safeSims,
          horizonDays: safeDays,
          portfolioHoldings,
          seed: Number.isFinite(parsedSeed) ? parsedSeed : undefined,
        }),
      });

      const data = (await res.json()) as { result?: MonteCarloResult; error?: string };
      if (!res.ok || !data.result) {
        throw new Error(data.error || 'Monte Carlo simulation failed.');
      }
      setActiveRun(data.result);
      await onSaveRun(data.result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Simulation failed.');
    } finally {
      setRunning(false);
    }
  };

  const maxHistCount = activeRun
    ? Math.max(...activeRun.returnHistogram.map((b) => b.count), 1)
    : 1;

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-[#1E2533]">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <Shuffle className="h-4 w-4 text-blue-500" />
              <span>Monte Carlo Stochastic Risk Simulator</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Deterministic-seeded geometric Brownian simulation calibrated on historical volatility and drift to quantify tail risk, drawdown envelopes, and Conditional VaR.
            </p>
          </div>
          <button
            type="button"
            disabled={running}
            onClick={() => void handleRunSimulation()}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <Shuffle className="h-3.5 w-3.5" />
            <span>{running ? 'Simulating Paths...' : 'Run Simulation'}</span>
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Target Portfolio / Asset</label>
            <select
              value={target}
              onChange={(e) => setTarget(e.target.value as 'PORTFOLIO' | TradingPair)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              <option value="PORTFOLIO">Active Paper Portfolio ({holdings.length} positions)</option>
              {SUPPORTED_PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Starting Capital ($)</label>
            <input
              type="number"
              min={100}
              step={1000}
              value={startingCapital}
              onChange={(e) => setStartingCapital(Number(e.target.value) || 100000)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Simulations (1k–10k)</label>
            <input
              type="number"
              min={1000}
              max={10000}
              step={500}
              value={numSimulations}
              onChange={(e) => setNumSimulations(Number(e.target.value) || 2000)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Horizon (Days)</label>
            <input
              type="number"
              min={7}
              max={365}
              value={horizonDays}
              onChange={(e) => setHorizonDays(Number(e.target.value) || 30)}
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-slate-500">Seed (Optional)</label>
            <input
              type="text"
              value={seedInput}
              onChange={(e) => setSeedInput(e.target.value.replace(/[^0-9]/g, ''))}
              placeholder="Auto deterministic"
              className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            />
          </div>
        </div>

        <div className="mt-4 flex items-start gap-2 rounded border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-400">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            Hypothetical stochastic scenario modeling only. Monte Carlo distributions do not represent guaranteed future returns or account protection.
          </span>
        </div>

        {error && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error}
          </div>
        )}
      </section>

      {activeRun && (
        <>
          <section className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {[
              ['Median (P50)', formatUsd(activeRun.medianFinalValue)],
              ['Mean Outcome', formatUsd(activeRun.meanFinalValue)],
              ['Bull Tail (P95)', formatUsd(activeRun.p95FinalValue)],
              ['Bear Tail (P5)', formatUsd(activeRun.p5FinalValue)],
              ['Prob of Loss', `${activeRun.probabilityOfLossPct.toFixed(1)}%`],
              ['Median Max DD', `-${activeRun.medianMaxDrawdownPct.toFixed(2)}%`],
              ['P95 Max DD', `-${activeRun.p95MaxDrawdownPct.toFixed(2)}%`],
              ['CVaR 95% (ES)', formatUsd(activeRun.expectedShortfall95Usd)],
            ].map(([label, val]) => (
              <div
                key={String(label)}
                className="rounded-md border border-slate-200 bg-white p-3.5 dark:border-[#1E2533] dark:bg-[#10141C]"
              >
                <div className="text-[11px] text-slate-500">{label}</div>
                <div className="mt-1 font-mono text-sm font-bold tabular-nums text-slate-900 dark:text-white">
                  {val}
                </div>
              </div>
            ))}
          </section>

          <section className="grid grid-cols-1 gap-6 xl:grid-cols-12">
            <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-8">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                    Simulated Equity Fan ({activeRun.symbol} · {activeRun.numSimulations.toLocaleString()} Paths · {activeRun.horizonDays}d)
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Calibrated Ann. Drift {activeRun.annualizedDriftPct.toFixed(1)}% · Ann. Vol {activeRun.annualizedVolPct.toFixed(1)}% · Seed {activeRun.seed}
                  </p>
                </div>
                <span className="font-mono text-[11px] text-slate-500">
                  P25 {formatUsd(activeRun.p25FinalValue)} · P75 {formatUsd(activeRun.p75FinalValue)}
                </span>
              </div>
              <MonteCarloFanChart
                paths={activeRun.samplePaths}
                startingCapital={activeRun.startingCapital}
                p5={activeRun.p5FinalValue}
                median={activeRun.medianFinalValue}
                p95={activeRun.p95FinalValue}
              />
            </div>

            <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-4">
              <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
                Terminal Return Distribution
              </h3>
              <div className="space-y-2">
                {activeRun.returnHistogram.map((b) => (
                  <div key={b.bucketLabel} className="space-y-1 text-xs">
                    <div className="flex justify-between font-mono text-[11px] tabular-nums">
                      <span className="text-slate-600 dark:text-slate-300">{b.bucketLabel}</span>
                      <span className="text-slate-500">
                        {b.count} ({b.pct.toFixed(1)}%)
                      </span>
                    </div>
                    <div className="h-2 w-full overflow-hidden rounded bg-slate-100 dark:bg-[#1E2533]">
                      <div
                        className="h-full bg-blue-500"
                        style={{ width: `${(b.count / maxHistCount) * 100}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <p className="mt-4 text-[11px] leading-relaxed text-slate-500">
                {activeRun.disclaimer}
              </p>
            </div>
          </section>
        </>
      )}

      {runs.length > 0 && (
        <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
          <h3 className="mb-3 font-display text-sm font-semibold text-slate-900 dark:text-white">
            Saved Monte Carlo Runs ({runs.length})
          </h3>
          <div className="divide-y divide-slate-100 text-xs dark:divide-[#1E2533]">
            {runs.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setActiveRun(r)}
                className="flex w-full flex-wrap items-center justify-between gap-2 rounded px-2 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-[#161B26]"
              >
                <div>
                  <span className="font-semibold text-slate-900 dark:text-white">
                    {r.symbol} · {r.horizonDays}d · {r.numSimulations.toLocaleString()} paths
                  </span>
                  <span className="ml-2 text-slate-500">
                    Start {formatUsd(r.startingCapital)} · {formatDateTime(r.createdAt)}
                  </span>
                </div>
                <div className="font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  P50 {formatUsd(r.medianFinalValue)} · Loss Prob {r.probabilityOfLossPct.toFixed(1)}%
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
