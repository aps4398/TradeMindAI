import { useState } from 'react';
import { BrainCircuit, Pause, Play, Plus, Square, Trash2, Zap } from 'lucide-react';
import {
  SUPPORTED_PAIRS,
  TIMEFRAMES,
  type AccountState,
  type BotConfig,
  type BotLogEntry,
  type Holding,
  type StrategyConfig,
  type StrategyType,
  type Timeframe,
  type TradingPair,
} from '../../shared/types.ts';
import { authedFetch } from '../lib/firestoreStore.ts';
import { formatDateTime, formatPrice, formatUsd } from '../utils/format.ts';

interface StrategyLabViewProps {
  strategies: StrategyConfig[];
  botConfig: BotConfig;
  botLogs: BotLogEntry[];
  account: AccountState;
  holdings: Holding[];
  onSaveStrategy: (payload: Omit<StrategyConfig, 'id' | 'isBuiltin' | 'createdAt'>) => Promise<void>;
  onDeleteStrategy: (id: string) => Promise<void>;
  onUpdateBotConfig: (patch: Partial<BotConfig>) => Promise<void>;
  onSetBotStatus: (status: 'RUNNING' | 'PAUSED' | 'STOPPED') => Promise<void>;
  onBotTickNow: () => Promise<void>;
  onSendToBacktest: (strategyId: string, symbol: TradingPair, timeframe: Timeframe) => void;
}

const STRATEGY_TYPES: Array<{ value: StrategyType; label: string }> = [
  { value: 'EMA_CROSSOVER', label: 'EMA Crossover' },
  { value: 'RSI_REVERSAL', label: 'RSI Reversal' },
  { value: 'MACD_CROSSOVER', label: 'MACD Crossover' },
  { value: 'BOLLINGER_REVERSAL', label: 'Bollinger Band Reversal' },
  { value: 'VWAP_STRATEGY', label: 'VWAP Pullback' },
  { value: 'MOMENTUM_BREAKOUT', label: 'Momentum Breakout' },
  { value: 'MULTI_INDICATOR', label: 'Multi-Indicator Confirmation' },
  { value: 'AI_ASSISTED', label: 'AI-Assisted Quant' },
  { value: 'GRID', label: 'Adaptive Range Grid' },
];

