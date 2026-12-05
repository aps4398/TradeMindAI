import { useEffect, useMemo, useState } from 'react';
import { RefreshCw, Target } from 'lucide-react';
import {
  PREDICTION_HORIZONS,
  SUPPORTED_PAIRS,
  type MarketRegime,
  type MLModelId,
  type PredictionAccuracyMetrics,
  type PredictionHorizon,
  type PricePredictionRecord,
  type TradingPair,
} from '../../shared/types.ts';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatModelDisplayName, formatPct, formatPrice } from '../utils/format.ts';

interface PredictionAccuracyViewProps {
  predictions: PricePredictionRecord[];
  onFinalizeEvaluated: (evaluated: PricePredictionRecord[]) => Promise<void>;
}

export function PredictionAccuracyView({
  predictions,
  onFinalizeEvaluated,
}: PredictionAccuracyViewProps) {
  const [assetFilter, setAssetFilter] = useState<'ALL' | TradingPair>('ALL');
  const [horizonFilter, setHorizonFilter] = useState<'ALL' | PredictionHorizon>('ALL');
  const [modelFilter, setModelFilter] = useState<'ALL' | MLModelId>('ALL');
  const [regimeFilter, setRegimeFilter] = useState<'ALL' | MarketRegime>('ALL');
  const [dateRangeDays, setDateRangeDays] = useState<number>(30);

  const [metrics, setMetrics] = useState<PredictionAccuracyMetrics | null>(null);
  const [evaluating, setEvaluating] = useState(false);
  const [evalMessage, setEvalMessage] = useState<string | null>(null);

  const filtered = useMemo(() => {
    const cutoffMs = Date.now() - dateRangeDays * 86400 * 1000;
    return predictions.filter((p) => {
      if (assetFilter !== 'ALL' && p.symbol !== assetFilter) return false;
      if (horizonFilter !== 'ALL' && p.horizon !== horizonFilter) return false;
      if (modelFilter !== 'ALL' && p.modelId !== modelFilter) return false;
      if (regimeFilter !== 'ALL' && p.marketRegime !== regimeFilter) return false;
      if (new Date(p.forecastTimestamp).getTime() < cutoffMs) return false;
      return true;
    });
  }, [predictions, assetFilter, horizonFilter, modelFilter, regimeFilter, dateRangeDays]);

  const runEvaluation = async () => {
    setEvaluating(true);
    setEvalMessage(null);
    try {
      const res = await authedFetch('/api/quant/accuracy/evaluate', {
        method: 'POST',
        body: JSON.stringify({ predictions: filtered }),
      });
      const data = (await res.json()) as {
        newlyEvaluated?: PricePredictionRecord[];
        metrics?: PredictionAccuracyMetrics;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Evaluation failed.');
      if (data.metrics) setMetrics(data.metrics);
      if (data.newlyEvaluated && data.newlyEvaluated.length > 0) {
        await onFinalizeEvaluated(data.newlyEvaluated);
        setEvalMessage(`Evaluated ${data.newlyEvaluated.length} newly expired prediction(s) against live market prices.`);
      }
    } catch (err) {
      setEvalMessage(err instanceof Error ? err.message : 'Unable to evaluate expired predictions.');
    } finally {
      setEvaluating(false);
    }
  };

  useEffect(() => {
    void runEvaluation();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered.length, assetFilter, horizonFilter, modelFilter, regimeFilter, dateRangeDays]);

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <Target className="h-4 w-4 text-blue-500" />
              <span>Immutable Prediction Accuracy &amp; Calibration Tracker</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              All forecasts are locked on creation and cannot be deleted. Expired horizons are scored automatically against actual realized prices.
            </p>
          </div>

          <button
            type="button"
            disabled={evaluating}
            onClick={() => void runEvaluation()}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${evaluating ? 'animate-spin' : ''}`} />
            <span>Check Expired Horizons</span>
          </button>
        </div>

        {/* Filters */}
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-200 pt-4 dark:border-[#1E2533]">
          <select
            value={assetFilter}
            onChange={(e) => setAssetFilter(e.target.value as 'ALL' | TradingPair)}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Assets</option>
            {SUPPORTED_PAIRS.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>

          <select
            value={horizonFilter}
            onChange={(e) => setHorizonFilter(e.target.value as 'ALL' | PredictionHorizon)}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Horizons</option>
            {PREDICTION_HORIZONS.map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>

          <select
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value as 'ALL' | MLModelId)}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Models</option>
            <option value="ensemble">Hybrid Ensemble</option>
            <option value="xgboost">Gradient-Boosted Engine A</option>
            <option value="lightgbm">Gradient-Boosted Engine B</option>
            <option value="random_forest">Random Subspace Tree Engine</option>
            <option value="lstm">Temporal Sequence Model A</option>
            <option value="gru">Temporal Sequence Model B</option>
            <option value="technical_indicator">Technical Factor Engine</option>
            <option value="statistical_baseline">Statistical Baseline</option>
          </select>

          <select
            value={regimeFilter}
            onChange={(e) => setRegimeFilter(e.target.value as 'ALL' | MarketRegime)}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value="ALL">All Regimes</option>
            <option value="TRENDING_UP">Trending Up</option>
            <option value="TRENDING_DOWN">Trending Down</option>
            <option value="RANGING">Ranging</option>
            <option value="HIGH_VOLATILITY">High Volatility</option>
          </select>

          <select
            value={dateRangeDays}
            onChange={(e) => setDateRangeDays(Number(e.target.value))}
            className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
          >
            <option value={7}>Last 7 Days</option>
            <option value={30}>Last 30 Days</option>
            <option value={90}>Last 90 Days</option>
            <option value={365}>Last 365 Days</option>
          </select>
        </div>

        {evalMessage && (
          <div className="mt-3 rounded border border-blue-500/30 bg-blue-500/10 px-3 py-2 text-xs text-blue-400">
            {evalMessage}
          </div>
        )}

        {/* Metrics Grid */}
        {metrics && (
          <>
            <div className="mt-5 grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-8">
              {[
                ['Evaluated / Total', `${metrics.evaluatedCount} / ${metrics.totalPredictions}`],
                ['MAE %', `${metrics.maePct.toFixed(2)}%`],
                ['RMSE %', `${metrics.rmsePct.toFixed(2)}%`],
                ['MAPE %', metrics.mapePct !== null ? `${metrics.mapePct.toFixed(2)}%` : '—'],
                ['Directional Acc', `${metrics.directionalAccuracyPct.toFixed(1)}%`],
                ['Brier Score', metrics.brierScore.toFixed(4)],
                ['90% Interval Cov', `${metrics.intervalCoveragePct.toFixed(1)}%`],
                ['Calibration Error', `${metrics.calibrationErrorPct.toFixed(1)}%`],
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

            <div
              className={`mt-4 rounded border px-4 py-2.5 text-xs ${
                metrics.driftStatus === 'DEGRADED'
                  ? 'border-red-500/40 bg-red-500/10 text-red-400'
                  : metrics.driftStatus === 'DRIFT_WARNING'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                    : 'border-slate-200 text-slate-600 dark:border-[#1E2533] dark:text-slate-300'
              }`}
            >
              <span className="font-semibold">Model Drift Monitor ({metrics.driftStatus}): </span>
              <span>{metrics.driftNote}</span>
            </div>
          </>
        )}
      </section>

      {/* Immutable Audit Table */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="mb-3 flex items-center justify-between">
          <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Recorded Forecast Ledger ({filtered.length})
          </h3>
          <span className="text-[11px] text-slate-500">
            Delete disabled by security policy · Realized verification only
          </span>
        </div>

        {filtered.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            No recorded forecasts match the active filter. Visit <strong>AI Predictions</strong> to generate and lock a forecast.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-[#1E2533]">
                <tr>
                  <th className="py-2 pr-3">Forecast Time</th>
                  <th className="py-2 pr-3">Asset / Horizon</th>
                  <th className="py-2 pr-3">Model &amp; Regime</th>
                  <th className="py-2 pr-3 text-right">Entry Price</th>
                  <th className="py-2 pr-3 text-right">Predicted</th>
                  <th className="py-2 pr-3 text-right">Actual</th>
                  <th className="py-2 pr-3 text-right">Error %</th>
                  <th className="py-2 pr-3 text-center">Direction</th>
                  <th className="py-2 pr-3 text-center">In Range</th>
                  <th className="py-2 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-[#1E2533]">
                {filtered.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2.5 pr-3 text-[11px] text-slate-500">
                      <div>{formatDateTime(p.forecastTimestamp)}</div>
                      <div className="text-[10px]">Exp: {formatDateTime(p.expiresAt)}</div>
                    </td>
                    <td className="py-2.5 pr-3 font-sans">
                      <span className="font-semibold text-slate-900 dark:text-white">{p.symbol}</span>
                      <span className="ml-1.5 font-mono text-[11px] text-slate-500">{p.horizon}</span>
                    </td>
                    <td className="py-2.5 pr-3 font-sans text-[11px] text-slate-500">
                      <div>{formatModelDisplayName(p.modelId)} ({p.modelVersion})</div>
                      <div>{p.marketRegime}</div>
                    </td>
                    <td className="py-2.5 pr-3 text-right">{formatPrice(p.currentPrice)}</td>
                    <td className="py-2.5 pr-3 text-right">
                      <div>{formatPrice(p.forecastPrice)}</div>
                      <div className="text-[10px] text-slate-500">{formatPct(p.expectedChangePct)}</div>
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      {p.actualPrice !== null ? (
                        <div>
                          <div>{formatPrice(p.actualPrice)}</div>
                          <div className="text-[10px] text-slate-500">
                            {formatPct(p.actualChangePct ?? 0)}
                          </div>
                        </div>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-right">
                      {p.pctError !== null ? `${p.pctError.toFixed(2)}%` : '—'}
                    </td>
                    <td className="py-2.5 pr-3 text-center">
                      {p.directionCorrect === null ? (
                        '—'
                      ) : p.directionCorrect ? (
                        <span className="text-emerald-500">Hit</span>
                      ) : (
                        <span className="text-red-500">Miss</span>
                      )}
                    </td>
                    <td className="py-2.5 pr-3 text-center">
                      {p.withinInterval === null ? (
                        '—'
                      ) : p.withinInterval ? (
                        <span className="text-emerald-500">Yes</span>
                      ) : (
                        <span className="text-amber-500">Out</span>
                      )}
                    </td>
                    <td className="py-2.5 text-right text-[11px]">
                      <span
                        className={
                          p.status === 'EVALUATED' ? 'text-emerald-500 font-semibold' : 'text-amber-500'
                        }
                      >
                        {p.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
