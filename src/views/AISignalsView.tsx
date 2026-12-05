import { useEffect, useState } from 'react';
import { Clock, Pause, Play, RefreshCw, ShieldCheck, Square, XCircle, Zap } from 'lucide-react';
import {
  PREDICTION_HORIZONS,
  SUPPORTED_PAIRS,
  type AccountState,
  type AIOpportunityType,
  type AISignalRecord,
  type AISignalTier,
  type Holding,
  type OrderIntent,
  type OrderRecord,
  type PositionSide,
  type PredictionHorizon,
  type RiskSettings,
  type TradingPair,
} from '../../shared/types.ts';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPct, formatPrice } from '../utils/format.ts';

interface AISignalsViewProps {
  signals: AISignalRecord[];
  account: AccountState;
  holdings: Holding[];
  riskSettings: RiskSettings;
  onSaveSignals: (sigs: AISignalRecord[]) => Promise<void>;
  onUpdateSignalExecution: (
    signalId: string,
    status: AISignalRecord['paperExecutionStatus'],
    orderId: string | null
  ) => Promise<void>;
  onPlaceOrder: (payload: {
    symbol: TradingPair;
    side: 'BUY' | 'SELL';
    positionSide?: PositionSide;
    intent?: OrderIntent;
    leverage?: number;
    type: 'MARKET' | 'LIMIT';
    quantity: number;
    stopLoss?: number | null;
    takeProfit?: number | null;
    strategyName?: string;
    reason?: string;
  }) => Promise<{ success: boolean; error?: string; order?: OrderRecord }>;
}

function tierColor(tier: AISignalTier): string {
  if (tier === 'Strong bullish' || tier === 'Bullish') return 'text-emerald-500';
  if (tier === 'Strong bearish' || tier === 'Bearish') return 'text-red-500';
  return 'text-slate-400';
}

function resolveOpportunityType(sig: AISignalRecord): AIOpportunityType {
  if (sig.opportunityType) return sig.opportunityType;
  if (sig.direction === 'BUY') return 'LONG_OPPORTUNITY';
  if (sig.direction === 'SELL') return 'SHORT_OPPORTUNITY';
  return 'WAIT_NEUTRAL';
}

function formatRemainingTime(expiresAt?: string, nowMs = Date.now()): string {
  if (!expiresAt) return 'Active window';
  const diffMs = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return 'Window expired';
  const totalMin = Math.floor(diffMs / 60000);
  if (totalMin < 60) return `${totalMin}m remaining`;
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  return `${hrs}h ${mins}m remaining`;
}