export function StrategyLabView({
  strategies,
  botConfig,
  botLogs,
  account,
  holdings,
  onSaveStrategy,
  onDeleteStrategy,
  onUpdateBotConfig,
  onSetBotStatus,
  onBotTickNow,
  onSendToBacktest,
}: StrategyLabViewProps) {
  const [selectedId, setSelectedId] = useState<string>(strategies[0]?.id || 'strat_ema_cross');
  const selectedStrategy = strategies.find((s) => s.id === selectedId) || strategies[0];

  // Builder state
  const [name, setName] = useState('Custom Momentum Rule');
  const [type, setType] = useState<StrategyType>('EMA_CROSSOVER');
  const [symbol, setSymbol] = useState<TradingPair>('BTC/USDT');
  const [timeframe, setTimeframe] = useState<Timeframe>('1h');
  const [paramsText, setParamsText] = useState('{"fastPeriod": 12, "slowPeriod": 26}');
  const [entryRule, setEntryRule] = useState('Fast EMA crosses above Slow EMA');
  const [exitRule, setExitRule] = useState('Fast EMA crosses below Slow EMA or SL/TP');
  const [stopLossPct, setStopLossPct] = useState('2.0');
  const [takeProfitPct, setTakeProfitPct] = useState('4.5');
  const [positionSizePct, setPositionSizePct] = useState('10');
  const [builderMsg, setBuilderMsg] = useState<string | null>(null);

  // AI review state
  const [aiReview, setAiReview] = useState<string | null>(null);
  const [aiReviewLoading, setAiReviewLoading] = useState(false);
  const [aiReviewError, setAiReviewError] = useState<string | null>(null);

  // Bot controls
  const [botInterval, setBotInterval] = useState(String(botConfig.intervalSec));
  const [botMaxPos, setBotMaxPos] = useState(String(botConfig.maxPositionPct));
  const [botSl, setBotSl] = useState(String(botConfig.stopLossPct));
  const [botTp, setBotTp] = useState(String(botConfig.takeProfitPct));
  const [tickLoading, setTickLoading] = useState(false);

  const loadTemplateIntoBuilder = (s: StrategyConfig) => {
    setSelectedId(s.id);
    setName(`${s.name} (Custom)`);
    setType(s.type);
    setSymbol(s.symbol);
    setTimeframe(s.timeframe);
    setParamsText(JSON.stringify(s.params));
    setEntryRule(s.entryRuleSummary);
    setExitRule(s.exitRuleSummary);
    setStopLossPct(String(s.stopLossPct));
    setTakeProfitPct(String(s.takeProfitPct));
    setPositionSizePct(String(s.positionSizePct));
    setAiReview(null);
    setAiReviewError(null);
  };

  const handleSaveCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    setBuilderMsg(null);
    let parsedParams: Record<string, number> = {};
    try {
      parsedParams = JSON.parse(paramsText) as Record<string, number>;
    } catch {
      setBuilderMsg('Indicator parameters must be valid JSON.');
      return;
    }

    await onSaveStrategy({
      name,
      type,
      description: `Custom ${type.replace('_', ' ')} strategy on ${symbol} (${timeframe})`,
      symbol,
      timeframe,
      params: parsedParams,
      entryRuleSummary: entryRule,
      exitRuleSummary: exitRule,
      stopLossPct: Number(stopLossPct) || 2,
      takeProfitPct: Number(takeProfitPct) || 4,
      positionSizePct: Number(positionSizePct) || 10,
    });
    setBuilderMsg('Custom strategy saved to Cloud Firestore.');
  };

  const handleAiReview = async () => {
    if (!selectedStrategy) return;
    setAiReviewLoading(true);
    setAiReviewError(null);
    try {
      const res = await authedFetch('/api/ai/strategy-review', {
        method: 'POST',
        body: JSON.stringify({
          strategy: selectedStrategy,
          portfolioContext: { account, holdings },
        }),
      });
      const data = (await res.json()) as { review?: string; error?: string };
      if (!res.ok) throw new Error(data.error || 'AI strategy audit failed.');
      setAiReview(data.review || '');
    } catch (err) {
      setAiReviewError(err instanceof Error ? err.message : 'Unable to audit strategy.');
    } finally {
      setAiReviewLoading(false);
    }
  };

  const toggleBotPair = (pair: TradingPair) => {
    const exists = botConfig.pairs.includes(pair);
    const nextPairs = exists
      ? botConfig.pairs.filter((p) => p !== pair)
      : [...botConfig.pairs, pair];
    if (nextPairs.length > 0) {
      void onUpdateBotConfig({ pairs: nextPairs });
    }
  };

  return (
    <div className="space-y-6">
      {/* Top: Strategy Catalog + Parameter Builder */}
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Built-in & Custom Strategies List */}
        <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C] xl:col-span-5">
          <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
            Strategy Library ({strategies.length})
          </h2>
          <p className="mb-3 text-xs text-slate-500">
            Deterministic, zero-look-ahead strategies ready for backtesting or automated paper execution
          </p>

          <div className="max-h-[430px] space-y-2 overflow-y-auto pr-1">
            {strategies.map((s) => {
              const active = s.id === selectedStrategy?.id;
              return (
                <div
                  key={s.id}
                  onClick={() => loadTemplateIntoBuilder(s)}
                  className={`cursor-pointer rounded-md border p-3 text-xs transition-colors ${
                    active
                      ? 'border-blue-500/60 bg-blue-600/8 dark:bg-blue-500/12'
                      : 'border-slate-200 hover:bg-slate-50 dark:border-[#1E2533] dark:hover:bg-[#161B26]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900 dark:text-white">{s.name}</span>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-slate-500">
                        {s.isBuiltin ? 'Built-in' : 'Custom'} · {s.symbol} · {s.timeframe}
                      </span>
                      {!s.isBuiltin && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onDeleteStrategy(s.id);
                          }}
                          className="text-slate-400 hover:text-red-500"
                          aria-label="Delete custom strategy"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="mt-1 text-slate-500 dark:text-slate-400">{s.description}</p>
                  <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                    <span>
                      SL {s.stopLossPct}% · TP {s.takeProfitPct}% · Size {s.positionSizePct}%
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSendToBacktest(s.id, s.symbol, s.timeframe);
                      }}
                      className="font-medium text-blue-600 hover:underline dark:text-blue-400"
                    >
                      Backtest
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Custom Strategy Configurator + AI Strategy Audit */}
        <div className="space-y-6 xl:col-span-7">
          <div className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                  Strategy Builder &amp; Validation
                </h2>
                <p className="text-xs text-slate-500">
                  Customize parameters and save deterministic rules
                </p>
              </div>
              {selectedStrategy && (
                <button
                  type="button"
                  disabled={aiReviewLoading}
                  onClick={() => void handleAiReview()}
                  className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
                >
                  <BrainCircuit className="h-3.5 w-3.5 text-blue-500" />
                  <span>{aiReviewLoading ? 'Auditing...' : 'AI Validate Strategy'}</span>
                </button>
              )}
            </div>

            <form onSubmit={(e) => void handleSaveCustom(e)} className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-slate-500">Strategy Name</label>
                <input
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Rule Engine</label>
                <select
                  value={type}
                  onChange={(e) => setType(e.target.value as StrategyType)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
                >
                  {STRATEGY_TYPES.map((st) => (
                    <option key={st.value} value={st.value}>
                      {st.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block text-slate-500">Default Pair</label>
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
              <div>
                <label className="mb-1 block text-slate-500">Position Size (%)</label>
                <input
                  type="number"
                  step="1"
                  min="1"
                  max="20"
                  value={positionSizePct}
                  onChange={(e) => setPositionSizePct(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>

              <div>
                <label className="mb-1 block text-slate-500">Stop-Loss (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={stopLossPct}
                  onChange={(e) => setStopLossPct(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Take-Profit (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={takeProfitPct}
                  onChange={(e) => setTakeProfitPct(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Indicator Params (JSON)</label>
                <input
                  type="text"
                  value={paramsText}
                  onChange={(e) => setParamsText(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>

              <div className="sm:col-span-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-slate-500">Entry Condition</label>
                  <input
                    type="text"
                    value={entryRule}
                    onChange={(e) => setEntryRule(e.target.value)}
                    className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-500">Exit Condition</label>
                  <input
                    type="text"
                    value={exitRule}
                    onChange={(e) => setExitRule(e.target.value)}
                    className="w-full rounded border border-slate-200 bg-slate-50 px-3 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
                  />
                </div>
              </div>

              <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-1">
                {builderMsg ? (
                  <span className="text-xs text-emerald-500">{builderMsg}</span>
                ) : (
                  <span className="text-xs text-slate-500">
                    Saved strategies can be backtested or assigned to the Paper Bot.
                  </span>
                )}
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Save Custom Strategy</span>
                </button>
              </div>
            </form>

            {aiReviewError && (
              <div className="mt-4 rounded border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-400">
                {aiReviewError}
              </div>
            )}
            {aiReview && (
              <div className="mt-4 rounded border border-blue-500/30 bg-blue-500/5 p-4 text-xs leading-relaxed text-slate-700 dark:text-slate-200">
                <div className="mb-1.5 font-semibold text-blue-500">
                  Gemini Strategy Validation ({selectedStrategy?.name})
                </div>
                <div className="whitespace-pre-wrap">{aiReview}</div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom: Automated Paper Trading Bot Engine */}
      <section className="rounded-md border border-slate-200 bg-white p-5 dark:border-[#1E2533] dark:bg-[#10141C]">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4 dark:border-[#1E2533]">
          <div>
            <div className="flex items-center gap-3">
              <h2 className="font-display text-sm font-semibold text-slate-900 dark:text-white">
                Automated Paper Trading Engine
              </h2>
              <span
                className={`text-xs font-semibold ${
                  botConfig.status === 'RUNNING'
                    ? 'text-emerald-500'
                    : botConfig.status === 'PAUSED'
                      ? 'text-amber-500'
                      : 'text-slate-500'
                }`}
              >
                Status: {botConfig.status} · Demo Environment Only
              </span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              Evaluates selected strategy on live market feeds and routes signals through the server Risk Engine.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {botConfig.status !== 'RUNNING' ? (
              <button
                type="button"
                onClick={() => void onSetBotStatus('RUNNING')}
                className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <Play className="h-3.5 w-3.5" />
                <span>{botConfig.status === 'PAUSED' ? 'Resume Bot' : 'Start Bot'}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void onSetBotStatus('PAUSED')}
                className="inline-flex items-center gap-1.5 rounded bg-amber-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-amber-700"
              >
                <Pause className="h-3.5 w-3.5" />
                <span>Pause Bot</span>
              </button>
            )}

            <button
              type="button"
              disabled={botConfig.status === 'STOPPED'}
              onClick={() => void onSetBotStatus('STOPPED')}
              className="inline-flex items-center gap-1.5 rounded border border-red-500/40 px-3 py-2 text-xs font-medium text-red-500 hover:bg-red-500/10 disabled:opacity-40"
            >
              <Square className="h-3.5 w-3.5" />
              <span>Stop</span>
            </button>

            <button
              type="button"
              disabled={tickLoading}
              onClick={async () => {
                setTickLoading(true);
                await onBotTickNow();
                setTickLoading(false);
              }}
              className="inline-flex items-center gap-1.5 rounded border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-[#1E2533] dark:text-slate-200 dark:hover:bg-[#161B26]"
            >
              <Zap className="h-3.5 w-3.5 text-blue-500" />
              <span>{tickLoading ? 'Scanning...' : 'Run Evaluation Now'}</span>
            </button>
          </div>
        </div>

        {/* Bot Config & Stats */}
        <div className="mt-4 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block text-slate-500">Active Bot Strategy</label>
              <select
                value={botConfig.strategyId}
                onChange={(e) => void onUpdateBotConfig({ strategyId: e.target.value })}
                className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-2 dark:border-[#1E2533] dark:bg-[#161B26]"
              >
                {strategies.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.timeframe})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-slate-500">Monitored Pairs</label>
              <div className="flex flex-wrap gap-1.5">
                {SUPPORTED_PAIRS.map((pair) => {
                  const active = botConfig.pairs.includes(pair);
                  return (
                    <button
                      key={pair}
                      type="button"
                      onClick={() => toggleBotPair(pair)}
                      className={`rounded border px-2 py-1 text-[11px] font-medium ${
                        active
                          ? 'border-blue-500 bg-blue-600/15 text-blue-600 dark:text-blue-400'
                          : 'border-slate-200 text-slate-500 dark:border-[#1E2533]'
                      }`}
                    >
                      {pair.replace('/USDT', '')}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-slate-500">Interval (sec)</label>
                <input
                  type="number"
                  min="10"
                  value={botInterval}
                  onChange={(e) => setBotInterval(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Max Size (%)</label>
                <input
                  type="number"
                  min="1"
                  max="20"
                  value={botMaxPos}
                  onChange={(e) => setBotMaxPos(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Stop-Loss (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={botSl}
                  onChange={(e) => setBotSl(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-500">Take-Profit (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={botTp}
                  onChange={(e) => setBotTp(e.target.value)}
                  className="w-full rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono dark:border-[#1E2533] dark:bg-[#161B26]"
                />
              </div>
            </div>

            <button
              type="button"
              onClick={() =>
                void onUpdateBotConfig({
                  intervalSec: Number(botInterval) || 30,
                  maxPositionPct: Number(botMaxPos) || 10,
                  stopLossPct: Number(botSl) || 2,
                  takeProfitPct: Number(botTp) || 4,
                })
              }
              className="w-full rounded border border-slate-200 py-1.5 font-medium hover:bg-slate-50 dark:border-[#1E2533] dark:hover:bg-[#161B26]"
            >
              Apply Bot Parameters
            </button>

            <div className="grid grid-cols-2 gap-2 border-t border-slate-200 pt-3 font-mono tabular-nums dark:border-[#1E2533]">
              <div>
                <div className="text-[11px] text-slate-500">Bot Trades</div>
                <div className="text-sm font-semibold">{botConfig.totalTrades}</div>
              </div>
              <div>
                <div className="text-[11px] text-slate-500">Bot Realized P&amp;L</div>
                <div
                  className={`text-sm font-semibold ${
                    botConfig.botPnl >= 0 ? 'text-emerald-500' : 'text-red-500'
                  }`}
                >
                  {formatUsd(botConfig.botPnl, true)}
                </div>
              </div>
            </div>
          </div>

          {/* Bot Activity & Signal Log */}
          <div className="lg:col-span-2">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-semibold text-slate-900 dark:text-white">
                Bot Signal &amp; Execution History
              </span>
              <span className="text-slate-500">
                Last tick: {formatDateTime(botConfig.lastTickAt)}
              </span>
            </div>
            <div className="max-h-72 overflow-y-auto rounded border border-slate-200 dark:border-[#1E2533]">
              {botLogs.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-500">
                  No bot evaluations recorded yet. Click <strong>Start Bot</strong> or <strong>Run Evaluation Now</strong>.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 dark:bg-[#131822]">
                    <tr className="border-b border-slate-200 text-slate-500 dark:border-[#1E2533]">
                      <th className="px-3 py-2 font-medium">Time</th>
                      <th className="px-3 py-2 font-medium">Pair</th>
                      <th className="px-3 py-2 font-medium">Signal</th>
                      <th className="px-3 py-2 text-right font-medium">Price</th>
                      <th className="px-3 py-2 font-medium">Reason &amp; Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-[#1E2533]">
                    {botLogs.map((log) => (
                      <tr key={log.id}>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                          {formatDateTime(log.timestamp)}
                        </td>
                        <td className="px-3 py-2 font-semibold whitespace-nowrap">{log.symbol}</td>
                        <td
                          className={`px-3 py-2 font-semibold ${
                            log.signal === 'BUY'
                              ? 'text-emerald-500'
                              : log.signal === 'SELL'
                                ? 'text-red-500'
                                : 'text-slate-500'
                          }`}
                        >
                          {log.signal}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">
                          {formatPrice(log.price)}
                        </td>
                        <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                          <div>{log.reason}</div>
                          <div className="text-[11px] text-slate-500">{log.actionTaken}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
