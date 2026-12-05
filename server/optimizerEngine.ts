import type {
  Candle,
  OptimizerCandidateResult,
  StrategyConfig,
  StrategyExperimentResult,
  StrategyType,
  Timeframe,
  TradingPair,
} from '../shared/types.ts';
import { marketData } from './marketData.ts';
import { evaluateStrategySignal } from './strategyEngine.ts';

interface SimSummary {
  returnPct: number;
  maxDrawdownPct: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  winRatePct: number;
  totalTrades: number;
}

function simulateSlice(
  candles: Candle[],
  strategy: StrategyConfig,
  timeframe: Timeframe,
  feePct: number,
  slippagePct: number
): SimSummary {
  const initialCapital = 100000;
  let cash = initialCapital;
  let qty = 0;
  let costBasis = 0;
  let entryPrice = 0;
  let slPrice = 0;
  let tpPrice = 0;
  let peak = initialCapital;
  let maxDd = 0;
  let prevEq = initialCapital;
  const barReturns: number[] = [];
  let wins = 0;
  let trades = 0;

  const warmup = Math.min(35, Math.floor(candles.length * 0.2));
  for (let i = warmup; i < candles.length - 1; i++) {
    const bar = candles[i];
    const nextBar = candles[i + 1];

    if (qty > 0) {
      let exitPx = 0;
      if (slPrice > 0 && bar.low <= slPrice) {
        exitPx = slPrice * (1 - slippagePct / 100);
      } else if (tpPrice > 0 && bar.high >= tpPrice) {
        exitPx = tpPrice * (1 - slippagePct / 100);
      }
      if (exitPx > 0) {
        const proceeds = qty * exitPx;
        const exitFee = proceeds * (feePct / 100);
        const pnl = proceeds - costBasis - exitFee;
        cash += proceeds - exitFee;
        trades += 1;
        if (pnl > 0) wins += 1;
        qty = 0;
        costBasis = 0;
      }
    }

    const slice = candles.slice(0, i + 1);
    const ev = evaluateStrategySignal(strategy, slice);

    if (qty === 0 && ev.signal === 'BUY') {
      const alloc = Math.min(Math.max(strategy.positionSizePct, 5), 90) / 100;
      const spend = cash * alloc;
      const execPx = nextBar.open * (1 + slippagePct / 100);
      const fee = spend * (feePct / 100);
      const net = spend - fee;
      if (net > 10 && execPx > 0) {
        qty = net / execPx;
        costBasis = net + fee;
        entryPrice = execPx;
        cash -= costBasis;
        slPrice = execPx * (1 - strategy.stopLossPct / 100);
        tpPrice = execPx * (1 + strategy.takeProfitPct / 100);
      }
    } else if (qty > 0 && ev.signal === 'SELL') {
      const execPx = nextBar.open * (1 - slippagePct / 100);
      const proceeds = qty * execPx;
      const exitFee = proceeds * (feePct / 100);
      const pnl = proceeds - costBasis - exitFee;
      cash += proceeds - exitFee;
      trades += 1;
      if (pnl > 0) wins += 1;
      qty = 0;
      costBasis = 0;
      void entryPrice;
    }

    const eq = cash + qty * bar.close;
    peak = Math.max(peak, eq);
    const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
    maxDd = Math.max(maxDd, dd);
    if (prevEq > 0) barReturns.push((eq - prevEq) / prevEq);
    prevEq = eq;
  }

  const finalEq = cash + qty * candles[candles.length - 1].close;
  if (qty > 0) {
    trades += 1;
    if (qty * candles[candles.length - 1].close > costBasis) wins += 1;
  }
  const returnPct = ((finalEq - initialCapital) / initialCapital) * 100;
  const winRatePct = trades > 0 ? (wins / trades) * 100 : 0;

  const periodsPerYear =
    timeframe === '1d' ? 365 : timeframe === '4h' ? 2190 : timeframe === '1h' ? 8760 : 252;

  let sharpe = 0;
  let sortino = 0;
  if (barReturns.length > 3) {
    const mean = barReturns.reduce((a, b) => a + b, 0) / barReturns.length;
    const varAll = barReturns.reduce((a, b) => a + (b - mean) ** 2, 0) / barReturns.length;
    const stdAll = Math.sqrt(varAll);
    const down = barReturns.filter((r) => r < 0);
    const downDev = Math.sqrt(
      (down.length > 0 ? down.reduce((a, b) => a + b * b, 0) : 0) / Math.max(barReturns.length, 1)
    );
    sharpe = stdAll > 1e-9 ? (mean / stdAll) * Math.sqrt(periodsPerYear) : 0;
    sortino = downDev > 1e-9 ? (mean / downDev) * Math.sqrt(periodsPerYear) : sharpe;
  }

  const calmar = maxDd > 0.25 ? returnPct / maxDd : returnPct > 0 ? returnPct * 2 : 0;

  return {
    returnPct: Number(returnPct.toFixed(2)),
    maxDrawdownPct: Number(maxDd.toFixed(2)),
    sharpe: Number(Math.max(-6, Math.min(8, sharpe)).toFixed(2)),
    sortino: Number(Math.max(-6, Math.min(10, sortino)).toFixed(2)),
    calmar: Number(Math.max(-6, Math.min(12, calmar)).toFixed(2)),
    winRatePct: Number(winRatePct.toFixed(1)),
    totalTrades: trades,
  };
}

