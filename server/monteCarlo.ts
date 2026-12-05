import type { MonteCarloResult, TradingPair } from '../shared/types.ts';
import { marketData } from './marketData.ts';

function mulberry32(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t += 0x6d2b79f5;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r ^= r + Math.imul(r ^ (r >>> 7), 61 | r);
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

export async function runMonteCarloSimulation(input: {
  symbol: TradingPair | 'PORTFOLIO';
  startingCapital: number;
  numSimulations?: number;
  horizonDays?: number;
  portfolioHoldings?: Array<{ symbol: TradingPair; weightPct: number }>;
  seed?: number;
}): Promise<MonteCarloResult> {
  const startingCapital = Math.max(100, Number(input.startingCapital) || 100000);
  const numSimulations = Math.max(1000, Math.min(10000, Math.round(Number(input.numSimulations ?? 2000))));
  const horizonDays = Math.max(5, Math.min(365, Math.round(Number(input.horizonDays ?? 30))));
  const seed = Number.isFinite(input.seed) ? Number(input.seed) : Math.floor(Date.now() % 1000000);

  // Extract empirical daily log-return pool from historical Binance/simulated candles
  const dailyLogReturns: number[] = [];

  if (input.symbol === 'PORTFOLIO' && input.portfolioHoldings && input.portfolioHoldings.length > 0) {
    const active = input.portfolioHoldings.filter((h) => h.weightPct > 0);
    const totalWeight = active.reduce((a, b) => a + b.weightPct, 0) || 100;
    const perAssetSeries = await Promise.all(
      active.map(async (h) => {
        const { candles } = await marketData.getCandles(h.symbol, '1d', 150);
        const rets: number[] = [];
        for (let i = 1; i < candles.length; i++) {
          rets.push(Math.log(Math.max(candles[i].close, 1e-8) / Math.max(candles[i - 1].close, 1e-8)));
        }
        return { weight: h.weightPct / totalWeight, rets };
      })
    );
    const minLen = Math.min(...perAssetSeries.map((s) => s.rets.length));
    for (let i = 0; i < minLen; i++) {
      let portRet = 0;
      for (const s of perAssetSeries) {
        portRet += s.weight * s.rets[i];
      }
      dailyLogReturns.push(portRet);
    }
  } else {
    const targetPair: TradingPair = input.symbol === 'PORTFOLIO' ? 'BTC/USDT' : input.symbol;
    const { candles } = await marketData.getCandles(targetPair, '1d', 180);
    for (let i = 1; i < candles.length; i++) {
      dailyLogReturns.push(
        Math.log(Math.max(candles[i].close, 1e-8) / Math.max(candles[i - 1].close, 1e-8))
      );
    }
  }

  if (dailyLogReturns.length < 20) {
    throw new Error('Insufficient daily return history for Monte Carlo simulation.');
  }

  const nObs = dailyLogReturns.length;
  const meanDaily = dailyLogReturns.reduce((a, b) => a + b, 0) / nObs;
  const varDaily =
    dailyLogReturns.reduce((a, b) => a + (b - meanDaily) ** 2, 0) / nObs;
  const stdDaily = Math.sqrt(varDaily);

  const annualizedDriftPct = Number((meanDaily * 365 * 100).toFixed(2));
  const annualizedVolPct = Number((stdDaily * Math.sqrt(365) * 100).toFixed(2));

  const rand = mulberry32(seed);
  const finalValues: number[] = [];
  const maxDrawdowns: number[] = [];
  const samplePaths: number[][] = [];
  const sampleStride = Math.max(1, Math.floor(numSimulations / 24));

  for (let s = 0; s < numSimulations; s++) {
    let eq = startingCapital;
    let peak = startingCapital;
    let maxDd = 0;
    const keepSample = samplePaths.length < 24 && s % sampleStride === 0;
    const path: number[] = keepSample ? [Number(eq.toFixed(2))] : [];

    for (let d = 0; d < horizonDays; d++) {
      // Empirical bootstrap with mild Gaussian perturbation for tail smoothness
      const pick = dailyLogReturns[Math.floor(rand() * nObs)];
      const u1 = Math.max(1e-8, rand());
      const u2 = rand();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      const shock = pick * 0.85 + (meanDaily + stdDaily * z) * 0.15;
      eq = Math.max(1, eq * Math.exp(shock));
      peak = Math.max(peak, eq);
      const dd = peak > 0 ? ((peak - eq) / peak) * 100 : 0;
      maxDd = Math.max(maxDd, dd);
      if (keepSample) {
        path.push(Number(eq.toFixed(2)));
      }
    }

    finalValues.push(eq);
    maxDrawdowns.push(maxDd);
    if (keepSample) {
      samplePaths.push(path);
    }
  }

  const sortedFinals = [...finalValues].sort((a, b) => a - b);
  const sortedDds = [...maxDrawdowns].sort((a, b) => a - b);

  const meanFinalValue = finalValues.reduce((a, b) => a + b, 0) / numSimulations;
  const medianFinalValue = quantile(sortedFinals, 0.5);
  const p5FinalValue = quantile(sortedFinals, 0.05);
  const p25FinalValue = quantile(sortedFinals, 0.25);
  const p75FinalValue = quantile(sortedFinals, 0.75);
  const p95FinalValue = quantile(sortedFinals, 0.95);

  const lossCount = finalValues.filter((v) => v < startingCapital).length;
  const probabilityOfLossPct = (lossCount / numSimulations) * 100;

  // 95% Expected Shortfall (average loss in worst 5% scenarios)
  const tailCount = Math.max(1, Math.floor(numSimulations * 0.05));
  const tailMean =
    sortedFinals.slice(0, tailCount).reduce((a, b) => a + b, 0) / tailCount;
  const expectedShortfall95Usd = Math.max(0, startingCapital - tailMean);

  // Build 10-bucket return distribution histogram
  const returnsPct = finalValues.map((v) => ((v - startingCapital) / startingCapital) * 100);
  const minRet = Math.floor(Math.min(...returnsPct) / 5) * 5;
  const maxRet = Math.ceil(Math.max(...returnsPct) / 5) * 5;
  const numBuckets = 10;
  const span = Math.max(10, maxRet - minRet);
  const step = span / numBuckets;
  const histogram: Array<{ bucketLabel: string; count: number; pct: number }> = [];
  for (let b = 0; b < numBuckets; b++) {
    const lo = minRet + b * step;
    const hi = lo + step;
    const count = returnsPct.filter((r) =>
      b === numBuckets - 1 ? r >= lo && r <= hi : r >= lo && r < hi
    ).length;
    histogram.push({
      bucketLabel: `${lo >= 0 ? '+' : ''}${lo.toFixed(0)}% to ${hi >= 0 ? '+' : ''}${hi.toFixed(0)}%`,
      count,
      pct: Number(((count / numSimulations) * 100).toFixed(1)),
    });
  }

  return {
    id: `mc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    symbol: input.symbol,
    startingCapital: Number(startingCapital.toFixed(2)),
    numSimulations,
    horizonDays,
    seed,
    annualizedDriftPct,
    annualizedVolPct,
    medianFinalValue: Number(medianFinalValue.toFixed(2)),
    meanFinalValue: Number(meanFinalValue.toFixed(2)),
    p5FinalValue: Number(p5FinalValue.toFixed(2)),
    p25FinalValue: Number(p25FinalValue.toFixed(2)),
    p75FinalValue: Number(p75FinalValue.toFixed(2)),
    p95FinalValue: Number(p95FinalValue.toFixed(2)),
    medianMaxDrawdownPct: Number(quantile(sortedDds, 0.5).toFixed(2)),
    p95MaxDrawdownPct: Number(quantile(sortedDds, 0.95).toFixed(2)),
    probabilityOfLossPct: Number(probabilityOfLossPct.toFixed(1)),
    expectedShortfall95Usd: Number(expectedShortfall95Usd.toFixed(2)),
    samplePaths,
    returnHistogram: histogram,
    disclaimer:
      'Hypothetical Monte Carlo simulation using historical bootstrapped volatility and drift. Simulated return paths are probabilistic risk estimates only and never guarantee future performance.',
    createdAt: new Date().toISOString(),
  };
}
