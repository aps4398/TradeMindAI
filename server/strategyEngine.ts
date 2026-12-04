import {
  calculateATR,
  calculateBollingerBands,
  calculateEMAArr,
  calculateMACD,
  calculateRollingVWAP,
  calculateRSI,
  computeIndicatorSummary,
} from '../shared/indicators.ts';
import {
  SUPPORTED_PAIRS,
  type Candle,
  type StrategyConfig,
  type TradingOpportunity,
} from '../shared/types.ts';
import { db } from './db.ts';
import { marketData } from './marketData.ts';

export interface SignalEvaluation {
  signal: 'BUY' | 'SELL' | 'HOLD';
  reason: string;
  score: number;
}

export function listStrategies(): StrategyConfig[] {
  const rows = db
    .prepare('SELECT * FROM strategies ORDER BY is_builtin DESC, created_at DESC')
    .all() as Array<Record<string, unknown>>;

  return rows.map((r) => ({
    id: String(r.id),
    name: String(r.name),
    type: String(r.type) as StrategyConfig['type'],
    description: String(r.description),
    symbol: String(r.symbol) as StrategyConfig['symbol'],
    timeframe: String(r.timeframe) as StrategyConfig['timeframe'],
    params: JSON.parse(String(r.params_json)) as Record<string, number>,
    entryRuleSummary: String(r.entry_rule_summary),
    exitRuleSummary: String(r.exit_rule_summary),
    stopLossPct: Number(r.stop_loss_pct),
    takeProfitPct: Number(r.take_profit_pct),
    positionSizePct: Number(r.position_size_pct),
    isBuiltin: Number(r.is_builtin) === 1,
    createdAt: String(r.created_at),
  }));
}

export function getStrategyById(id: string): StrategyConfig | null {
  const all = listStrategies();
  return all.find((s) => s.id === id) || null;
}

export function saveCustomStrategy(input: Omit<StrategyConfig, 'id' | 'isBuiltin' | 'createdAt'>): StrategyConfig {
  const id = `strat_custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  const createdAt = new Date().toISOString();

  db.prepare(
    `INSERT INTO strategies (
      id, name, type, description, symbol, timeframe, params_json,
      entry_rule_summary, exit_rule_summary, stop_loss_pct, take_profit_pct,
      position_size_pct, is_builtin, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    input.name.trim(),
    input.type,
    input.description.trim(),
    input.symbol,
    input.timeframe,
    JSON.stringify(input.params),
    input.entryRuleSummary.trim(),
    input.exitRuleSummary.trim(),
    input.stopLossPct,
    input.takeProfitPct,
    input.positionSizePct,
    createdAt
  );

  return {
    id,
    ...input,
    isBuiltin: false,
    createdAt,
  };
}

export function deleteCustomStrategy(id: string): boolean {
  const res = db.prepare('DELETE FROM strategies WHERE id = ? AND is_builtin = 0').run(id);
  return res.changes > 0;
}

/**
 * Evaluates a strategy strictly using closed candles up to `slice` (no look-ahead).
 */