function buildParameterGrid(strategyType: StrategyType): Array<{
  params: Record<string, number>;
  stopLossPct: number;
  takeProfitPct: number;
}> {
  const slList = [1.5, 2.5, 4.0];
  const tpList = [3.5, 5.5, 8.0];
  const baseParams: Array<Record<string, number>> = [];

  switch (strategyType) {
    case 'EMA_CROSSOVER':
      baseParams.push(
        { fastPeriod: 9, slowPeriod: 21 },
        { fastPeriod: 12, slowPeriod: 34 },
        { fastPeriod: 20, slowPeriod: 50 }
      );
      break;
    case 'RSI_REVERSAL':
      baseParams.push(
        { period: 10, oversold: 28, overbought: 72 },
        { period: 14, oversold: 30, overbought: 70 },
        { period: 14, oversold: 35, overbought: 68 }
      );
      break;
    case 'MACD_CROSSOVER':
      baseParams.push(
        { fast: 8, slow: 21, signal: 7 },
        { fast: 12, slow: 26, signal: 9 },
        { fast: 16, slow: 32, signal: 9 }
      );
      break;
    case 'BOLLINGER_REVERSAL':
      baseParams.push(
        { period: 18, stdDev: 1.8 },
        { period: 20, stdDev: 2.0 },
        { period: 24, stdDev: 2.2 }
      );
      break;
    case 'VWAP_STRATEGY':
      baseParams.push(
        { lookback: 16, deviationPct: 0.2 },
        { lookback: 24, deviationPct: 0.35 },
        { lookback: 36, deviationPct: 0.5 }
      );
      break;
    case 'MOMENTUM_BREAKOUT':
      baseParams.push(
        { lookback: 14, volumeMult: 1.15 },
        { lookback: 20, volumeMult: 1.3 },
        { lookback: 28, volumeMult: 1.45 }
      );
      break;
    case 'MULTI_INDICATOR':
      baseParams.push(
        { emaFast: 12, emaSlow: 34, rsiMin: 44, rsiMax: 70 },
        { emaFast: 20, emaSlow: 50, rsiMin: 46, rsiMax: 68 },
        { emaFast: 20, emaSlow: 60, rsiMin: 48, rsiMax: 66 }
      );
      break;
    case 'AI_ASSISTED':
      baseParams.push(
        { emaFast: 12, emaSlow: 36, rsiPeriod: 14 },
        { emaFast: 20, emaSlow: 50, rsiPeriod: 14 },
        { emaFast: 24, emaSlow: 65, rsiPeriod: 10 }
      );
      break;
    case 'GRID':
      baseParams.push(
        { lookback: 18, gridLevels: 6, stepPct: 0.6, takeProfitSteps: 2 },
        { lookback: 24, gridLevels: 6, stepPct: 0.85, takeProfitSteps: 2 },
        { lookback: 36, gridLevels: 8, stepPct: 1.1, takeProfitSteps: 2 }
      );
      break;
  }

  const grid: Array<{ params: Record<string, number>; stopLossPct: number; takeProfitPct: number }> = [];
  for (const params of baseParams) {
    for (const stopLossPct of slList) {
      for (const takeProfitPct of tpList) {
        if (takeProfitPct > stopLossPct * 1.2) {
          grid.push({ params, stopLossPct, takeProfitPct });
        }
      }
    }
  }
  return grid;
}