export function AISignalsView({
  signals,
  account,
  holdings,
  riskSettings,
  onSaveSignals,
  onUpdateSignalExecution,
  onPlaceOrder,
}: AISignalsViewProps) {
  const [horizon, setHorizon] = useState<PredictionHorizon>('4h');
  const [selectedPair, setSelectedPair] = useState<'ALL' | TradingPair>('ALL');
  const [generating, setGenerating] = useState(false);
  const [executingId, setExecutingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Automated AI Paper Execution Guardrails
  const [autoMode, setAutoMode] = useState<'STOPPED' | 'RUNNING' | 'PAUSED'>('STOPPED');
  const [minConfidence, setMinConfidence] = useState<number>(65);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

  const handleGenerateSignals = async () => {
    setGenerating(true);
    setError(null);
    setStatusMessage(null);
    try {
      const body =
        selectedPair === 'ALL'
          ? { pairs: SUPPORTED_PAIRS.slice(0, 6), horizon }
          : { symbol: selectedPair, horizon };

      const res = await authedFetch('/api/quant/signals', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      const data = (await res.json()) as {
        signals?: AISignalRecord[];
        error?: string;
      };
      if (!res.ok || !data.signals) {
        throw new Error(data.error || 'Failed to generate AI signals.');
      }
      await onSaveSignals(data.signals);
      setStatusMessage(`Generated ${data.signals.length} Long/Short AI signal(s) on ${horizon} horizon.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signal generation error.');
    } finally {
      setGenerating(false);
    }
  };

  const executePaperSignal = async (sig: AISignalRecord) => {
    const oppType = resolveOpportunityType(sig);
    if (oppType === 'WAIT_NEUTRAL' || sig.paperExecutionStatus === 'EXECUTED') return;
    setExecutingId(sig.id);
    setError(null);
    try {
      if (account.tradingHalted) {
        await onUpdateSignalExecution(sig.id, 'BLOCKED', null);
        setError(`Paper execution blocked: ${account.haltReason || 'Risk trading halt active.'}`);
        return;
      }

      const targetSide: PositionSide = oppType === 'LONG_OPPORTUNITY' ? 'LONG' : 'SHORT';
      const existingSameSide = holdings.find(
        (h) => h.symbol === sig.symbol && h.side === targetSide && h.quantity > 0
      );
      if (existingSameSide) {
        setError(`An open ${targetSide} position already exists for ${sig.symbol}.`);
        return;
      }

      const riskFraction =
        Math.min(riskSettings.maxPositionExposurePct, riskSettings.maxRiskPerTradePct * 4) / 100;
      const targetUsd = Math.min(account.availableCash * 0.9, account.totalEquity * riskFraction);
      const qty = Number((targetUsd / sig.currentPrice).toFixed(6));

      if (qty * sig.currentPrice < 25) {
        await onUpdateSignalExecution(sig.id, 'BLOCKED', null);
        setError(
          `Insufficient virtual margin balance ($${account.availableCash.toFixed(2)}) for minimum $25 paper ${targetSide} entry.`
        );
        return;
      }

      const intent: OrderIntent = targetSide === 'LONG' ? 'OPEN_LONG' : 'OPEN_SHORT';
      const res = await onPlaceOrder({
        symbol: sig.symbol,
        side: targetSide === 'LONG' ? 'BUY' : 'SELL',
        positionSide: targetSide,
        intent,
        leverage: 1,
        type: 'MARKET',
        quantity: qty,
        stopLoss: sig.stopLossPrice,
        takeProfit: sig.takeProfit1Price,
        strategyName: `AI Signal (${sig.tier})`,
        reason: `${oppType === 'LONG_OPPORTUNITY' ? 'Long opportunity' : 'Short opportunity'} ${sig.horizon} (${sig.calibratedConfidencePct}% alignment)`,
      });
      if (res.success && res.order) {
        await onUpdateSignalExecution(sig.id, 'EXECUTED', res.order.id);
        setStatusMessage(
          `Paper ${targetSide} opened for ${sig.symbol} (Order ${res.order.id}).`
        );
      } else {
        await onUpdateSignalExecution(sig.id, 'BLOCKED', null);
        setError(res.error || 'Paper order rejected by risk guardrails.');
      }
    } finally {
      setExecutingId(null);
    }
  };

  // Safe automated AI signal loop (paper trading only, paused immediately if halted or toggled off)
  useEffect(() => {
    if (autoMode !== 'RUNNING' || account.tradingHalted) return;
    const eligible = signals.find((s) => {
      const opp = resolveOpportunityType(s);
      if (s.paperExecutionStatus !== 'NONE' || opp === 'WAIT_NEUTRAL') return false;
      if (s.calibratedConfidencePct < minConfidence) return false;
      const targetSide: PositionSide = opp === 'LONG_OPPORTUNITY' ? 'LONG' : 'SHORT';
      return !holdings.some((h) => h.symbol === s.symbol && h.side === targetSide);
    });
    if (!eligible || executingId) return;
    void executePaperSignal(eligible);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoMode, signals, account.tradingHalted, minConfidence, holdings.length]);

  const visibleSignals =
    selectedPair === 'ALL' ? signals : signals.filter((s) => s.symbol === selectedPair);

  return (
    <div className="space-y-6">
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-4 dark:border-[#1E2533]">
          <div>
            <h2 className="flex items-center gap-2 font-display text-base font-semibold text-slate-900 dark:text-white">
              <Zap className="h-4 w-4 text-blue-500" />
              <span>AI Two-Way Signal Desk (Long &amp; Short Intelligence)</span>
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              Evaluates Technical Structure (35%), Quantitative Forecast Engine (45%), and Market Sentiment (20%) to emit explicit Long, Short, or Wait/Neutral setups with invalidation zones.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedPair}
              onChange={(e) => setSelectedPair(e.target.value as 'ALL' | TradingPair)}
              className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
            >
              <option value="ALL">Top 6 Pairs Matrix</option>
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

            <button
              type="button"
              disabled={generating}
              onClick={() => void handleGenerateSignals()}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${generating ? 'animate-spin' : ''}`} />
              <span>{generating ? 'Evaluating...' : 'Generate Signals'}</span>
            </button>
          </div>
        </div>

        {/* Auto-Execution Controls (Strict Paper Only) */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded border border-slate-200 p-3 text-xs dark:border-[#1E2533]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-1.5 font-semibold text-slate-900 dark:text-white">
              <ShieldCheck className="h-4 w-4 text-emerald-500" />
              <span>Auto-Execute AI Long/Short Signals (Paper Only):</span>
            </span>
            <span
              className={`font-mono font-semibold ${
                autoMode === 'RUNNING'
                  ? 'text-emerald-500'
                  : autoMode === 'PAUSED'
                    ? 'text-amber-500'
                    : 'text-slate-500'
              }`}
            >
              {autoMode}
            </span>
            <label className="flex items-center gap-1.5 text-slate-500">
              <span>Min Confidence %</span>
              <input
                type="number"
                min={50}
                max={95}
                value={minConfidence}
                onChange={(e) => setMinConfidence(Math.min(95, Math.max(50, Number(e.target.value) || 65)))}
                className="w-16 rounded border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs dark:border-[#1E2533] dark:bg-[#161B26]"
              />
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={autoMode === 'RUNNING' || account.tradingHalted}
              onClick={() => setAutoMode('RUNNING')}
              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              <Play className="h-3 w-3" />
              <span>Start</span>
            </button>
            <button
              type="button"
              disabled={autoMode !== 'RUNNING'}
              onClick={() => setAutoMode('PAUSED')}
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 px-2.5 py-1 text-xs font-medium text-amber-500 hover:bg-amber-500/10 disabled:opacity-40"
            >
              <Pause className="h-3 w-3" />
              <span>Pause</span>
            </button>
            <button
              type="button"
              disabled={autoMode === 'STOPPED'}
              onClick={() => setAutoMode('STOPPED')}
              className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:bg-slate-100 disabled:opacity-40 dark:border-[#1E2533] dark:text-slate-300 dark:hover:bg-[#161B26]"
            >
              <Square className="h-3 w-3" />
              <span>Stop</span>
            </button>
          </div>
        </div>

        {statusMessage && (
          <div className="mt-3 rounded border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-400">
            {statusMessage}
          </div>
        )}
        {error && (
          <div className="mt-3 rounded border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-400">
            {error}
          </div>
        )}
      </section>

      {/* Signal Cards */}
      {visibleSignals.length === 0 ? (
        <section className="rounded-md border border-slate-200 bg-white p-12 text-center text-xs text-slate-500 dark:border-[#1E2533] dark:bg-[#10141C]">
          No AI signals generated yet. Select a horizon and click <strong>Generate Signals</strong> to run the fused Quantitative Signal Engine.
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {visibleSignals.map((sig) => {
            const oppType = resolveOpportunityType(sig);
            const oppLabel =
              oppType === 'LONG_OPPORTUNITY'
                ? 'Long opportunity'
                : oppType === 'SHORT_OPPORTUNITY'
                  ? 'Short opportunity'
                  : 'Wait / neutral';
            const oppBadgeClass =
              oppType === 'LONG_OPPORTUNITY'
                ? 'bg-emerald-500/15 text-emerald-500'
                : oppType === 'SHORT_OPPORTUNITY'
                  ? 'bg-red-500/15 text-red-500'
                  : 'bg-slate-500/15 text-slate-400';

            const entryLow = sig.entryZoneLow ?? sig.currentPrice * 0.996;
            const entryHigh = sig.entryZoneHigh ?? sig.currentPrice * 1.004;
            const invalidation = sig.invalidationPrice ?? sig.stopLossPrice;

            return (
              <section
                key={sig.id}
                className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3 dark:border-[#1E2533]">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display text-sm font-bold text-slate-900 dark:text-white">
                        {sig.symbol}
                      </span>
                      <span className={`rounded px-2 py-0.5 text-[11px] font-bold ${oppBadgeClass}`}>
                        {oppLabel}
                      </span>
                      <span className="font-mono text-xs text-slate-500">{sig.horizon}</span>
                      <span className={`text-xs font-semibold ${tierColor(sig.tier)}`}>
                        {sig.tier}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500">
                      <span>{sig.modelVersion} · {formatDateTime(sig.generatedAt)}</span>
                      <span className="inline-flex items-center gap-1 text-blue-500">
                        <Clock className="h-3 w-3" />
                        {formatRemainingTime(sig.expiresAt, nowMs)}
                      </span>
                    </div>
                  </div>

                  <div className="text-right font-mono tabular-nums">
                    <div className="text-sm font-bold text-slate-900 dark:text-white">
                      {sig.calibratedConfidencePct.toFixed(1)}% Alignment
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Risk: {sig.riskLevel} · R:R {sig.riskRewardRatio.toFixed(2)}x
                    </div>
                  </div>
                </div>

                <div className="mt-3 grid grid-cols-2 gap-3 font-mono text-xs tabular-nums sm:grid-cols-5">
                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Spot / Forecast</div>
                    <div className="font-semibold text-slate-900 dark:text-white">
                      {formatPrice(sig.currentPrice)}
                    </div>
                    <div className={sig.expectedChangePct >= 0 ? 'text-emerald-500' : 'text-red-500'}>
                      {formatPct(sig.expectedChangePct)}
                    </div>
                  </div>

                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Entry Zone</div>
                    {oppType === 'WAIT_NEUTRAL' ? (
                      <div className="text-slate-400">Stand Aside</div>
                    ) : (
                      <>
                        <div className="font-semibold text-blue-500">{formatPrice(entryLow)}</div>
                        <div className="text-slate-500">to {formatPrice(entryHigh)}</div>
                      </>
                    )}
                  </div>

                  <div>
                    <div className="font-sans text-[10px] text-slate-500">Invalidation / SL</div>
                    <div className="font-semibold text-red-500">{formatPrice(sig.stopLossPrice)}</div>
                    <div className="text-[10px] text-slate-500">Inv: {formatPrice(invalidation)}</div>
                  </div>

                  <div>
                    <div className="font-sans text-[10px] text-slate-500">TP1 / TP2 Targets</div>
                    <div className="font-semibold text-emerald-500">
                      {formatPrice(sig.takeProfit1Price)}
                    </div>
                    <div className="text-slate-500">{formatPrice(sig.takeProfit2Price)}</div>
                  </div>

                  <div>
                    <div className="font-sans text-[10px] text-slate-500">S / R &amp; Uncert.</div>
                    <div className="text-slate-700 dark:text-slate-300">
                      S: {sig.supportLevel ? formatPrice(sig.supportLevel) : formatPrice(sig.forecastRangeLow)}
                    </div>
                    <div className="text-slate-500">
                      R: {sig.resistanceLevel ? formatPrice(sig.resistanceLevel) : formatPrice(sig.forecastRangeHigh)}
                    </div>
                  </div>
                </div>

                {/* Multi-Factor Telemetry Strip */}
                {(sig.trendDirection || sig.momentumSummary || sig.volumeConfirmation || sig.volatilitySummary) && (
                  <div className="mt-3 grid grid-cols-2 gap-2 rounded border border-slate-100 bg-slate-50 p-2.5 text-[11px] dark:border-[#1E2533] dark:bg-[#131822] sm:grid-cols-4">
                    <div>
                      <span className="text-slate-500">Trend:</span>{' '}
                      <span className="font-medium text-slate-800 dark:text-slate-200">{sig.trendDirection || 'Mixed'}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Momentum:</span>{' '}
                      <span className="font-medium text-slate-800 dark:text-slate-200">{sig.momentumSummary || 'Neutral'}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Volume:</span>{' '}
                      <span className="font-medium text-slate-800 dark:text-slate-200">{sig.volumeConfirmation || 'Baseline'}</span>
                    </div>
                    <div>
                      <span className="text-slate-500">Volatility / Unc.:</span>{' '}
                      <span className="font-medium text-slate-800 dark:text-slate-200">
                        {sig.volatilitySummary || 'Normal'}
                        {sig.uncertaintyPct !== undefined ? ` (±${sig.uncertaintyPct.toFixed(1)}%)` : ''}
                      </span>
                    </div>
                  </div>
                )}

                {/* Supporting & Conflicting Evidence */}
                <div className="mt-3 grid grid-cols-1 gap-3 border-t border-slate-100 pt-3 text-xs dark:border-[#1E2533] sm:grid-cols-2">
                  <div>
                    <div className="mb-1 text-[11px] font-semibold text-emerald-500">
                      Supporting Evidence
                    </div>
                    <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      {sig.supportingEvidence.map((item, idx) => (
                        <li key={idx}>• {item}</li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="mb-1 text-[11px] font-semibold text-amber-500">
                      Conflicting / Risk Factors
                    </div>
                    <ul className="space-y-1 text-[11px] text-slate-600 dark:text-slate-300">
                      {sig.conflictingEvidence.length > 0 ? (
                        sig.conflictingEvidence.map((item, idx) => <li key={idx}>• {item}</li>)
                      ) : (
                        <li>• Standard crypto volatility &amp; slippage dispersion</li>
                      )}
                    </ul>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 dark:border-[#1E2533]">
                  <div className="font-mono text-[11px] text-slate-500">
                    Tech {sig.technicalScore}/100 · Forecast Bull {sig.mlBullishProb}% · Sent {sig.sentimentScore > 0 ? '+' : ''}
                    {sig.sentimentScore}
                  </div>

                  <div className="flex items-center gap-2">
                    {sig.paperExecutionStatus === 'EXECUTED' ? (
                      <span className="font-mono text-xs font-semibold text-emerald-500">
                        EXECUTED ({sig.executedOrderId})
                      </span>
                    ) : sig.paperExecutionStatus === 'DISMISSED' ? (
                      <span className="font-mono text-xs text-slate-500">DISMISSED</span>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => void onUpdateSignalExecution(sig.id, 'DISMISSED', null)}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 px-2.5 py-1 text-xs text-slate-500 hover:text-slate-800 dark:border-[#1E2533] dark:hover:text-slate-200"
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Dismiss</span>
                        </button>
                        {oppType !== 'WAIT_NEUTRAL' && (
                          <button
                            type="button"
                            disabled={executingId === sig.id}
                            onClick={() => void executePaperSignal(sig)}
                            className={`rounded px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
                              oppType === 'LONG_OPPORTUNITY'
                                ? 'bg-emerald-600 hover:bg-emerald-700'
                                : 'bg-red-600 hover:bg-red-700'
                            }`}
                          >
                            {executingId === sig.id
                              ? 'Executing...'
                              : oppType === 'LONG_OPPORTUNITY'
                                ? 'Execute Paper Long'
                                : 'Execute Paper Short'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