export function evaluateStrategySignal(
  strategy: StrategyConfig,
  slice: Candle[]
): SignalEvaluation {
  if (slice.length < 35) {
    return { signal: 'HOLD', reason: 'Insufficient historical warmup bars', score: 0 };
  }

  const closes = slice.map((c) => c.close);
  const last = slice[slice.length - 1];
  const prev = slice[slice.length - 2];

  switch (strategy.type) {
    case 'EMA_CROSSOVER': {
      const fastP = Math.max(2, Math.round(strategy.params.fastPeriod ?? 20));
      const slowP = Math.max(fastP + 1, Math.round(strategy.params.slowPeriod ?? 50));
      if (slice.length < slowP + 2) {
        return { signal: 'HOLD', reason: `Warming up EMA(${slowP})`, score: 0 };
      }
      const fast = calculateEMAArr(closes, fastP);
      const slow = calculateEMAArr(closes, slowP);
      const fNow = fast[fast.length - 1];
      const fPrev = fast[fast.length - 2];
      const sNow = slow[slow.length - 1];
      const sPrev = slow[slow.length - 2];

      if (fNow !== null && fPrev !== null && sNow !== null && sPrev !== null) {
        if (fPrev <= sPrev && fNow > sNow) {
          return {
            signal: 'BUY',
            reason: `EMA(${fastP}) crossed above EMA(${slowP}) (${fNow.toFixed(2)} > ${sNow.toFixed(2)})`,
            score: 2,
          };
        }
        if (fPrev >= sPrev && fNow < sNow) {
          return {
            signal: 'SELL',
            reason: `EMA(${fastP}) crossed below EMA(${slowP}) (${fNow.toFixed(2)} < ${sNow.toFixed(2)})`,
            score: -2,
          };
        }
      }
      return { signal: 'HOLD', reason: 'No EMA crossover on bar close', score: 0 };
    }

    case 'RSI_REVERSAL': {
      const period = Math.max(5, Math.round(strategy.params.period ?? 14));
      const oversold = strategy.params.oversold ?? 30;
      const overbought = strategy.params.overbought ?? 70;
      const rsiSeries = calculateRSI(slice, period);
      if (rsiSeries.length < 2) {
        return { signal: 'HOLD', reason: 'Warming up RSI', score: 0 };
      }
      const currRsi = rsiSeries[rsiSeries.length - 1].value;
      const prevRsi = rsiSeries[rsiSeries.length - 2].value;

      if (prevRsi <= oversold && currRsi > oversold) {
        return {
          signal: 'BUY',
          reason: `RSI(${period}) reversed up from oversold (${prevRsi.toFixed(1)} -> ${currRsi.toFixed(1)})`,
          score: 2,
        };
      }
      if (prevRsi >= overbought && currRsi < overbought) {
        return {
          signal: 'SELL',
          reason: `RSI(${period}) turned down from overbought (${prevRsi.toFixed(1)} -> ${currRsi.toFixed(1)})`,
          score: -2,
        };
      }
      return { signal: 'HOLD', reason: `RSI(${period}) neutral at ${currRsi.toFixed(1)}`, score: 0 };
    }

    case 'MACD_CROSSOVER': {
      const fast = Math.max(4, Math.round(strategy.params.fast ?? 12));
      const slow = Math.max(fast + 2, Math.round(strategy.params.slow ?? 26));
      const sig = Math.max(3, Math.round(strategy.params.signal ?? 9));
      const macdPts = calculateMACD(slice, fast, slow, sig);
      if (macdPts.length < 2) {
        return { signal: 'HOLD', reason: 'Warming up MACD', score: 0 };
      }
      const cur = macdPts[macdPts.length - 1];
      const prv = macdPts[macdPts.length - 2];

      if (prv.macd <= prv.signal && cur.macd > cur.signal) {
        return {
          signal: 'BUY',
          reason: `MACD crossed above Signal (Hist: +${cur.histogram.toFixed(4)})`,
          score: 2,
        };
      }
      if (prv.macd >= prv.signal && cur.macd < cur.signal) {
        return {
          signal: 'SELL',
          reason: `MACD crossed below Signal (Hist: ${cur.histogram.toFixed(4)})`,
          score: -2,
        };
      }
      return { signal: 'HOLD', reason: 'No MACD crossover', score: 0 };
    }

    case 'BOLLINGER_REVERSAL': {
      const period = Math.max(10, Math.round(strategy.params.period ?? 20));
      const stdDev = strategy.params.stdDev ?? 2;
      const bbs = calculateBollingerBands(slice, period, stdDev);
      if (bbs.length < 2) {
        return { signal: 'HOLD', reason: 'Warming up Bollinger Bands', score: 0 };
      }
      const curBb = bbs[bbs.length - 1];
      const prvBb = bbs[bbs.length - 2];

      if (prev.close <= prvBb.lower && last.close > curBb.lower) {
        return {
          signal: 'BUY',
          reason: `Price reclaimed lower Bollinger Band ($${curBb.lower.toFixed(2)})`,
          score: 2,
        };
      }
      if (prev.close >= prvBb.upper && last.close < curBb.upper) {
        return {
          signal: 'SELL',
          reason: `Price rejected upper Bollinger Band ($${curBb.upper.toFixed(2)})`,
          score: -2,
        };
      }
      return { signal: 'HOLD', reason: 'Price inside Bollinger envelope', score: 0 };
    }

    case 'VWAP_STRATEGY': {
      const lookback = Math.max(10, Math.round(strategy.params.lookback ?? 24));
      const devPct = strategy.params.deviationPct ?? 0.3;
      const vwaps = calculateRollingVWAP(slice, lookback);
      if (vwaps.length < 2) {
        return { signal: 'HOLD', reason: 'Warming up VWAP', score: 0 };
      }
      const curVwap = vwaps[vwaps.length - 1].value;
      const prvVwap = vwaps[vwaps.length - 2].value;
      const buyTrigger = curVwap * (1 + devPct / 100);

      if (prev.close <= prvVwap && last.close > buyTrigger) {
        return {
          signal: 'BUY',
          reason: `Close reclaimed rolling VWAP ($${curVwap.toFixed(2)}) with +${devPct}% confirmation`,
          score: 2,
        };
      }
      if (prev.close >= prvVwap && last.close < curVwap * (1 - devPct / 200)) {
        return {
          signal: 'SELL',
          reason: `Close broke below rolling VWAP ($${curVwap.toFixed(2)})`,
          score: -2,
        };
      }
      return { signal: 'HOLD', reason: `Tracking VWAP $${curVwap.toFixed(2)}`, score: 0 };
    }

    case 'MOMENTUM_BREAKOUT': {
      const lookback = Math.max(10, Math.round(strategy.params.lookback ?? 20));
      const volMult = strategy.params.volumeMult ?? 1.3;
      if (slice.length < lookback + 2) {
        return { signal: 'HOLD', reason: 'Warming up breakout range', score: 0 };
      }
      const priorWindow = slice.slice(-lookback - 1, -1);
      const highestHigh = Math.max(...priorWindow.map((c) => c.high));
      const avgVol = priorWindow.reduce((a, b) => a + b.volume, 0) / priorWindow.length;
      const exitWindow = slice.slice(-Math.max(5, Math.floor(lookback / 2)) - 1, -1);
      const exitLow = Math.min(...exitWindow.map((c) => c.low));

      if (last.close > highestHigh && last.volume >= avgVol * volMult) {
        return {
          signal: 'BUY',
          reason: `Breakout above ${lookback}-bar high ($${highestHigh.toFixed(2)}) on ${(last.volume / Math.max(avgVol, 1)).toFixed(2)}x volume`,
          score: 3,
        };
      }
      if (last.close < exitLow) {
        return {
          signal: 'SELL',
          reason: `Momentum breakdown below trailing low ($${exitLow.toFixed(2)})`,
          score: -2,
        };
      }
      return { signal: 'HOLD', reason: 'Within consolidation range', score: 0 };
    }

    case 'MULTI_INDICATOR': {
      const emaFastP = Math.round(strategy.params.emaFast ?? 20);
      const emaSlowP = Math.round(strategy.params.emaSlow ?? 50);
      const rsiMin = strategy.params.rsiMin ?? 45;
      const rsiMax = strategy.params.rsiMax ?? 68;
      if (slice.length < emaSlowP + 5) {
        return { signal: 'HOLD', reason: 'Warming up confluence indicators', score: 0 };
      }
      const fast = calculateEMAArr(closes, emaFastP).at(-1) ?? null;
      const slow = calculateEMAArr(closes, emaSlowP).at(-1) ?? null;
      const rsi = calculateRSI(slice, 14).at(-1)?.value ?? null;
      const macd = calculateMACD(slice, 12, 26, 9).at(-1) ?? null;

      if (fast !== null && slow !== null && rsi !== null && macd !== null) {
        if (last.close > fast && fast > slow && rsi >= rsiMin && rsi <= rsiMax && macd.macd > macd.signal) {
          return {
            signal: 'BUY',
            reason: `Confluence: Price > EMA(${emaFastP}) > EMA(${emaSlowP}), RSI ${rsi.toFixed(1)}, MACD bullish`,
            score: 3,
          };
        }
        if ((fast < slow && macd.macd < macd.signal) || rsi > 74) {
          return {
            signal: 'SELL',
            reason: `Confluence exit: Trend/momentum weakness (RSI ${rsi.toFixed(1)})`,
            score: -2,
          };
        }
      }
      return { signal: 'HOLD', reason: 'Waiting for multi-indicator alignment', score: 0 };
    }

    case 'AI_ASSISTED': {
      const emaFastP = Math.round(strategy.params.emaFast ?? 20);
      const emaSlowP = Math.round(strategy.params.emaSlow ?? 50);
      const rsiP = Math.round(strategy.params.rsiPeriod ?? 14);
      const fast = calculateEMAArr(closes, emaFastP).at(-1) ?? null;
      const slow = calculateEMAArr(closes, emaSlowP).at(-1) ?? null;
      const rsi = calculateRSI(slice, rsiP).at(-1)?.value ?? null;
      const vwap = calculateRollingVWAP(slice, 24).at(-1)?.value ?? null;
      const atr = calculateATR(slice, 14);

      if (fast === null || slow === null || rsi === null || vwap === null) {
        return { signal: 'HOLD', reason: 'Warming up AI-assisted quant factors', score: 0 };
      }

      let score = 0;
      if (fast > slow) score += 1; else score -= 1;
      if (last.close > vwap) score += 1; else score -= 1;
      if (rsi > 50 && rsi < 70) score += 1; else if (rsi < 45 || rsi > 76) score -= 1;

      const volRatio = atr ? (atr / last.close) * 100 : 1;
      if (score >= 2 && volRatio < 5) {
        return {
          signal: 'BUY',
          reason: `Quant composite score +${score} (EMA + VWAP + RSI ${rsi.toFixed(1)}, ATR ${volRatio.toFixed(2)}%)`,
          score,
        };
      }
      if (score <= -2) {
        return {
          signal: 'SELL',
          reason: `Quant composite score ${score} bearish shift (RSI ${rsi.toFixed(1)})`,
          score,
        };
      }
      return { signal: 'HOLD', reason: `Quant score ${score} neutral`, score };
    }
  }
}

