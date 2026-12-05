import { analyzeTechnicalStructure } from '../shared/indicators.ts';
import {
  SUPPORTED_PAIRS,
  type MarketAnomaly,
  type TradingPair,
} from '../shared/types.ts';
import { marketData } from './marketData.ts';
import { quantStore } from './quantStore.ts';

function meanAndStd(values: number[]): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 1 };
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return { mean, std: Math.max(Math.sqrt(variance), 1e-9) };
}

export async function scanMarketAnomalies(
  targetPairs: readonly TradingPair[] = SUPPORTED_PAIRS
): Promise<MarketAnomaly[]> {
  const anomalies: MarketAnomaly[] = [];
  const detectedAt = new Date().toISOString();

  await Promise.all(
    targetPairs.map(async (symbol) => {
      try {
        const { candles, dataSource } = await marketData.getCandles(symbol, '1h', 120);
        if (candles.length < 40) return;

        const latest = candles[candles.length - 1];
        const prev = candles[candles.length - 2];
        const baselineSlice = candles.slice(-31, -1);

        // 1. Volume Spike Detection
        const baseVolumes = baselineSlice.map((c) => c.volume);
        const { mean: volMean, std: volStd } = meanAndStd(baseVolumes);
        const volRatio = volMean > 0 ? latest.volume / volMean : 1;
        const volZ = (latest.volume - volMean) / volStd;

        if (volRatio >= 1.85 || volZ >= 2.0) {
          anomalies.push({
            id: `anom_vol_${symbol.replace('/', '_')}_${latest.time}`,
            symbol,
            category: 'VOLUME_SPIKE',
            severity: volRatio >= 3.0 || volZ >= 3.2 ? 'HIGH' : 'MEDIUM',
            direction: latest.close >= latest.open ? 'UP' : 'DOWN',
            currentPrice: latest.close,
            metricLabel: 'Volume Multiple vs 30h Avg',
            metricValue: Number(volRatio.toFixed(2)),
            baselineValue: Number(volMean.toFixed(2)),
            zScore: Number(volZ.toFixed(2)),
            explanation: `1h volume jumped to ${volRatio.toFixed(2)}x its 30-bar baseline (z=${volZ.toFixed(2)}), indicating abnormal institutional or whale order flow.`,
            detectedAt,
            dataSource,
          });
        }

        // 2. Sudden Price Move (1h & 4h return z-score)
        const baseReturns: number[] = [];
        for (let i = 1; i < baselineSlice.length; i++) {
          baseReturns.push(((baselineSlice[i].close - baselineSlice[i - 1].close) / baselineSlice[i - 1].close) * 100);
        }
        const { mean: retMean, std: retStd } = meanAndStd(baseReturns);
        const currRetPct = prev.close > 0 ? ((latest.close - prev.close) / prev.close) * 100 : 0;
        const retZ = (currRetPct - retMean) / retStd;

        if (Math.abs(retZ) >= 1.9 || Math.abs(currRetPct) >= 2.2) {
          anomalies.push({
            id: `anom_px_${symbol.replace('/', '_')}_${latest.time}`,
            symbol,
            category: 'PRICE_SHOCK',
            severity: Math.abs(retZ) >= 3.0 || Math.abs(currRetPct) >= 4.0 ? 'HIGH' : 'MEDIUM',
            direction: currRetPct >= 0 ? 'UP' : 'DOWN',
            currentPrice: latest.close,
            metricLabel: '1h Price Return %',
            metricValue: Number(currRetPct.toFixed(2)),
            baselineValue: Number(retStd.toFixed(2)),
            zScore: Number(retZ.toFixed(2)),
            explanation: `${symbol} moved ${currRetPct >= 0 ? '+' : ''}${currRetPct.toFixed(2)}% in the latest 1h candle (${Math.abs(retZ).toFixed(1)}σ move vs trailing volatility).`,
            detectedAt,
            dataSource,
          });
        }

        // 3. Volatility Expansion (True Range vs baseline TR)
        const baseRanges = baselineSlice.map((c) => ((c.high - c.low) / Math.max(c.close, 1e-6)) * 100);
        const { mean: rngMean, std: rngStd } = meanAndStd(baseRanges);
        const currRangePct = ((latest.high - latest.low) / Math.max(latest.close, 1e-6)) * 100;
        const rngZ = (currRangePct - rngMean) / rngStd;

        if (currRangePct >= rngMean * 1.9 && rngZ >= 1.7) {
          anomalies.push({
            id: `anom_vola_${symbol.replace('/', '_')}_${latest.time}`,
            symbol,
            category: 'VOLATILITY_EXPANSION',
            severity: rngZ >= 3.0 ? 'HIGH' : currRangePct >= rngMean * 2.3 ? 'MEDIUM' : 'LOW',
            direction: latest.close >= latest.open ? 'UP' : 'DOWN',
            currentPrice: latest.close,
            metricLabel: 'Intraday Range Expansion',
            metricValue: Number(currRangePct.toFixed(2)),
            baselineValue: Number(rngMean.toFixed(2)),
            zScore: Number(rngZ.toFixed(2)),
            explanation: `Candle high-low spread expanded to ${currRangePct.toFixed(2)}% vs ${rngMean.toFixed(2)}% baseline average, signaling breakout or liquidation volatility.`,
            detectedAt,
            dataSource,
          });
        }

        // 4. Momentum Acceleration (3h acceleration vs prior 3h)
        const c3Ago = candles[candles.length - 4]?.close ?? latest.close;
        const c6Ago = candles[candles.length - 7]?.close ?? c3Ago;
        const momRecent = c3Ago > 0 ? ((latest.close - c3Ago) / c3Ago) * 100 : 0;
        const momPrior = c6Ago > 0 ? ((c3Ago - c6Ago) / c6Ago) * 100 : 0;
        const accel = momRecent - momPrior;
        if (Math.abs(accel) >= 2.5 && Math.abs(momRecent) >= 2.0) {
          anomalies.push({
            id: `anom_mom_${symbol.replace('/', '_')}_${latest.time}`,
            symbol,
            category: 'MOMENTUM_ACCELERATION',
            severity: Math.abs(accel) >= 4.5 ? 'HIGH' : 'LOW',
            direction: momRecent >= 0 ? 'UP' : 'DOWN',
            currentPrice: latest.close,
            metricLabel: '3h Momentum Acceleration %',
            metricValue: Number(accel.toFixed(2)),
            baselineValue: Number(momPrior.toFixed(2)),
            zScore: Number((accel / Math.max(retStd * 1.7, 0.5)).toFixed(2)),
            explanation: `3-hour momentum accelerated by ${accel >= 0 ? '+' : ''}${accel.toFixed(2)}% (${momRecent.toFixed(2)}% vs prior ${momPrior.toFixed(2)}%).`,
            detectedAt,
            dataSource,
          });
        }

        // 5. Breakout / Breakdown Setups & Unusual Activity from Technical Engine
        const tech = analyzeTechnicalStructure(candles, symbol, '1h');
        for (const sig of tech.detectedSignals) {
          if (sig.type === 'BREAKOUT' || sig.type === 'BREAKDOWN') {
            anomalies.push({
              id: `anom_brk_${symbol.replace('/', '_')}_${sig.type}_${latest.time}`,
              symbol,
              category: 'BREAKOUT_SETUP',
              severity: sig.strength === 'HIGH' ? 'HIGH' : 'MEDIUM',
              direction: sig.bias === 'BULLISH' ? 'UP' : 'DOWN',
              currentPrice: latest.close,
              metricLabel: sig.label,
              metricValue: tech.volumeRatio ?? 1,
              baselineValue: 1,
              zScore: Number((volZ || 1.2).toFixed(2)),
              explanation: sig.explanation,
              detectedAt,
              dataSource,
            });
          }
        }
      } catch {
        // Skip isolated pair failure without breaking scanner
      }
    })
  );

  const severityRank: Record<MarketAnomaly['severity'], number> = {
    HIGH: 3,
    MEDIUM: 2,
    LOW: 1,
  };
  const sorted = anomalies.sort(
    (a, b) =>
      severityRank[b.severity] - severityRank[a.severity] || Math.abs(b.zScore) - Math.abs(a.zScore)
  );
  void quantStore.saveAnomalies(sorted);
  return sorted;
}
