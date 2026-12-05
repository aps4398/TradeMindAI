import { useEffect, useState } from 'react';
import { Cpu, RefreshCw, Sparkles } from 'lucide-react';
import {
  PREDICTION_HORIZONS,
  SUPPORTED_PAIRS,
  type AccountState,
  type AdvancedTechnicalReport,
  type Candle,
  type Holding,
  type MLModelId,
  type ModelRegistryEntry,
  type PredictionHorizon,
  type PricePredictionRecord,
  type TradeJournalEntry,
  type TradingPair,
} from '../../shared/types.ts';
import { PredictionForecastChart } from '../components/TradingCharts.tsx';
import { authedFetch } from '../lib/firestoreStore.ts';
import {
  computeTrendStrength,
  formatDateTime,
  formatModelDisplayName,
  formatPct,
  formatPrice,
} from '../utils/format.ts';

const MODEL_OPTIONS: Array<{ id: MLModelId; label: string }> = [
  { id: 'ensemble', label: 'Hybrid Ensemble (Meta)' },
  { id: 'xgboost', label: 'Gradient-Boosted Engine A' },
  { id: 'lightgbm', label: 'Gradient-Boosted Engine B' },
  { id: 'random_forest', label: 'Random Subspace Tree Engine' },
  { id: 'lstm', label: 'Temporal Sequence Model A' },
  { id: 'gru', label: 'Temporal Sequence Model B' },
  { id: 'technical_indicator', label: 'Technical Factor Engine' },
  { id: 'statistical_baseline', label: 'Statistical Baseline' },
];

const HORIZON_TO_TF: Record<PredictionHorizon, string> = {
  '15m': '15m',
  '1h': '1h',
  '4h': '1h',
  '12h': '1h',
  '24h': '1h',
  '3d': '4h',
  '7d': '4h',
};

interface AIPredictionsViewProps {
  selectedSymbol: TradingPair;
  onSelectSymbol: (s: TradingPair) => void;
  predictions: PricePredictionRecord[];
  onSavePrediction: (pred: PricePredictionRecord) => Promise<void>;
  account: AccountState;
  holdings: Holding[];
  journal: TradeJournalEntry[];
  theme: 'dark' | 'light';
}