export async function scanTopOpportunities(): Promise<TradingOpportunity[]> {
  const tickers = marketData.getAllTickers();
  const opportunities: TradingOpportunity[] = [];

  await Promise.all(
    SUPPORTED_PAIRS.slice(0, 6).map(async (pair) => {
      const ticker = tickers.find((t) => t.symbol === pair);
      if (!ticker) return;
      const { candles } = await marketData.getCandles(pair, '1h', 120);
      const summary = computeIndicatorSummary(candles);

      let setup = 'Consolidation Range';
      let confidenceLabel = 'Moderate';

      if (summary.trendBias === 'BULLISH') {
        if (summary.rsi14 !== null && summary.rsi14 < 65) {
          setup = 'EMA Trend Alignment & Bullish MACD';
          confidenceLabel = 'High Alignment';
        } else {
          setup = 'Extended Momentum Uptrend';
          confidenceLabel = 'Elevated Volatility';
        }
      } else if (summary.trendBias === 'BEARISH') {
        setup =
          summary.rsi14 !== null && summary.rsi14 < 34
            ? 'Oversold Mean-Reversion Watch'
            : 'Bearish EMA / Momentum Breakdown';
        confidenceLabel = summary.rsi14 !== null && summary.rsi14 < 34 ? 'Counter-Trend' : 'High Alignment';
      } else if (summary.rsi14 !== null && summary.rsi14 < 35) {
        setup = 'RSI Oversold Bounce Watch';
        confidenceLabel = 'Moderate';
      }

      opportunities.push({
        symbol: pair,
        bias: summary.trendBias,
        setup,
        price: ticker.price,
        rsi14: summary.rsi14 !== null ? Number(summary.rsi14.toFixed(1)) : null,
        change24hPct: ticker.change24hPct,
        confidenceLabel,
      });
    })
  );

  return opportunities.sort((a, b) => Math.abs(b.change24hPct) - Math.abs(a.change24hPct));
}