export async function runStrategyOptimization(input: {
  symbol: TradingPair;
  timeframe: Timeframe;
  strategyType: StrategyType;
  objective: 'SHARPE' | 'SORTINO' | 'CALMAR' | 'RETURN_OVER_DD';
  trainSplitPct?: number;
  feePct?: number;
  slippagePct?: number;
}): Promise<StrategyExperimentResult> {
  const trainSplitPct = Math.max(50, Math.min(80, Number(input.trainSplitPct ?? 65)));
  const feePct = Math.max(0, Math.min(3, Number(input.feePct ?? 0.1)));
  const slippagePct = Math.max(0, Math.min(3, Number(input.slippagePct ?? 0.05)));

  const { candles, dataSource } = await marketData.getCandles(input.symbol, input.timeframe, 360);
  if (candles.length < 150) {
    throw new Error(`Insufficient candles (${candles.length}) for walk-forward optimization.`);
  }

  const splitIdx = Math.floor(candles.length * (trainSplitPct / 100));
  const inSampleCandles = candles.slice(0, splitIdx);
  // Overlap 35 warmup bars only for indicator initialization; trades start strictly after warmup
  const oosCandles = candles.slice(Math.max(0, splitIdx - 35));

  const grid = buildParameterGrid(input.strategyType);
  const results: OptimizerCandidateResult[] = [];

  for (const cand of grid) {
    const strat: StrategyConfig = {
      id: 'opt_cand',
      name: `Optimized ${input.strategyType}`,
      type: input.strategyType,
      description: 'Walk-forward candidate',
      symbol: input.symbol,
      timeframe: input.timeframe,
      params: cand.params,
      entryRuleSummary: 'Walk-forward parameter search',
      exitRuleSummary: 'SL/TP & Exit signal',
      stopLossPct: cand.stopLossPct,
      takeProfitPct: cand.takeProfitPct,
      positionSizePct: 20,
      isBuiltin: false,
      createdAt: new Date().toISOString(),
    };

    const isRes = simulateSlice(inSampleCandles, strat, input.timeframe, feePct, slippagePct);
    const oosRes = simulateSlice(oosCandles, strat, input.timeframe, feePct, slippagePct);

    // Overfit penalty: penalize huge IS Sharpe collapse in OOS & zero/low OOS trade sample
    const gap = Math.max(0, isRes.sharpe - oosRes.sharpe);
    const overfitRatio = Number((gap / Math.max(Math.abs(isRes.sharpe), 0.5)).toFixed(2));
    const samplePenalty = oosRes.totalTrades < 2 ? -2.0 : 0;

    let baseObj = oosRes.sharpe;
    if (input.objective === 'SORTINO') baseObj = oosRes.sortino;
    else if (input.objective === 'CALMAR') baseObj = oosRes.calmar;
    else if (input.objective === 'RETURN_OVER_DD') {
      baseObj = oosRes.returnPct / Math.max(oosRes.maxDrawdownPct, 0.5);
    }

    const robustnessScore = Number(
      (baseObj - overfitRatio * 0.85 - oosRes.maxDrawdownPct * 0.04 + samplePenalty).toFixed(3)
    );

    results.push({
      rank: 0,
      params: cand.params,
      stopLossPct: cand.stopLossPct,
      takeProfitPct: cand.takeProfitPct,
      inSampleReturnPct: isRes.returnPct,
      inSampleSharpe: isRes.sharpe,
      outOfSampleReturnPct: oosRes.returnPct,
      outOfSampleSharpe: oosRes.sharpe,
      outOfSampleSortino: oosRes.sortino,
      outOfSampleCalmar: oosRes.calmar,
      maxDrawdownPct: oosRes.maxDrawdownPct,
      winRatePct: oosRes.winRatePct,
      totalTrades: oosRes.totalTrades,
      overfitRatio,
      robustnessScore,
    });
  }

  results.sort((a, b) => b.robustnessScore - a.robustnessScore);
  const topCandidates = results.slice(0, 10).map((r, i) => ({ ...r, rank: i + 1 }));
  const bestCandidate = topCandidates[0];

  let overfittingWarning: string | null = null;
  if (bestCandidate.overfitRatio > 0.65 || bestCandidate.totalTrades < 3) {
    overfittingWarning =
      bestCandidate.totalTrades < 3
        ? 'Low out-of-sample trade count (< 3 trades). Results carry elevated statistical uncertainty.'
        : `High In-Sample to Out-of-Sample decay (Overfit Ratio ${bestCandidate.overfitRatio}). Parameter tuning may not persist in live regimes.`;
  }

  return {
    id: `opt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    symbol: input.symbol,
    timeframe: input.timeframe,
    strategyType: input.strategyType,
    objective: input.objective,
    trainSplitPct,
    walkForwardFolds: 2,
    feePct,
    slippagePct,
    candidatesEvaluated: results.length,
    dataSource,
    bestCandidate,
    topCandidates,
    overfittingWarning,
    createdAt: new Date().toISOString(),
  };
}