export function AIPredictionsView({
  selectedSymbol,
  onSelectSymbol,
  predictions,
  onSavePrediction,
  account,
  holdings,
  journal,
  theme,
}: AIPredictionsViewProps) {
  const [horizon, setHorizon] = useState<PredictionHorizon>('24h');
  const [modelId, setModelId] = useState<MLModelId>('ensemble');
  const [candles, setCandles] = useState<Candle[]>([]);
  const [technicals, setTechnicals] = useState<AdvancedTechnicalReport | null>(null);
  const [currentPrediction, setCurrentPrediction] = useState<PricePredictionRecord | null>(null);
  const [registry, setRegistry] = useState<ModelRegistryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [showEma20, setShowEma20] = useState(true);
  const [showBollinger, setShowBollinger] = useState(false);
  const [showVwap, setShowVwap] = useState(false);

  const [activeTab, setActiveTab] = useState<'models' | 'technicals' | 'gemini'>('models');
  const [aiRationale, setAiRationale] = useState<string | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 15000);
    return () => clearInterval(t);
  }, []);

  const loadForecastAndChart = async (forceRefresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const tf = HORIZON_TO_TF[horizon];
      const [candleRes, techRes, predRes] = await Promise.all([
        fetch(`/api/markets/candles?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${tf}&limit=200`),
        fetch(`/api/quant/technicals?symbol=${encodeURIComponent(selectedSymbol)}&timeframe=${tf}`),
        authedFetch('/api/quant/predict', {
          method: 'POST',
          body: JSON.stringify({ symbol: selectedSymbol, horizon, modelId, forceRefresh }),
        }),
      ]);

      if (candleRes.ok) {
        const cData = (await candleRes.json()) as { candles: Candle[] };
        setCandles(cData.candles || []);
      }
      if (techRes.ok) {
        const tData = (await techRes.json()) as { report: AdvancedTechnicalReport };
        setTechnicals(tData.report || null);
      }

      const pData = (await predRes.json()) as {
        prediction?: PricePredictionRecord;
        registry?: ModelRegistryEntry[];
        error?: string;
      };
      if (!predRes.ok || !pData.prediction) {
        throw new Error(pData.error || 'Prediction engine failed.');
      }
      setCurrentPrediction(pData.prediction);
      setRegistry(pData.registry || []);
      setAiRationale(null);
      await onSavePrediction(pData.prediction);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to generate forecast.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadForecastAndChart(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSymbol, horizon, modelId]);

  const handleExplainWithGemini = async () => {
    if (!currentPrediction || !technicals) return;
    setAiLoading(true);
    setAiError(null);
    setActiveTab('gemini');
    try {
      const priorForPair = predictions.find(
        (p) =>
          p.symbol === currentPrediction.symbol &&
          p.horizon === currentPrediction.horizon &&
          p.id !== currentPrediction.id
      );
      const res = await authedFetch('/api/ai/explain-prediction', {
        method: 'POST',
        body: JSON.stringify({
          prediction: currentPrediction,
          technicals,
          previousPrediction: priorForPair || null,
          portfolioContext: {
            account,
            holdings,
            recentTrades: journal.slice(0, 8),
          },
        }),
      });
      const data = (await res.json()) as { explanation?: string; error?: string };
      if (!res.ok || !data.explanation) {
        throw new Error(data.error || 'Gemini rationale failed.');
      }
      setAiRationale(data.explanation);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Gemini request failed.');
    } finally {
      setAiLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Control Header */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <Cpu className="h-4 w-4 text-blue-500" />
              <span>AI Quantitative Price Prediction Engine</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Chronological walk-forward quantitative forecasts across 8 engines. Probabilistic estimates only — never guaranteed outcomes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedSymbol}
              onChange={(e) => onSelectSymbol(e.target.value as TradingPair)}
              className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {SUPPORTED_PAIRS.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>

            <select
              value={horizon}
              onChange={(e) => setHorizon(e.target.value as PredictionHorizon)}
              className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {PREDICTION_HORIZONS.map((h) => (
                <option key={h} value={h}>
                  Horizon: {h}
                </option>
              ))}
            </select>

            <select
              value={modelId}
              onChange={(e) => setModelId(e.target.value as MLModelId)}
              className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              {MODEL_OPTIONS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={loading}
              onClick={() => void loadForecastAndChart(true)}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>{loading ? 'Running Forecast Engine...' : 'Run Forecast'}</span>
            </button>

            <button
              type="button"
              disabled={aiLoading || !currentPrediction}
              onClick={() => void handleExplainWithGemini()}
              className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
            >
              <Sparkles className="h-3.5 w-3.5 text-blue-500" />
              <span>Explain Forecast</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
            {error}
          </div>
        )}

        {currentPrediction && (() => {
          const trendStrength = computeTrendStrength(technicals);
          const expiresMs = new Date(currentPrediction.expiresAt).getTime();
          const remainingMs = expiresMs - nowMs;
          const totalMin = Math.max(0, Math.floor(remainingMs / 60000));
          const hrs = Math.floor(totalMin / 60);
          const mins = totalMin % 60;
          const validityLabel =
            currentPrediction.status === 'EVALUATED'
              ? 'EVALUATED'
              : remainingMs > 0
                ? hrs >= 24
                  ? `ACTIVE · ${Math.floor(hrs / 24)}d ${hrs % 24}h left`
                  : hrs > 0
                    ? `ACTIVE · ${hrs}h ${mins}m left`
                    : `ACTIVE · ${mins}m left`
                : 'EXPIRED · Ready to evaluate';

          return (
            <div className="mt-5 grid grid-cols-2 gap-4 border-t border-slate-200 pt-4 dark:border-[#1E2533] md:grid-cols-4 xl:grid-cols-8">
              <div>
                <div className="text-[11px] text-slate-500">Current Market Price</div>
                <div className="mt-1 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-white">
                  {formatPrice(currentPrediction.currentPrice)}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  {currentPrediction.dataSource === 'BINANCE_LIVE' ? 'Binance Live' : 'Simulated Feed'}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Central Forecast ({currentPrediction.horizon})</div>
                <div className="mt-1 font-mono text-base font-bold tabular-nums text-blue-500">
                  {formatPrice(currentPrediction.forecastPrice)}
                </div>
                <div
                  className={`mt-0.5 font-mono text-xs font-semibold tabular-nums ${
                    currentPrediction.expectedChangePct >= 0 ? 'text-emerald-500' : 'text-red-500'
                  }`}
                >
                  {formatPct(currentPrediction.expectedChangePct)} expected
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">90% Forecast Interval</div>
                <div className="mt-1 font-mono text-xs font-semibold tabular-nums text-slate-800 dark:text-slate-200">
                  {formatPrice(currentPrediction.forecastLow)} – {formatPrice(currentPrediction.forecastHigh)}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  Uncertainty: {currentPrediction.modelUncertaintyPct}%
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Directional Probabilities</div>
                <div className="mt-1.5 flex h-2 w-full overflow-hidden rounded bg-slate-200 dark:bg-[#1E2533]">
                  <div className="bg-emerald-500" style={{ width: `${currentPrediction.bullishProb}%` }} />
                  <div className="bg-slate-400" style={{ width: `${currentPrediction.neutralProb}%` }} />
                  <div className="bg-red-500" style={{ width: `${currentPrediction.bearishProb}%` }} />
                </div>
                <div className="mt-1 flex justify-between font-mono text-[10px] tabular-nums text-slate-500">
                  <span className="text-emerald-500">Bull {currentPrediction.bullishProb}%</span>
                  <span>Neut {currentPrediction.neutralProb}%</span>
                  <span className="text-red-500">Bear {currentPrediction.bearishProb}%</span>
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Trend Strength</div>
                <div
                  className={`mt-1 font-display text-sm font-bold ${
                    trendStrength.label === 'Strong'
                      ? 'text-emerald-500'
                      : trendStrength.label === 'Moderate'
                        ? 'text-blue-500'
                        : 'text-slate-400'
                  }`}
                >
                  {trendStrength.label} ({trendStrength.score}/100)
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                  {technicals?.trendBias || 'NEUTRAL'} bias
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Regime &amp; Volatility</div>
                <div className="mt-1 font-mono text-xs font-semibold text-slate-900 dark:text-white">
                  {currentPrediction.marketRegime.replace(/_/g, ' ')}
                </div>
                <div className="mt-0.5 font-mono text-[11px] text-slate-500 tabular-nums">
                  Ann. Vol: {currentPrediction.volatilityAnnualizedPct}%
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Forecast Validity</div>
                <div
                  className={`mt-1 font-mono text-xs font-semibold ${
                    remainingMs > 0 ? 'text-emerald-500' : 'text-amber-500'
                  }`}
                >
                  {validityLabel}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                  Exp: {formatDateTime(currentPrediction.expiresAt)}
                </div>
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Version &amp; Timestamp</div>
                <div className="mt-1 font-mono text-xs font-semibold text-slate-800 dark:text-slate-200">
                  {currentPrediction.modelVersion}
                </div>
                <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                  {formatDateTime(currentPrediction.forecastTimestamp)} · Seed {currentPrediction.seed}
                </div>
              </div>
            </div>
          );
        })()}
      </section>

      {/* Prediction Visualization Chart */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
              Historical Price vs Forecast Interval Cone ({selectedSymbol} · {horizon})
            </h3>
            <p className="text-[11px] text-slate-500">
              Solid candles show realized history · Blue dashed line = central forecast · Green/Red dotted bounds = 90% forecast interval · S/R horizontal markers
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setShowEma20((v) => !v)}
              className={`rounded border px-2 py-1 font-mono text-[11px] ${
                showEma20
                  ? 'border-blue-500 bg-blue-500/10 text-blue-500'
                  : 'border-slate-200 text-slate-500 dark:border-[#1E2533]'
              }`}
            >
              EMA 20
            </button>
            <button
              type="button"
              onClick={() => setShowBollinger((v) => !v)}
              className={`rounded border px-2 py-1 font-mono text-[11px] ${
                showBollinger
                  ? 'border-blue-500 bg-blue-500/10 text-blue-500'
                  : 'border-slate-200 text-slate-500 dark:border-[#1E2533]'
              }`}
            >
              Bollinger
            </button>
            <button
              type="button"
              onClick={() => setShowVwap((v) => !v)}
              className={`rounded border px-2 py-1 font-mono text-[11px] ${
                showVwap
                  ? 'border-blue-500 bg-blue-500/10 text-blue-500'
                  : 'border-slate-200 text-slate-500 dark:border-[#1E2533]'
              }`}
            >
              VWAP
            </button>
          </div>
        </div>

        <PredictionForecastChart
          candles={candles}
          forecastPath={currentPrediction?.forecastPath || []}
          theme={theme}
          supportLevels={technicals?.supportLevels || []}
          resistanceLevels={technicals?.resistanceLevels || []}
          showEma20={showEma20}
          showBollinger={showBollinger}
          showVwap={showVwap}
          height={410}
        />
      </section>

      {/* Tabs: Model Breakdown & Registry | Technical Structure | Gemini Rationale */}
      <section className="rounded-md border border-slate-200 bg-white dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap border-b border-slate-200 px-4 dark:border-[#1E2533]">
          {(
            [
              { id: 'models', label: 'Model Breakdown & Registry (8 Engines)' },
              { id: 'technicals', label: 'Technical Indicators & Pattern Signals' },
              { id: 'gemini', label: 'Gemini AI Forecast Explanation' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`border-b-2 px-4 py-3 text-xs font-semibold transition-colors ${
                activeTab === t.id
                  ? 'border-blue-500 text-blue-500'
                  : 'border-transparent text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="p-5">
          {activeTab === 'models' && (
            <div className="space-y-6">
              {currentPrediction && (
                <div>
                  <h4 className="mb-2.5 text-xs font-semibold text-slate-900 dark:text-white">
                    Per-Model Live Forecast Contribution ({currentPrediction.symbol} · {currentPrediction.horizon})
                  </h4>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-[#1E2533]">
                        <tr>
                          <th className="py-2 pr-3">Model</th>
                          <th className="py-2 pr-3">Version</th>
                          <th className="py-2 pr-3 text-right">Target Price</th>
                          <th className="py-2 pr-3 text-right">Expected Δ</th>
                          <th className="py-2 pr-3 text-right">Bull / Bear</th>
                          <th className="py-2 pr-3 text-right">Ensemble Wt</th>
                          <th className="py-2 pr-3 text-right">Val RMSE</th>
                          <th className="py-2 text-right">Val Dir Acc</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono tabular-nums dark:divide-[#1E2533]">
                        {currentPrediction.modelBreakdown.map((m) => (
                          <tr key={m.modelId}>
                            <td className="py-2.5 pr-3 font-sans font-medium text-slate-900 dark:text-slate-100">
                              {formatModelDisplayName(m.modelName)}
                            </td>
                            <td className="py-2.5 pr-3 text-slate-500">{m.version}</td>
                            <td className="py-2.5 pr-3 text-right">{formatPrice(m.predictedPrice)}</td>
                            <td
                              className={`py-2.5 pr-3 text-right font-semibold ${
                                m.expectedChangePct >= 0 ? 'text-emerald-500' : 'text-red-500'
                              }`}
                            >
                              {formatPct(m.expectedChangePct)}
                            </td>
                            <td className="py-2.5 pr-3 text-right text-slate-500">
                              {m.bullishProb}% / {m.bearishProb}%
                            </td>
                            <td className="py-2.5 pr-3 text-right">{(m.weight * 100).toFixed(1)}%</td>
                            <td className="py-2.5 pr-3 text-right">{m.validationRmsePct.toFixed(2)}%</td>
                            <td className="py-2.5 text-right">{m.directionalAccuracyPct.toFixed(1)}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              <div>
                <h4 className="mb-2.5 text-xs font-semibold text-slate-900 dark:text-white">
                  Quantitative Model Registry (Walk-Forward Benchmark Comparison)
                </h4>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-200 text-[11px] text-slate-500 dark:border-[#1E2533]">
                      <tr>
                        <th className="py-2 pr-3">Model &amp; Family</th>
                        <th className="py-2 pr-3">Backend</th>
                        <th className="py-2 pr-3">Chronological Split</th>
                        <th className="py-2 pr-3 text-right">OOS MAE</th>
                        <th className="py-2 pr-3 text-right">OOS Sharpe</th>
                        <th className="py-2 pr-3 text-right">vs Baseline</th>
                        <th className="py-2 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                      {registry.map((r) => (
                        <tr key={r.id}>
                          <td className="py-2.5 pr-3">
                            <div className="font-medium text-slate-900 dark:text-slate-100">
                              {formatModelDisplayName(r.name)}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              {formatModelDisplayName(r.family)} · {r.version}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 text-[11px] text-slate-500">
                            {formatModelDisplayName(r.engineBackend)}
                          </td>
                          <td className="py-2.5 pr-3 text-[11px] text-slate-500">{r.trainingPeriod}</td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                            {r.validationMetrics.maePct.toFixed(2)}%
                          </td>
                          <td className="py-2.5 pr-3 text-right font-mono tabular-nums">
                            {r.validationMetrics.walkForwardSharpe.toFixed(2)}
                          </td>
                          <td
                            className={`py-2.5 pr-3 text-right font-mono tabular-nums ${
                              r.baselineComparisonPct >= 0 ? 'text-emerald-500' : 'text-red-500'
                            }`}
                          >
                            {r.baselineComparisonPct >= 0 ? '+' : ''}
                            {r.baselineComparisonPct.toFixed(1)}% RMSE
                          </td>
                          <td className="py-2.5 text-right font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            {r.status} · {r.driftStatus}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'technicals' && technicals && (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
              <div className="lg:col-span-6">
                <h4 className="mb-3 text-xs font-semibold text-slate-900 dark:text-white">
                  Full Technical Indicator Matrix (Score {technicals.compositeScore}/100 · {technicals.trendBias})
                </h4>
                <div className="grid grid-cols-2 gap-x-6 gap-y-2 text-xs font-mono tabular-nums sm:grid-cols-3">
                  {[
                    ['RSI (14)', technicals.rsi14 ?? '—'],
                    ['StochRSI K/D', technicals.stochRsiK !== null ? `${technicals.stochRsiK}/${technicals.stochRsiD}` : '—'],
                    ['ADX (14)', technicals.adx14 ?? '—'],
                    ['MACD Hist', technicals.macdHist ?? '—'],
                    ['EMA 9', technicals.ema9 ? formatPrice(technicals.ema9) : '—'],
                    ['EMA 20', technicals.ema20 ? formatPrice(technicals.ema20) : '—'],
                    ['EMA 50', technicals.ema50 ? formatPrice(technicals.ema50) : '—'],
                    ['EMA 100', technicals.ema100 ? formatPrice(technicals.ema100) : '—'],
                    ['EMA 200', technicals.ema200 ? formatPrice(technicals.ema200) : '—'],
                    ['SMA 20', technicals.sma20 ? formatPrice(technicals.sma20) : '—'],
                    ['SMA 50', technicals.sma50 ? formatPrice(technicals.sma50) : '—'],
                    ['VWAP (24)', technicals.vwap ? formatPrice(technicals.vwap) : '—'],
                    ['BB Upper', technicals.bbUpper ? formatPrice(technicals.bbUpper) : '—'],
                    ['BB Lower', technicals.bbLower ? formatPrice(technicals.bbLower) : '—'],
                    ['ATR (14)', technicals.atrPct !== null ? `${technicals.atrPct}%` : '—'],
                    ['OBV Slope', technicals.obvSlopePct !== null ? `${technicals.obvSlopePct}%` : '—'],
                    ['Vol Ratio', technicals.volumeRatio !== null ? `${technicals.volumeRatio}x` : '—'],
                  ].map(([k, v]) => (
                    <div key={String(k)} className="border-b border-slate-100 py-1.5 dark:border-[#1E2533]">
                      <div className="font-sans text-[10px] text-slate-500">{k}</div>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">{v}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div className="lg:col-span-6 space-y-3">
                <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                  Detected Patterns &amp; Structural Signals
                </h4>
                {technicals.detectedSignals.length === 0 ? (
                  <p className="text-xs text-slate-500">
                    No active Golden/Death Cross, RSI Divergence, or Range Breakout detected on the latest bar close.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {technicals.detectedSignals.map((sig, i) => (
                      <div
                        key={i}
                        className="rounded border border-slate-200 p-3 dark:border-[#1E2533]"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-slate-900 dark:text-white">{sig.label}</span>
                          <span
                            className={`font-mono text-[11px] font-semibold ${
                              sig.bias === 'BULLISH' ? 'text-emerald-500' : 'text-red-500'
                            }`}
                          >
                            {sig.bias} · {sig.strength}
                          </span>
                        </div>
                        <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-400">
                          {sig.explanation}
                        </p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3 pt-2 text-xs">
                  <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
                    <div className="text-[11px] text-slate-500">Key Support Zones</div>
                    <div className="mt-1 font-mono font-semibold text-emerald-500 tabular-nums">
                      {technicals.supportLevels.length > 0
                        ? technicals.supportLevels.map((s) => formatPrice(s)).join(' · ')
                        : '—'}
                    </div>
                  </div>
                  <div className="rounded border border-slate-200 p-3 dark:border-[#1E2533]">
                    <div className="text-[11px] text-slate-500">Key Resistance Zones</div>
                    <div className="mt-1 font-mono font-semibold text-red-500 tabular-nums">
                      {technicals.resistanceLevels.length > 0
                        ? technicals.resistanceLevels.map((r) => formatPrice(r)).join(' · ')
                        : '—'}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {activeTab === 'gemini' && (
            <div className="space-y-3">
              {aiError && (
                <div className="rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
                  {aiError}
                </div>
              )}
              {aiLoading ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  Generating grounded Gemini explanation from live forecast models &amp; technical structure...
                </div>
              ) : aiRationale ? (
                <div className="whitespace-pre-wrap rounded border border-slate-200 bg-slate-50 p-4 text-xs leading-relaxed text-slate-800 dark:border-[#1E2533] dark:bg-[#131822] dark:text-slate-200">
                  {aiRationale}
                </div>
              ) : (
                <div className="py-10 text-center text-xs text-slate-500">
                  Click <strong>Explain Forecast</strong> above to ask Gemini AI to explain model agreement, conflicting signals, uncertainty drivers, and prediction shifts.
                </div>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
